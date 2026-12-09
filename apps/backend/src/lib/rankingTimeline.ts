import { participationWeek, weekLabel } from "./participation"

export type TimelineAward = { id: number; userId: number; routeId: number | null; fecha: Date; awardedPoints: number; retiredAt: Date | null }
export type TimelineEvent = { id: number; routeId: number; createdAt: Date; pointsDelta: number }
export type TimelineRoute = { id: number; userId: number; endedAt: Date | null }
type Movement = { at: number; week: number; delta: number }

// 📚 Bases y deltas son fuentes complementarias: GRANT manual puede tener delta0, mientras un nivel acredita solo su diferencia.
export function rankingTimeline(players: Array<{ id: number; puntos: number }>, awards: TimelineAward[], events: TimelineEvent[], routes: TimelineRoute[], asOf: Date, weeks: number) {
  const moves = new Map<number, Movement[]>()
  const add = (id: number, at: Date, delta: number) => {
    if (at > asOf || !delta) return
    const list = moves.get(id) ?? []
    list.push({ at: at.getTime(), week: participationWeek(at), delta }); moves.set(id, list)
  }
  const byRoute = new Map<number, Array<{ at: Date; delta: number }>>()
  const routeMove = (routeId: number, at: Date, delta: number) => {
    const list = byRoute.get(routeId) ?? []; list.push({ at, delta }); byRoute.set(routeId, list)
  }
  for (const award of awards) {
    if (award.routeId !== null) routeMove(award.routeId, award.fecha, award.awardedPoints)
    else {
      add(award.userId, award.fecha, award.awardedPoints)
      if (award.retiredAt) add(award.userId, award.retiredAt, -award.awardedPoints)
    }
  }
  for (const event of events) routeMove(event.routeId, event.createdAt, event.pointsDelta)
  for (const route of routes) {
    const end = route.endedAt && route.endedAt <= asOf ? route.endedAt : asOf
    const rows = (byRoute.get(route.id) ?? []).filter(row => row.at <= end)
    for (const row of rows) add(route.userId, row.at, row.delta)
    // 📚 Traslado/eliminación termina crédito vivo sin REVOKE; el salto ocurre en endedAt, no se borra su curva anterior.
    if (route.endedAt && route.endedAt <= asOf) add(route.userId, route.endedAt, -rows.reduce((sum, row) => sum + row.delta, 0))
  }
  const currentWeek = participationWeek(asOf)
  const series = players.map(player => {
    const rows = (moves.get(player.id) ?? []).sort((a, b) => a.at - b.at)
    const sumUntil = (week: number) => rows.reduce((sum, row) => sum + (row.week <= week ? row.delta : 0), 0)
    const points = Array.from({ length: weeks }, (_, index) => {
      const week = currentWeek - weeks + index + 1
      return { week: weekLabel(week), points: sumUntil(week) }
    })
    const total = rows.reduce((sum, row) => sum + row.delta, 0)
    const before = asOf.getTime() - 28 * 86400000
    const baseline = rows.reduce((sum, row) => sum + (row.at <= before ? row.delta : 0), 0)
    return { id: player.id, points, delta: total - baseline, valid: total === player.puntos && points.every(point => point.points >= 0) }
  })
  // 📚 Un total congelado no demuestra la fecha de sus componentes; si no concilia, no fabricar un ajuste ni un ganador.
  return { available: series.every(row => row.valid), series }
}
