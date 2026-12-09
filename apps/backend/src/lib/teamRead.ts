import prisma from "./prisma"
import type { Prisma } from "@prisma/client"
import { currentAwardsWhere } from "./seasonContext"
import { maskInheritedText, presentAchievement, revealedAchievementIds } from "./achievementVisibility"
import { progressDTO } from "./achievementProgressState"
import { achievementDefinitionHash } from "./achievementDefinition"
import { activeLevelGrants } from "./levelPoints"
import { blockedInheritedText } from "./communityContent"
import { linkedStatisticProgress, statisticLinksForPlayer } from "./statisticsRead"

type TenantIdentity = {
  displayName: string | null
  user: { id: number; firstName: string | null; lastName: string | null; globalAlias?: string | null; firstSurname?: string | null; secondSurname?: string | null }
  mode: "ALIAS" | "NAMES"
  showSecondSurname?: boolean
}

export type RankingPlayer = {
  id: number; displayName: string; role: "TEAM_ADMIN" | "PLAYER" | null; joinedAt: Date | string | null
  puntos: number; logrosCount: number; position: number; historical?: boolean
  ultimoLogro: { id: number; nombre: string; fecha: Date | string } | null
}
export type RankingTotals = { members: number; catalog: number; awards: number; points: number; uniqueEarned: number; participants: number }
export type RankingSnapshot = { players: RankingPlayer[]; totals: RankingTotals; awardIds: number[]; awardPoints?: Record<string, number>; activeMemberIds?: number[]; originalAwardIds?: number[]; originalAwardPoints?: Record<string, number>; insightsCapturedAt?: string }

// 📚 La identidad contextual respeta el modo del equipo: NAMES usa apellidos estructurados;
//    ALIAS prioriza la membresía y luego el alias global, sin filtrar email.
export function publicName({ displayName, user, mode, showSecondSurname }: TenantIdentity) {
  if (mode === "NAMES" && user.firstName && user.firstSurname) {
    return [user.firstName, user.firstSurname, showSecondSurname ? user.secondSurname : null].filter(Boolean).join(" ")
  }
  if (displayName?.trim()) return displayName.trim()
  return user.globalAlias?.trim() || `Miembro ${user.id}`
}

