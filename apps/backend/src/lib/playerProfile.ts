import { AppError } from "../errors/AppError"
import { readCatalog, readTeam, type RankingSnapshot } from "./teamRead"
import prisma from "./prisma"
import { activeLevelGrants } from "./levelPoints"
import { progressDTO } from "./achievementProgressState"
import { linkedStatisticProgress, statisticLinksForPlayer } from "./statisticsRead"

// 📚 Las concesiones de una foto cerrada pueden pertenecer a recorridos ya terminados.
// Consultarlas por sus IDs conserva el periodo sin alterar las lecturas compartidas del ranking.
async function profileData(teamId: number, userId: number, requestedSeasonId?: number, comparisons = true) {
  const currentTeam = (await readTeam(teamId))!
  const identity = currentTeam.players.find(row => row.id === userId)
  if (!identity || !currentTeam.activeUserIds.has(userId)) throw new AppError(404, "Jugador no encontrado")
  const seasons = await prisma.season.findMany({ where: { teamId, status: { in: ["ACTIVE", "CLOSED"] } },
    include: { revisions: { orderBy: { revision: "desc" }, take: 1, select: { snapshot: true } } }, orderBy: [{ startsAt: "desc" }, { id: "desc" }] })
  const selected = requestedSeasonId === undefined ? seasons.find(s => s.status === "ACTIVE") : seasons.find(s => s.id === requestedSeasonId)
  if (requestedSeasonId !== undefined && !selected) {
    const planned = await prisma.season.findFirst({ where: { id: requestedSeasonId, teamId }, select: { status: true } })
    throw new AppError(planned?.status === "PLANNED" ? 409 : 404, planned?.status === "PLANNED" ? "La temporada aún no está disponible" : "Temporada no encontrada")
  }
  const snapshotOf = (s: typeof seasons[number]) => (s.revisions[0]?.snapshot ?? s.rankingSnapshot) as RankingSnapshot | null
  const closed = selected?.status === "CLOSED"
  const snapshot = selected && closed ? snapshotOf(selected) : null
  if (closed && !snapshot) throw new AppError(409, "Esta temporada no conserva un ranking histórico consultable")
  const team = requestedSeasonId === undefined || selected?.id === currentTeam.season?.id ? currentTeam : (await readTeam(teamId, requestedSeasonId))!
  const row = team.players.find(player => player.id === userId)
  const awards = closed ? await prisma.userLogro.findMany({ where: { userId, logro: { teamId }, id: { in: snapshot!.awardIds } },
    select: { id: true, userId: true, logroId: true, seasonId: true, fecha: true, awardedPoints: true, routeId: true }, orderBy: [{ fecha: "desc" }, { id: "desc" }] }) : team.awards.filter(award => award.userId === userId)
  const earnedIds = new Set(awards.map(award => award.logroId))
  const earnedAt = new Map<number, Date>()
  for (const award of awards) if (!earnedAt.has(award.logroId)) earnedAt.set(award.logroId, award.fecha)
  // 📚 El catálogo sigue siendo el visible ACTUAL, no una definición histórica inventada.
  const catalog = await readCatalog(teamId, userId, undefined, false)
  const statisticLinks = await statisticLinksForPlayer(teamId, userId, selected?.id ?? null)
  const periodRoutes = closed ? await prisma.achievementRoute.findMany({ where: { userId, seasonId: selected!.id, logro: { teamId } },
    include: { events: { select: { action: true, level: true, pointsDelta: true }, orderBy: { id: "asc" } } }, orderBy: { generation: "asc" } }) : []
  const awardedRoutes = new Set(awards.flatMap(award => award.routeId === null ? [] : [award.routeId]))
  const routes = new Map<number, typeof periodRoutes[number]>()
  for (const route of periodRoutes) {
    const previous = routes.get(route.logroId)
    // 📚 Una generación nueva no reemplaza el recorrido acreditado por los IDs de la foto cerrada.
    if (!previous || awardedRoutes.has(route.id) || !awardedRoutes.has(previous.id)) routes.set(route.logroId, route)
  }
  const achievements = catalog.flatMap(item => {
    if (item.isHidden) return []
    let progress = item.progress
    let progressAvailable = item.progressAvailable
    if (closed) {
      const route = routes.get(item.id)
      // 📚 El contador permanente actual no acredita su valor al cerrar una temporada.
      progress = null
      progressAvailable = false
      if (route && item.kind !== "STANDARD") {
        const levels = item.progress?.levels ?? []
        const grants = activeLevelGrants(route.events)
        const level = grants[grants.length - 1]?.level ?? null
        const levelIndex = levels.findIndex(l => l.level === level)
        const target = item.kind === "LEVELLED" ? levels[levelIndex + 1]?.targetValue ?? levels[levels.length - 1]?.targetValue : item.targetValue
        if (target != null) {
          const credit = awards.filter(a => a.logroId === item.id).reduce((sum, a) => sum + (snapshot!.awardPoints?.[String(a.id)] ?? a.awardedPoints), 0)
          progress = linkedStatisticProgress({ ...progressDTO(route.currentValue, target, selected!.id, item.kind === "LEVELLED" ? level === "PLATINUM" : earnedIds.has(item.id)),
            level, levels, effectivePoints: credit, routeId: route.id, version: route.version }, statisticLinks.get(item.id))
          progressAvailable = true
        }
      }
    }
    return [{ id: item.id, nombre: item.nombre, descripcion: item.descripcion, categoria: item.categoria, icono: item.icono,
      statisticLink: statisticLinks.get(item.id) ?? null,
      puntos: item.puntos, kind: item.kind, scope: item.scope, isSecret: item.isSecret, progressAvailable,
      progress: progress ? { currentValue: progress.currentValue, targetValue: progress.targetValue, seasonId: progress.seasonId,
        status: progress.status, level: progress.level, effectivePoints: progress.effectivePoints,
        levels: progress.levels.map(l => ({ level: l.level, targetValue: l.targetValue, totalPoints: l.totalPoints })) } : null,
      earnedByPlayer: earnedIds.has(item.id), earnedAt: earnedAt.get(item.id) ?? null }]
  })
  const visible = new Map(achievements.map(item => [item.id, item]))
  const activity = awards.flatMap(award => {
    const logro = visible.get(award.logroId)
    return logro ? [{ id: award.id, fecha: award.fecha, logro: { id: logro.id, nombre: logro.nombre, icono: logro.icono } }] : []
  })
  const comparisonIds = comparisons ? [...new Set(seasons.flatMap(s => s.status === "CLOSED" ? snapshotOf(s)?.awardIds ?? [] : currentTeam.awardIds))] : []
  const comparisonAwards = comparisonIds.length ? await prisma.userLogro.findMany({ where: { userId, logro: { teamId }, id: { in: comparisonIds } }, select: { id: true, logroId: true } }) : []
  const seasonComparisons = comparisons ? seasons.map(s => {
    const frozen = snapshotOf(s)
    const periodPlayer = s.status === "ACTIVE" ? currentTeam.players.find(p => p.id === userId) : frozen?.players.find(p => p.id === userId)
    const ids = new Set(s.status === "ACTIVE" ? currentTeam.awardIds : frozen?.awardIds ?? [])
    const own = comparisonAwards.filter(award => ids.has(award.id))
    return { seasonId: s.id, name: s.name, status: s.status, available: s.status === "ACTIVE" || !!frozen,
      participated: !!periodPlayer, puntos: periodPlayer?.puntos ?? null, position: periodPlayer?.position ?? null,
      earnedAchievementsCount: periodPlayer && own.length === periodPlayer.logrosCount ? new Set(own.map(a => a.logroId)).size : null }
  }) : []
  const progressCounts = { notStarted: 0, inProgress: 0, eligible: 0, awarded: 0, unavailable: 0 }
  const highestLevelCounts = { BRONZE: 0, SILVER: 0, GOLD: 0, PLATINUM: 0 }
  for (const achievement of achievements) {
    if (!achievement.progressAvailable && achievement.kind !== "STANDARD") {
      progressCounts.unavailable++
      continue
    }
    const status = achievement.progress?.status ?? (achievement.kind === "STANDARD" ? (achievement.earnedByPlayer ? "AWARDED" : "NOT_STARTED") : null)
    if (status === "AWARDED") progressCounts.awarded++
    else if (status === "ELIGIBLE") progressCounts.eligible++
    else if (status === "IN_PROGRESS") progressCounts.inProgress++
    else if (status === "NOT_STARTED") progressCounts.notStarted++
    else progressCounts.unavailable++
    if (achievement.progress?.level) highestLevelCounts[achievement.progress.level]++
  }
  const earnedVisibleAchievements = achievements.filter(a => a.earnedByPlayer).length
  const index = team.players.findIndex(p => p.id === userId)
  const start = Math.max(0, Math.min(index - 1, team.players.length - 3))
  return {
    player: { id: identity.id, displayName: identity.displayName, role: identity.role, joinedAt: identity.joinedAt,
      puntos: row?.puntos ?? null, logrosCount: row?.logrosCount ?? null, position: row?.position ?? null, participated: !!row },
    season: team.season ? { id: team.season.id, name: team.season.name, status: team.season.status } : null,
    ranking: { total: team.players.length, players: team.players.slice(start, start + 3).map(p => ({ id: p.id, displayName: p.displayName, puntos: p.puntos, position: p.position, role: p.role, historical: !team.activeUserIds.has(p.id) })) },
    summary: { earnedAchievementsCount: closed && row && awards.length !== row.logrosCount ? null : earnedIds.size },
    achievements, recentAwards: activity.slice(0, 6), activity,
    statistics: { catalogBasis: "CURRENT_VISIBLE" as const, progressBasis: closed ? "REQUESTED_PERIOD_WHERE_AVAILABLE" as const : "ACTIVE_PERIOD" as const,
      progressCounts, visibleAchievements: achievements.length, earnedVisibleAchievements,
      earnedPercentage: achievements.length ? Math.round(earnedVisibleAchievements / achievements.length * 100) : 0,
      levelledAchievements: achievements.filter(a => a.kind === "LEVELLED").length,
      reachedLevels: achievements.filter(a => a.progress?.level).length, highestLevelCounts },
    seasons: seasons.map(s => ({ id: s.id, name: s.name, status: s.status })), seasonComparisons,
  }
}

export async function readPlayerProfile(teamId: number, userId: number, seasonId?: number, comparisons = true) {
  const { activity: _activity, ...profile } = await profileData(teamId, userId, seasonId, comparisons)
  return profile
}

// 📚 La página limita el DTO público y comparte exactamente las reglas de visibilidad de la ficha.
export async function readPlayerActivity(teamId: number, userId: number, seasonId: number | undefined, offset: number, limit: number) {
  // shortcut: se materializa la lectura del equipo existente; pasar a consulta indexada si el volumen de concesiones lo exige.
  const { activity } = await profileData(teamId, userId, seasonId, false)
  return { items: activity.slice(offset, offset + limit), total: activity.length, offset, limit }
}
