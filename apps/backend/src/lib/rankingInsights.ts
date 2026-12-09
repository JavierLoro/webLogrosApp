import type { AchievementLevelName } from "@prisma/client"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { readTeamPeriod } from "./teamPeriod"
import { readParticipation } from "./participation"
import { rankingTimeline } from "./rankingTimeline"

type Period = Awaited<ReturnType<typeof readTeamPeriod>>
const maximumRows = 50000

// 📚 Cercanía es diferencia absoluta de puntos, no vecinos de puesto; desempatar por ranking mantiene la selección estable.
export function selectEvolutionPlayers<T extends { id: number; puntos: number; position: number }>(players: readonly T[], viewerId: number) {
  const self = players.find(player => player.id === viewerId)
  if (!self) return []
  return [self, ...players.filter(player => player.id !== viewerId).sort((a, b) => Math.abs(a.puntos - self.puntos) - Math.abs(b.puntos - self.puntos) || a.position - b.position || a.id - b.id).slice(0, 3)]
}

// 📚 Cierre manual y fechas previstas son distintos; solo una captura explícita acredita el corte temporal.
async function cutoff(team: Period, now: Date) {
  if (team.season?.status !== "CLOSED") return now
  const revision = await prisma.seasonRankingRevision.findFirst({ where: { seasonId: team.season.id }, orderBy: { revision: "desc" }, select: { snapshot: true } })
  const original = await prisma.season.findUniqueOrThrow({ where: { id: team.season.id }, select: { rankingSnapshot: true } })
  const snapshot = (revision?.snapshot ?? original.rankingSnapshot) as { insightsCapturedAt?: string } | null
  const date = snapshot?.insightsCapturedAt ? new Date(snapshot.insightsCapturedAt) : null
  return date && Number.isFinite(date.getTime()) ? date : null
}

// 📚 La actividad repite concesiones reales, no jugadores distintos; evento y fila de un mismo otorgamiento se presentan una sola vez.
async function activity(team: Period, asOf: Date | null) {
  if (team.awards.length > maximumRows) throw new AppError(503, "La actividad requiere una consulta de mayor capacidad")
  const users = new Map(team.players.map(player => [player.id, { id: player.id, displayName: player.displayName, historical: player.historical ?? false }]))
  const achievements = new Map(team.allAchievements.map(item => [item.id, { id: item.id, nombre: item.nombre }]))
  const routeIds = [...new Set(team.awards.flatMap(award => award.routeId === null ? [] : [award.routeId]))]
  const events = asOf && routeIds.length ? await prisma.achievementEvent.findMany({ where: { routeId: { in: routeIds }, action: "GRANT", createdAt: { lte: asOf } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: maximumRows + 1, select: { id: true, routeId: true, createdAt: true, level: true } }) : []
  if (events.length > maximumRows) throw new AppError(503, "La actividad requiere una consulta de mayor capacidad")
  const byRoute = new Map<number, typeof events>()
  for (const event of events) { const rows = byRoute.get(event.routeId) ?? []; rows.push(event); byRoute.set(event.routeId, rows) }
  const seenRoutes = new Set<number>()
  const items: Array<{ id: string; fecha: Date; user: NonNullable<ReturnType<typeof users.get>>; logro: NonNullable<ReturnType<typeof achievements.get>>; level: AchievementLevelName | null }> = []
  for (const award of team.awards) {
    const user = users.get(award.userId), logro = achievements.get(award.logroId)
    if (!user || !logro) continue
    const grants = award.routeId === null ? [] : byRoute.get(award.routeId) ?? []
    if (grants.length && award.routeId !== null) {
      if (seenRoutes.has(award.routeId)) continue
      seenRoutes.add(award.routeId)
      for (const event of grants) items.push({ id: `event:${event.id}`, fecha: event.createdAt, user, logro, level: event.level })
    } else items.push({ id: `award:${award.id}`, fecha: award.fecha, user, logro, level: null })
  }
  return items.sort((a, b) => b.fecha.getTime() - a.fecha.getTime() || b.id.localeCompare(a.id, "en", { numeric: true }))
}

export async function readRankingActivity(teamId: number, seasonId: number | undefined, offset: number, limit: number) {
  const team = await readTeamPeriod(teamId, seasonId)
  // shortcut: proyección en memoria acotada; pasar a UNION paginada SQL cuando se alcance maximumRows.
  const items = await activity(team, await cutoff(team, new Date()))
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit }
}

// 📚 Una lectura por lote comparte crédito/período con ranking; los insights incompletos no bloquean podio ni clasificación.
export async function readRankingInsights(teamId: number, viewerId: number, seasonId?: number, weeks = 8, now = new Date()) {
  const team = await readTeamPeriod(teamId, seasonId)
  const asOf = await cutoff(team, now)
  const [participation, recent] = await Promise.all([readParticipation(teamId, now), activity(team, asOf)])
  const ids = team.players.map(player => player.id)
  const routeWhere = { logro: { teamId }, userId: { in: ids }, OR: [{ scope: "PERMANENT" as const, seasonId: null }, ...(team.season ? [{ scope: "SEASONAL" as const, seasonId: team.season.id }] : [])] }
  const routes = asOf ? await prisma.achievementRoute.findMany({ where: routeWhere, take: maximumRows + 1, select: { id: true, userId: true, endedAt: true } }) : []
  const [awards, events] = asOf && routes.length <= maximumRows ? await Promise.all([
    prisma.userLogro.findMany({ where: { logro: { teamId }, userId: { in: ids }, OR: [{ seasonId: null }, ...(team.season ? [{ seasonId: team.season.id }] : [])] }, take: maximumRows + 1, select: { id: true, userId: true, routeId: true, fecha: true, awardedPoints: true, retiredAt: true } }),
    prisma.achievementEvent.findMany({ where: { routeId: { in: routes.map(route => route.id) }, pointsDelta: { not: 0 }, createdAt: { lte: asOf } }, take: maximumRows + 1, select: { id: true, routeId: true, pointsDelta: true, createdAt: true } }),
  ]) : [[], []]
  const timeline = asOf && routes.length <= maximumRows && awards.length <= maximumRows && events.length <= maximumRows ? rankingTimeline(team.players, awards, events, routes, asOf, weeks) : null
  const available = timeline?.available ?? false
  const winners = available ? timeline!.series.filter(row => row.delta > 0).sort((a, b) => b.delta - a.delta || a.id - b.id) : []
  const best = participation.players.reduce((max, row) => Math.max(max, row.best), 0)
  const selected = selectEvolutionPlayers(team.players, viewerId)
  return {
    ranking: { season: team.season, players: team.players, totals: team.totals },
    asOf: asOf?.toISOString() ?? null, weeks,
    evolution: { available: available && selected.length > 0, reason: !selected.length ? "NO_PARTICIPATION" as const : !available ? "INCOMPLETE_HISTORY" as const : null,
      series: available ? selected.map(player => ({ id: player.id, displayName: player.displayName, isSelf: player.id === viewerId, historical: player.historical ?? false, points: timeline!.series.find(row => row.id === player.id)!.points })) : [] },
    progress: { available, delta: winners[0]?.delta ?? null, players: winners.filter(row => row.delta === winners[0]?.delta).map(row => ({ id: row.id, displayName: team.players.find(player => player.id === row.id)!.displayName })) },
    participation: { available: participation.available, scope: "TEAM_ALL_TIME" as const, players: participation.players, best, winners: participation.players.filter(row => row.best === best && best > 0).map(row => ({ id: row.id, displayName: row.displayName })) },
    activity: { items: recent.slice(0, 4), total: recent.length },
  }
}