// 📚 Tres consultas para todo el equipo evitan N+1. El filtro del logro impide sumar puntos
// 📚 de otro tenant aunque un usuario pertenezca a ambos; los miembros sin asignación quedan a cero.
export async function readTeam(teamId: number, requestedSeasonId?: number, db: Prisma.TransactionClient = prisma, ignoreFrozen = false) {
  const storedSeason = requestedSeasonId === undefined
    ? await db.season.findFirst({ where: { teamId, status: "ACTIVE" } })
    : await db.season.findFirst({ where: { id: requestedSeasonId, teamId } })
  if (requestedSeasonId !== undefined && !storedSeason) return null
  // 📚 La instantánea es interna: nunca la anidamos en el DTO de temporada.
  const season = storedSeason ? (({ rankingSnapshot: _snapshot, ...fields }) => fields)(storedSeason) : null

  const [memberships, rawAchievements, rawAwards] = await Promise.all([
    db.teamMembership.findMany({ where: { teamId }, select: { archivedAt: true, displayName: true, showSecondSurname: true, role: true, joinedAt: true, team: { select: { identityDisplayMode: true } }, user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } } } }),
    db.logro.findMany({ where: { teamId, OR: [{ isSecret: false }, { obtenidos: { some: {} } }] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    db.userLogro.findMany({ where: { ...currentAwardsWhere(teamId, season?.id ?? null), retiredAt: null, AND: [{ OR: [{ routeId: null }, { route: { endedAt: null } }] }], user: { memberships: { some: { teamId } } } }, select: { id: true, userId: true, logroId: true, seasonId: true, fecha: true, awardedPoints: true, routeId: true }, orderBy: [{ fecha: "desc" }, { id: "desc" }] }),
  ])
  // 📚 Retirar del catálogo no elimina los nombres ni puntos de concesiones históricas.
  const blocked = await blockedInheritedText(db, rawAchievements)
  const allAchievements = rawAchievements.map(logro => maskInheritedText(logro, blocked.get(logro.id)))
  const catalog = allAchievements.filter(logro => logro.retiredAt === null)
  const byAchievement = new Map(allAchievements.map(logro => [logro.id, logro]))
  // 📚 Si se concede el primer secreto entre consultas paralelas, su definición puede no
  // 📚 estar aún en este snapshot. Se mostrará en la próxima lectura, sin fallar ni filtrar texto.
  const awards = rawAwards.filter(award => byAchievement.has(award.logroId))
  const routeIds = awards.flatMap(award => award.routeId === null ? [] : [award.routeId])
  const [events, routeAwards] = routeIds.length ? await Promise.all([
    db.achievementEvent.groupBy({ by: ["routeId"], where: { routeId: { in: routeIds } }, _sum: { pointsDelta: true } }),
    db.userLogro.groupBy({ by: ["routeId"], where: { routeId: { in: routeIds } }, _sum: { awardedPoints: true } }),
  ]) : [[], []]
  const deltas = new Map(events.map(event => [event.routeId, event._sum.pointsDelta ?? 0]))
  const routeBases = new Map(routeAwards.map(award => [award.routeId, award._sum.awardedPoints ?? 0]))
  const awardPoints = Object.fromEntries(awards.map(award => [String(award.id), award.routeId === null ? award.awardedPoints : (routeBases.get(award.routeId) ?? 0) + (deltas.get(award.routeId) ?? 0)]))
  const byUser = new Map<number, typeof awards>()
  const holderCounts = new Map<number, number>()
  for (const award of awards) {
    const rows = byUser.get(award.userId) ?? []
    rows.push(award)
    byUser.set(award.userId, rows)
    holderCounts.set(award.logroId, (holderCounts.get(award.logroId) ?? 0) + 1)
  }
  const players: RankingPlayer[] = memberships.map(({ user, displayName, showSecondSurname, team, role, joinedAt }) => {
    const earned = byUser.get(user.id) ?? []
    const latest = earned[0]
    return { id: user.id, displayName: publicName({ displayName, user, mode: team.identityDisplayMode, showSecondSurname }), role, joinedAt,
      puntos: earned.reduce((sum, award) => sum + (award.routeId === null ? award.awardedPoints : (routeBases.get(award.routeId) ?? 0) + (deltas.get(award.routeId) ?? 0)), 0),
      logrosCount: earned.length,
      ultimoLogro: latest ? { id: latest.logroId, nombre: byAchievement.get(latest.logroId)!.nombre, fecha: latest.fecha } : null }
  }).sort((a, b) => b.puntos - a.puntos || b.logrosCount - a.logrosCount || a.id - b.id)
    .map((player, index) => ({ ...player, position: index + 1 }))
  // 📚 El roster activo cambia al archivar; el ranking y sus puntos conservan a quienes participaron.
  const activeUserIds = new Set(memberships.filter(m => m.archivedAt === null).map(m => m.user.id))
  const totals = { members: activeUserIds.size, catalog: catalog.length, awards: awards.length,
    points: players.reduce((sum, player) => sum + player.puntos, 0), uniqueEarned: holderCounts.size,
    participants: players.filter(player => activeUserIds.has(player.id) && player.logrosCount > 0).length }
  // 📚 Solo las temporadas cerradas usan el documento creado bajo lock durante la baja;
  // 📚 otra incorporación o concesión permanente no puede desplazar después sus posiciones.
  const latestRevision = !ignoreFrozen && storedSeason?.status === "CLOSED" ? await db.seasonRankingRevision.findFirst({ where: { seasonId: storedSeason.id }, orderBy: { revision: "desc" } }) : null
  const frozen = !ignoreFrozen && storedSeason?.status === "CLOSED" && (latestRevision?.snapshot ?? storedSeason.rankingSnapshot)
    ? (latestRevision?.snapshot ?? storedSeason.rankingSnapshot) as unknown as RankingSnapshot : null
  // 📚 Una foto cerrada puede conservar el texto anterior aunque la copia actual ya esté editada.
  const frozenNames = (frozen?.players ?? []).flatMap(player => {
    const old = player.ultimoLogro, achievement = old ? byAchievement.get(old.id) : null
    return old && achievement ? [{ id: player.id, originVersionId: achievement.originVersionId, nombre: old.nombre, descripcion: null, criterios: [] }] : []
  })
  const blockedFrozen = await blockedInheritedText(db, frozenNames)
  const frozenPlayers = frozen?.players.map(player => blockedFrozen.get(player.id)?.includes("NOMBRE") && player.ultimoLogro ? { ...player, ultimoLogro: { ...player.ultimoLogro, nombre: "Contenido retirado" } } : player)
  return { season, players: frozenPlayers ?? players, totals: frozen?.totals ?? totals, awardIds: frozen?.awardIds ?? awards.map(award => award.id), awardPoints: frozen?.awardPoints ?? awardPoints, activeMemberIds: frozen?.activeMemberIds ?? [...activeUserIds], catalog, allAchievements, awards, holderCounts, byUser, activeUserIds }
}

// 📚 Añadimos metadatos sin cambiar las propiedades que ya consumía el catálogo.
export async function readCatalog(teamId: number, userId: number, id?: number, admin = false) {
  const season = await prisma.season.findFirst({ where: { teamId, status: "ACTIVE" } })
  const [rows, awards, revealed, progresses, routes] = await Promise.all([
    prisma.logro.findMany({ where: { teamId, retiredAt: null, ...(id === undefined ? {} : { id }) }, include: { levels: { select: { level: true, targetValue: true, totalPoints: true }, orderBy: { level: "asc" } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    prisma.userLogro.findMany({ where: { ...currentAwardsWhere(teamId, season?.id ?? null), retiredAt: null, AND: [{ OR: [{ routeId: null }, { route: { endedAt: null } }] }], user: { memberships: { some: { teamId } } } }, select: { userId: true, logroId: true, awardedPoints: true } }),
    revealedAchievementIds(teamId),
    prisma.achievementProgress.findMany({ where: { userId, ...currentAwardsWhere(teamId, season?.id ?? null) } }),
    prisma.achievementRoute.findMany({ where: { userId, endedAt: null, logro: { teamId }, OR: [{ scope: "PERMANENT", seasonId: null }, ...(season ? [{ scope: "SEASONAL" as const, seasonId: season.id }] : [])] }, include: { events: { where: { action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } } } }),
  ])
  const holders = new Map<number, number>()
  const blocked = await blockedInheritedText(prisma, rows)
  for (const award of awards) holders.set(award.logroId, (holders.get(award.logroId) ?? 0) + 1)
  const progressByAchievement = new Map(progresses.map(row => [row.logroId, row]))
  const routeByAchievement = new Map(routes.map(route => [route.logroId, route]))
  const routeIds = routes.map(route => route.id)
  // 📚 Dos agregaciones por lote evitan consultar premios y eventos por cada tarjeta.
  const [creditAwards, creditEvents] = routeIds.length ? await Promise.all([
    prisma.userLogro.groupBy({ by: ["routeId"], where: { routeId: { in: routeIds } }, _sum: { awardedPoints: true } }),
    prisma.achievementEvent.groupBy({ by: ["routeId"], where: { routeId: { in: routeIds } }, _sum: { pointsDelta: true } }),
  ]) : [[], []]
  const credits = new Map(creditAwards.map(row => [row.routeId, row._sum.awardedPoints ?? 0]))
  for (const row of creditEvents) credits.set(row.routeId, (credits.get(row.routeId) ?? 0) + (row._sum.pointsDelta ?? 0))
  const ownAwards = new Map(awards.filter(award => award.userId === userId).map(award => [award.logroId, award]))
  const earnedIds = new Set(awards.filter(award => award.userId === userId).map(award => award.logroId))
  const statisticLinks = await statisticLinksForPlayer(teamId, userId, season?.id ?? null)
  return rows.map(logro => {
    const route = routeByAchievement.get(logro.id)
    const grants = activeLevelGrants(route?.events ?? [])
    const level = grants[grants.length - 1]?.level ?? null
    const levelIndex = logro.levels.findIndex(item => item.level === level)
    const targetValue = logro.kind === "LEVELLED" ? logro.levels[levelIndex + 1]?.targetValue ?? logro.levels[logro.levels.length - 1]?.targetValue ?? null : logro.targetValue
    return presentAchievement({ ...maskInheritedText(logro, blocked.get(logro.id)), definitionHash: achievementDefinitionHash(logro),
    statisticLink: statisticLinks.get(logro.id) ?? null,
    holdersCount: holders.get(logro.id) ?? 0, earnedByMe: earnedIds.has(logro.id),
    progressAvailable: logro.scope === "PERMANENT" || season !== null,
    progress: logro.kind !== "STANDARD" && targetValue !== null
      ? linkedStatisticProgress({ ...progressDTO(route?.currentValue ?? Number(progressByAchievement.get(logro.id)?.currentValue ?? 0), targetValue, logro.scope === "PERMANENT" ? null : season?.id ?? null, logro.kind === "LEVELLED" ? level === "PLATINUM" : earnedIds.has(logro.id)), level, routeId: route?.id ?? null, version: route?.version ?? 0, effectivePoints: route ? credits.get(route.id) ?? 0 : ownAwards.get(logro.id)?.awardedPoints ?? 0, levels: logro.levels }, statisticLinks.get(logro.id))
      : null,
  }, revealed, admin)
  })
}
