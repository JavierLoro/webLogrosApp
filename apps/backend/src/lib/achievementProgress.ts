import type { Prisma } from "@prisma/client"
import { randomUUID } from "node:crypto"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { progressDTO } from "./achievementProgressState"
import { awardSeasonId } from "./seasonContext"
import { lockActiveAccess } from "./membershipLifecycle"
import { getOrCreateAchievementRoute, routeCredit } from "./achievementRoute"
import { activeLevelGrants, additionalLevelPoints, levelOrder, type LevelName } from "./levelPoints"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { linkedStatisticProgress, statisticLinksForPlayer } from "./statisticsRead"
import { statisticsReady } from "./statisticsAvailability"
import { createNotifiedAchievementEvent } from "./playerNotificationEvents"

// 📚 Una cerradura transaccional para el par jugador/logro coordina correcciones y concesiones:
// 📚 evita validar el objetivo mientras otra petición está reduciendo el mismo contador.
export async function lockAchievementProgress(tx: Prisma.TransactionClient, logroId: number, userId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${logroId}::integer, ${userId}::integer)`
}

// 📚 Todas las concesiones comparten la misma cerradura y comprobación tenant, tanto
// 📚 la asignación directa como aprobar una solicitud. La concesión nunca sale del progreso.
export async function grantAchievement(tx: Prisma.TransactionClient, teamId: number, logroId: number, userId: number, seasonId: number | null, actorId: number, level?: LevelName, notify = true) {
  await lockEligibleActor(tx, actorId)
  await lockActiveAccess(tx, teamId, userId)
  // 📚 La definición queda estable durante la concesión, también si otro administrador edita puntos.
  await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${teamId} FOR UPDATE`
  await lockAchievementProgress(tx, logroId, userId)
  const [logro, membership, existing] = await Promise.all([
    tx.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, include: { levels: true } }),
    tx.teamMembership.findUnique({ where: { userId_teamId: { userId, teamId } } }),
    tx.userLogro.findFirst({ where: { userId, logroId, seasonId, retiredAt: null, OR: [{ routeId: null }, { route: { endedAt: null } }] } }),
  ])
  if (!logro || !membership || membership.archivedAt !== null) throw new AppError(404, "Jugador o logro no encontrado en este equipo")
  if (await statisticsReady(tx) && await tx.achievementStatisticLink.findUnique({ where: { logroId } })) throw new AppError(409, "Este logro se concede desde su estadística vinculada")
  if (existing && logro.kind !== "LEVELLED") throw new AppError(409, "Este jugador ya tiene el logro en este periodo")
  if (logro.scope === "PERMANENT" && seasonId !== null) throw new AppError(409, "Un logro permanente no pertenece a una temporada")
  if (logro.scope === "SEASONAL") {
    if (seasonId === null) throw new AppError(409, "Temporada no válida para este equipo")
    await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${seasonId} AND "teamId" = ${teamId} FOR UPDATE`
    if (!await tx.season.findFirst({ where: { id: seasonId, teamId, status: "ACTIVE" } })) throw new AppError(409, "La temporada ya no está activa")
  }
  const route = await getOrCreateAchievementRoute(tx, logroId, userId, logro.scope, seasonId)
  if (logro.kind === "LEVELLED") {
    const target = logro.levels.find(item => item.level === level)
    if (!target) throw new AppError(400, "Selecciona un nivel válido")
    const history = await tx.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } })
    const highest = activeLevelGrants(history).reduce((max, item) => Math.max(max, levelOrder.indexOf(item.level)), -1)
    if (levelOrder.indexOf(target.level) <= highest) throw new AppError(409, "Nivel ya concedido")
    if (route.currentValue < target.targetValue) throw new AppError(409, "El jugador debe alcanzar la meta del nivel")
    const credit = await routeCredit(tx, route.id)
    const delta = additionalLevelPoints(target.totalPoints, credit)
    const award = existing ?? await tx.userLogro.create({ data: { userId, logroId, seasonId, routeId: route.id, awardedPoints: 0, isLevelMarker: true } })
    await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "GRANT", level: target.level, pointsDelta: delta, beforeValue: credit, afterValue: credit + delta, reason: "Concesión", operationKey: randomUUID() } }, notify)
    await tx.achievementRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } })
    return award
  }
  if (logro.kind === "PROGRESSIVE") {
    if (logro.targetValue === null || route.currentValue < logro.targetValue) {
      throw new AppError(409, "El jugador debe alcanzar el objetivo antes de recibir el logro")
    }
  }
  // 📚 La concesión conserva el precio vigente; editar el catálogo no cambia premios anteriores.
  const award = await tx.userLogro.create({ data: { userId, logroId, seasonId, routeId: route.id, awardedPoints: logro.puntos } })
  // 📚 El evento registra al administrador sin volver a sumar el valor guardado en la concesión.
  await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "GRANT", pointsDelta: 0, beforeValue: 0, afterValue: logro.puntos, reason: "Concesión", operationKey: randomUUID() } }, notify)
  await tx.achievementRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } })
  return award
}

export async function readAchievementProgress(teamId: number, logroId: number, userId: number, requestedSeasonId?: number | null) {
  const [logro, membership] = await Promise.all([
    prisma.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, include: { levels: { orderBy: { level: "asc" } } } }),
    prisma.teamMembership.findUnique({ where: { userId_teamId: { userId, teamId } } }),
  ])
  if (!logro || !membership || membership.archivedAt !== null) throw new AppError(404, "Jugador o logro no encontrado en este equipo")
  const season = requestedSeasonId === undefined
    ? logro.scope === "SEASONAL" ? await prisma.season.findFirst({ where: { teamId, status: "ACTIVE" } }) : null
    : requestedSeasonId === null ? null : await prisma.season.findFirst({ where: { teamId, id: requestedSeasonId } })
  const seasonId = season?.id ?? null
  if ((requestedSeasonId === undefined && logro.scope === "SEASONAL" && !season) || (requestedSeasonId != null && !season)) return null
  const routeScope = requestedSeasonId === undefined ? logro.scope : seasonId === null ? "PERMANENT" : "SEASONAL"
  const [progress, route] = await Promise.all([
    prisma.achievementProgress.findFirst({ where: { userId, logroId, seasonId } }),
    prisma.achievementRoute.findFirst({ where: { userId, logroId, seasonId, scope: routeScope, ...(requestedSeasonId === undefined ? { endedAt: null } : {}) }, orderBy: { generation: "desc" } }),
  ])
  const award = await prisma.userLogro.findFirst({ where: { userId, logroId, seasonId, retiredAt: null, routeId: route?.id ?? null } })
  const events = route ? await prisma.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } }) : []
  const grants = activeLevelGrants(events)
  const level = grants[grants.length - 1]?.level ?? null
  const currentValue = route?.currentValue ?? progress?.currentValue ?? 0
  const levelIndex = logro.levels.findIndex(item => item.level === level)
  const targetValue = logro.kind === "LEVELLED" ? logro.levels[levelIndex + 1]?.targetValue ?? logro.levels[logro.levels.length - 1]?.targetValue ?? null : logro.targetValue
  const statisticLink = (await statisticLinksForPlayer(teamId, userId, seasonId)).get(logroId) ?? null
  return {
    ...(targetValue === null ? { currentValue, targetValue: null, seasonId, status: award ? "AWARDED" : "NOT_STARTED" } : linkedStatisticProgress(progressDTO(currentValue, targetValue, seasonId, logro.kind === "LEVELLED" ? level === "PLATINUM" : Boolean(award)), statisticLink ?? undefined)),
    routeId: route?.id ?? null, version: route?.version ?? 0, level,
    statisticLink,
    effectivePoints: route ? await routeCredit(prisma, route.id) : award?.awardedPoints ?? 0,
    levels: logro.levels.map(({ level, targetValue, totalPoints }) => ({ level, targetValue, totalPoints })),
  }
}

// 📚 La ruta anterior delega en el mismo diario que las correcciones explícitas.
export async function applyProgressDelta(teamId: number, logroId: number, userId: number, delta: number, actorId: number, reason: string) {
  const logro = await prisma.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null } })
  if (!logro) throw new AppError(404, "Logro no encontrado")
  if (logro.kind !== "PROGRESSIVE" && logro.kind !== "LEVELLED") throw new AppError(409, "Este logro no admite progreso parcial")
  const seasonId = await awardSeasonId(prisma, teamId, logro.scope)
  const [route, legacy] = await Promise.all([
    prisma.achievementRoute.findFirst({ where: { logroId, userId, seasonId, scope: logro.scope, endedAt: null } }),
    prisma.achievementProgress.findFirst({ where: { logroId, userId, seasonId } }),
  ])
  const current = route?.currentValue ?? legacy?.currentValue ?? 0
  const value = Math.max(0, current + delta)
  if (!Number.isSafeInteger(value) || value > 2147483647) throw new AppError(400, "Avance fuera de límites")
  // 📚 La ruta antigua reutiliza la escritura auditada y detecta una modificación concurrente.
  const { controlAchievement } = await import("./achievementControl")
  await controlAchievement(teamId, logroId, actorId, { userId, seasonId, expectedVersion: route?.version ?? 0, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value, reason })
  return readAchievementProgress(teamId, logroId, userId)
}
