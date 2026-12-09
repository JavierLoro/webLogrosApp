import { createHash } from "node:crypto"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { lockMemberships } from "./membershipLifecycle"
import { lockAchievementProgress } from "./achievementProgress"
import { getOrCreateAchievementRoute, routeCredit } from "./achievementRoute"
import { activeLevelGrants, additionalLevelPoints, levelOrder } from "./levelPoints"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { preparePermanentRevisions, revisePermanentRankings } from "./permanentRankingRevision"
import { statisticsReady } from "./statisticsAvailability"
import { createNotifiedAchievementEvent } from "./playerNotificationEvents"

type Level = "BRONZE" | "SILVER" | "GOLD" | "PLATINUM"
type Control = { userId: number; seasonId: number | null; routeId?: number; expectedVersion: number; operationKey: string; action: "GRANT" | "REVOKE" | "CORRECT_POINTS" | "CORRECT_PROGRESS"; level?: Level; value?: number; reason: string; exception?: boolean }

// 📚 La huella incluye actor y destino: una clave repetida nunca autoriza otra acción.
export async function controlAchievement(teamId: number, logroId: number, actorId: number, input: Control) {
  const fingerprint = createHash("sha256").update(JSON.stringify([teamId, logroId, actorId, input.userId, input.seasonId, input.routeId ?? null, input.expectedVersion, input.action, input.level ?? null, input.value ?? null, input.reason, input.exception ?? false])).digest("hex")
  return prisma.$transaction(async tx => {
    await lockEligibleActor(tx, actorId)
    const members = await lockMemberships(tx, teamId, [actorId, input.userId])
    if (!members.some(member => member.userId === actorId && member.role === "TEAM_ADMIN" && member.archivedAt === null)) throw new AppError(403, "Solo un administrador activo puede modificar")
    const targetActive = members.some(member => member.userId === input.userId && member.archivedAt === null)
    if (!targetActive && input.routeId === undefined) throw new AppError(404, "Jugador no encontrado")
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${teamId} FOR UPDATE`
    await lockAchievementProgress(tx, logroId, input.userId)
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.operationKey}, 0))`
    const previous = await tx.achievementEvent.findUnique({ where: { operationKey: input.operationKey }, include: { route: true } })
    if (previous) {
      if (previous.requestFingerprint !== fingerprint) throw new AppError(409, "La clave ya corresponde a otra operación")
      return { routeId: previous.routeId, version: previous.route.version, replayed: true }
    }
    const logro = await tx.logro.findFirst({ where: { id: logroId, teamId, ...(input.routeId === undefined ? { retiredAt: null } : {}) }, include: { levels: true } })
    if (!logro) throw new AppError(404, "Logro no encontrado")
    // 📚 El contador vinculado tiene una sola fuente; las rectificaciones históricas explícitas conservan su flujo.
    const statisticLink = await statisticsReady(tx) ? await tx.achievementStatisticLink.findUnique({ where: { logroId } }) : null
    const historical = input.seasonId !== null && await tx.season.findFirst({ where: { id: input.seasonId, teamId, status: "CLOSED" } })
    if (statisticLink && !historical) throw new AppError(409, "Edita la estadística vinculada para actualizar este logro")
    if (input.action === "GRANT" && input.level !== undefined && logro.kind !== "LEVELLED") throw new AppError(400, "Este logro no tiene niveles")
    if (input.seasonId !== null) await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${input.seasonId} AND "teamId" = ${teamId} FOR UPDATE`
    const season = input.seasonId === null ? null : await tx.season.findFirst({ where: { id: input.seasonId, teamId } })
    if ((!input.routeId && logro.scope === "PERMANENT" && input.seasonId !== null) || (!input.routeId && logro.scope === "SEASONAL" && !season) || (input.seasonId !== null && !season)) throw new AppError(409, "Periodo no válido para este logro")
    if (season?.status === "PLANNED") throw new AppError(409, "La temporada aún no ha comenzado")
    const route = input.routeId
      ? await tx.achievementRoute.findFirst({ where: { id: input.routeId, logroId, userId: input.userId, seasonId: input.seasonId } })
      : await getOrCreateAchievementRoute(tx, logroId, input.userId, logro.scope, input.seasonId)
    if (!route) throw new AppError(404, "Recorrido no encontrado")
    if (logro.retiredAt && season?.status !== "CLOSED" && route.endedAt === null) throw new AppError(409, "Solo se puede rectificar el historial de un logro retirado")
    if (!targetActive && season?.status !== "CLOSED" && route.endedAt === null && !(route.scope === "PERMANENT" && input.action !== "GRANT" && await tx.userLogro.count({ where: { routeId: route.id } }))) throw new AppError(404, "Recorrido histórico no encontrado")
    if (route.version !== input.expectedVersion) throw new AppError(409, "El recorrido cambió; recarga antes de actuar")
    const credit = await routeCredit(tx, route.id)
    let active = await tx.userLogro.findFirst({ where: { routeId: route.id, retiredAt: null } })
    if (!active && !targetActive) {
      const [awards, history] = await Promise.all([
        tx.userLogro.findMany({ where: { routeId: route.id }, orderBy: { id: "desc" } }),
        tx.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } }),
      ])
      let baseAwarded = awards.some(award => !award.isLevelMarker)
      for (const event of history) {
        if (event.action === "GRANT" && event.level === null) baseAwarded = true
        if (event.action === "REVOKE" && event.level === null) baseAwarded = false
      }
      // 📚 La baja retira la ficha actual, pero no equivale a revocar su concesión histórica.
      if (baseAwarded || activeLevelGrants(history).length) active = awards[0] ?? null
    }
    const revisions = input.seasonId === null ? await preparePermanentRevisions(tx, teamId, route.id) : season?.status === "CLOSED" ? await preparePermanentRevisions(tx, teamId, route.id, season.id) : []
    let delta = 0, nextValue = route.currentValue, afterActive = Boolean(active)
    if (input.action === "CORRECT_PROGRESS") {
      if (input.value === undefined) throw new AppError(400, "Falta el avance")
      nextValue = input.value
    } else if (input.action === "CORRECT_POINTS") {
      if (!active || input.value === undefined) throw new AppError(409, "Se necesita una concesión activa")
      delta = input.value - credit
    } else if (input.action === "REVOKE") {
      if (!active) throw new AppError(409, "No existe una concesión activa")
      if (input.level) {
        const history = await tx.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } })
        const granted = activeLevelGrants(history)
        const removed = granted.filter(grant => levelOrder.indexOf(grant.level) >= levelOrder.indexOf(input.level!))
        if (!removed.length) throw new AppError(409, "No hay niveles concedidos desde ese nivel")
        // 📚 Al revocar se restan solo las diferencias concedidas; una corrección previa no puede producir crédito negativo.
        delta = -Math.min(credit, removed.reduce((sum, grant) => sum + grant.pointsDelta, 0))
        const remains = granted.some(grant => levelOrder.indexOf(grant.level) < levelOrder.indexOf(input.level!))
        if (!remains && active.isLevelMarker) {
          await tx.userLogro.update({ where: { id: active.id }, data: { retiredAt: new Date() } })
          afterActive = false
        }
      } else {
        delta = -credit
        await tx.userLogro.update({ where: { id: active.id }, data: { retiredAt: new Date() } })
        afterActive = false
      }
    } else if (logro.kind === "LEVELLED") {
      const level = logro.levels.find(item => item.level === input.level)
      if (!level) throw new AppError(400, "Nivel no válido")
      const history = await tx.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } })
      const highest = activeLevelGrants(history).reduce((max, event) => Math.max(max, levelOrder.indexOf(event.level)), -1)
      if (levelOrder.indexOf(level.level) <= highest) throw new AppError(409, "Nivel ya concedido")
      if (route.currentValue < level.targetValue && !input.exception) throw new AppError(409, "La meta no se ha alcanzado")
      delta = additionalLevelPoints(level.totalPoints, credit)
      if (!active) await tx.userLogro.create({ data: { userId: input.userId, logroId, seasonId: input.seasonId, routeId: route.id, awardedPoints: 0, isLevelMarker: true } })
      afterActive = true
    } else {
      if (active) throw new AppError(409, "El logro ya está concedido")
      if (logro.kind === "PROGRESSIVE" && route.currentValue < (logro.targetValue ?? 0) && !input.exception) throw new AppError(409, "La meta no se ha alcanzado")
      await tx.userLogro.create({ data: { userId: input.userId, logroId, seasonId: input.seasonId, routeId: route.id, awardedPoints: logro.puntos } })
      afterActive = true
    }
    // 📚 El evento y la versión se confirman juntos; el contador no concede ni revoca por sí solo.
    await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: input.action, level: input.action === "GRANT" || input.action === "REVOKE" ? input.level : undefined, pointsDelta: delta, beforeValue: input.action === "CORRECT_PROGRESS" ? route.currentValue : credit, afterValue: input.action === "CORRECT_PROGRESS" ? nextValue : input.action === "GRANT" && logro.kind !== "LEVELLED" ? credit + logro.puntos : credit + delta, reason: input.reason, operationKey: input.operationKey, requestFingerprint: fingerprint } })
    const updated = await tx.achievementRoute.update({ where: { id: route.id }, data: { currentValue: nextValue, version: { increment: 1 } } })
    if (revisions.length) {
      await revisePermanentRankings(tx, revisions, route.id, input.userId, logroId, active ? credit : 0, afterActive ? await routeCredit(tx, route.id) : 0, Boolean(active), afterActive, input.action, input.operationKey)
    }
    return { routeId: route.id, version: updated.version, replayed: false }
  })
}
