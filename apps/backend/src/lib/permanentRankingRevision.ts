import { Prisma } from "@prisma/client"
import type { RankingSnapshot } from "./teamRead"
import { publicName } from "./teamRead"
import { AppError } from "../errors/AppError"

type RevisableSnapshot = RankingSnapshot & { originalAwardIds?: number[] }

// 📚 Solo se preparan temporadas que contenían una concesión de este recorrido.
export async function preparePermanentRevisions(tx: Prisma.TransactionClient, teamId: number, routeId: number, targetSeasonId?: number) {
  const ids = (await tx.userLogro.findMany({ where: { routeId }, select: { id: true } })).map(row => row.id)
  if (!ids.length && targetSeasonId === undefined) return []
  const seasons = await tx.season.findMany({ where: { teamId, status: "CLOSED", ...(targetSeasonId === undefined ? {} : { id: targetSeasonId }) }, orderBy: { id: "asc" }, select: { id: true } })
  const hasPriorNonzero = (await tx.achievementEvent.count({ where: { routeId, pointsDelta: { not: 0 } } })) > 0
  const prepared: Array<{ seasonId: number; snapshot: RevisableSnapshot; allowNew: boolean; hasPriorNonzero: boolean }> = []
  for (const season of seasons) {
    await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${season.id} FOR UPDATE`
    const stored = await tx.season.findUniqueOrThrow({ where: { id: season.id } })
    const latest = await tx.seasonRankingRevision.findFirst({ where: { seasonId: season.id }, orderBy: { revision: "desc" } })
    let original = (stored.rankingSnapshot ?? latest?.snapshot) as unknown as RevisableSnapshot | null
    if (!original) {
      throw new AppError(409, "El ranking histórico no tiene baseline; requiere preparación antes de corregir")
    }
    const snapshot = (latest?.snapshot as unknown as RevisableSnapshot | undefined) ?? original
    const originalAwardIds = snapshot.originalAwardIds ?? original.awardIds
    if (targetSeasonId !== undefined || ids.some(id => originalAwardIds.includes(id))) prepared.push({ seasonId: season.id, snapshot: { ...snapshot, originalAwardIds }, allowNew: targetSeasonId !== undefined, hasPriorNonzero })
  }
  return prepared
}

// 📚 Revisar aplica solo la diferencia explícita al snapshot, sin recalcular otros premios actuales.
export async function revisePermanentRankings(tx: Prisma.TransactionClient, prepared: Awaited<ReturnType<typeof preparePermanentRevisions>>, routeId: number, userId: number, logroId: number, beforePoints: number, afterPoints: number, beforeActive: boolean, afterActive: boolean, action: string, operationKey: string) {
  if (beforePoints === afterPoints && beforeActive === afterActive) return
  const routeAwards = await tx.userLogro.findMany({ where: { routeId }, orderBy: { id: "asc" }, select: { id: true, awardedPoints: true } })
  const routeIds = routeAwards.map(row => row.id)
  for (const { seasonId, snapshot, allowNew, hasPriorNonzero } of prepared) {
    let original = snapshot.originalAwardIds ?? snapshot.awardIds
    const sourceId = original.find(id => routeIds.includes(id)) ?? (allowNew && !beforeActive && afterActive ? routeIds[routeIds.length - 1] : undefined)
    if (sourceId === undefined) {
      if (allowNew && beforeActive) throw new AppError(409, "El ranking histórico no contiene la concesión")
      continue
    }
    const isNew = !original.includes(sourceId)
    if (!original.includes(sourceId)) original = [...original, sourceId]
    let contribution = snapshot.awardPoints?.[String(sourceId)]
    if (contribution === undefined) {
      if (!snapshot.awardIds.includes(sourceId)) contribution = 0
      else {
        // 📚 Una sola concesión permite recuperar su aporte del total; con varias se exige que el backfill cuadre íntegro.
        if (snapshot.players.reduce((sum, player) => sum + player.puntos, 0) !== snapshot.totals.points) throw new AppError(409, "El ranking histórico necesita revisión: sus totales no cuadran")
        const awards = await tx.userLogro.findMany({ where: { id: { in: snapshot.awardIds } }, select: { id: true, userId: true, routeId: true, awardedPoints: true } })
        if (awards.length !== new Set(snapshot.awardIds).size) throw new AppError(409, "El ranking histórico necesita revisión: faltan concesiones")
        const own = awards.filter(award => award.userId === userId)
        const player = snapshot.players.find(row => row.id === userId)
        if (!player) throw new AppError(409, "El ranking histórico necesita revisión: falta el jugador")
        if (!Number.isSafeInteger(player.puntos) || player.puntos < 0) throw new AppError(409, "El ranking histórico necesita revisión: puntos no válidos")
        if (own.length === 1) contribution = player.puntos
        else {
          const sums = new Map<number, number>()
          for (const award of awards) sums.set(award.userId, (sums.get(award.userId) ?? 0) + award.awardedPoints)
          const routes = awards.flatMap(award => award.routeId === null ? [] : [award.routeId])
          const priorDeltas = routes.length ? await tx.achievementEvent.count({ where: { routeId: { in: routes }, pointsDelta: { not: 0 }, operationKey: { not: operationKey } } }) : 0
          if (hasPriorNonzero || priorDeltas || snapshot.players.some(row => row.puntos !== (sums.get(row.id) ?? 0))) throw new AppError(409, "El ranking histórico necesita revisión: falta el desglose de puntos")
          contribution = routeAwards.find(row => row.id === sourceId)?.awardedPoints ?? 0
        }
      }
    }
    const originalPoints = { ...(snapshot.originalAwardPoints ?? snapshot.awardPoints ?? {}), [String(sourceId)]: (snapshot.originalAwardPoints ?? snapshot.awardPoints)?.[String(sourceId)] ?? contribution }
    const newContribution = !afterActive ? 0 : !beforeActive ? (isNew ? afterPoints : Math.min(afterPoints, originalPoints[String(sourceId)]))
      : action === "GRANT" ? contribution
        : afterPoints < beforePoints ? Math.min(contribution, afterPoints)
          : beforePoints === contribution ? contribution + afterPoints - beforePoints : contribution
    if (isNew) originalPoints[String(sourceId)] = newContribution
    const awardIds = snapshot.awardIds.filter(id => !routeIds.includes(id))
    if (afterActive) awardIds.push(sourceId)
    const awardRows = await tx.userLogro.findMany({ where: { id: { in: awardIds } }, select: { logroId: true } })
    let previousPlayer = snapshot.players.find(player => player.id === userId)
    if (!previousPlayer && allowNew && !beforeActive && afterActive) {
      const member = await tx.teamMembership.findFirst({ where: { userId, team: { seasons: { some: { id: seasonId } } } }, include: { user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } }, team: { select: { identityDisplayMode: true } } } })
      // 📚 Una incorporación posterior aparece como histórica: no se inventa que perteneciera al equipo al cerrar.
      previousPlayer = { id: userId, displayName: member ? publicName({ displayName: member.displayName, user: member.user, mode: member.team.identityDisplayMode, showSecondSurname: member.showSecondSurname }) : `Miembro ${userId}`, role: member?.role ?? null, joinedAt: member?.joinedAt ?? null, puntos: 0, logrosCount: 0, position: snapshot.players.length + 1, ultimoLogro: null, historical: true }
    }
    if (!previousPlayer) throw new AppError(409, "El ranking histórico no contiene al jugador de la concesión")
    const countDelta = Number(afterActive) - Number(beforeActive)
    const sourcePlayers = snapshot.players.some(player => player.id === userId) ? snapshot.players : [...snapshot.players, previousPlayer]
    const players = sourcePlayers.map(player => player.id !== userId ? player : {
      ...player, puntos: player.puntos + newContribution - contribution, logrosCount: player.logrosCount + countDelta,
      ultimoLogro: !afterActive && player.ultimoLogro?.id === logroId ? null : player.ultimoLogro,
    }).sort((a, b) => b.puntos - a.puntos || b.logrosCount - a.logrosCount || a.id - b.id)
      .map((player, index) => ({ ...player, position: index + 1 }))
    const crossing = previousPlayer.logrosCount === 0 && countDelta > 0 ? 1 : previousPlayer.logrosCount === 1 && countDelta < 0 ? -1 : 0
    const inferAll = snapshot.players.filter(player => player.logrosCount > 0).length === snapshot.totals.participants
    if (crossing && !snapshot.activeMemberIds && !previousPlayer.historical && !inferAll) throw new AppError(409, "El ranking histórico necesita revisión: falta la plantilla activa")
    const wasActive = snapshot.activeMemberIds ? snapshot.activeMemberIds.includes(userId) : !previousPlayer.historical && inferAll
    const participantsDelta = wasActive ? crossing : 0
    const totals = { ...snapshot.totals, awards: awardIds.length, points: players.reduce((sum, player) => sum + player.puntos, 0), uniqueEarned: new Set(awardRows.map(row => row.logroId)).size, participants: snapshot.totals.participants + participantsDelta }
    const revision = (await tx.seasonRankingRevision.aggregate({ where: { seasonId }, _max: { revision: true } }))._max.revision ?? 0
    const awardPoints = { ...snapshot.awardPoints, [String(sourceId)]: newContribution }
    const { baseline: _baseline, capturedAt: _capturedAt, ...revisionSnapshot } = snapshot as RevisableSnapshot & { baseline?: string; capturedAt?: string }
    await tx.seasonRankingRevision.create({ data: { seasonId, revision: revision + 1, snapshot: JSON.parse(JSON.stringify({ ...revisionSnapshot, players, totals, awardIds, awardPoints, originalAwardIds: original, originalAwardPoints: originalPoints })) as Prisma.InputJsonValue } })
  }
}
