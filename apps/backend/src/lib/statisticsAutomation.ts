import type { Prisma, AchievementLevelName } from "@prisma/client"
import { randomUUID } from "node:crypto"
import { getOrCreateAchievementRoute, routeCredit } from "./achievementRoute"
import { activeLevelGrants, additionalLevelPoints, levelOrder } from "./levelPoints"
import { statisticsReady } from "./statisticsAvailability"
import { createNotifiedAchievementEvent } from "./playerNotificationEvents"

type Tx = Prisma.TransactionClient
type Link = Prisma.AchievementStatisticLinkGetPayload<{ include: { logro: { include: { levels: true } }; statistic: true } }>

function scaled(value: string) { const [whole, fraction = ""] = value.split("."); return BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, "0")) }
function exactInt(value: bigint) { return value % 10000n === 0n && value / 10000n <= 2147483647n ? Number(value / 10000n) : null }
function operationKey() { return randomUUID() }

async function reconcileRoute(tx: Tx, teamId: number, actorId: number, link: Link, userId: number, seasonId: number | null, source: bigint, eligible: boolean, desiredLevel: AchievementLevelName | null) {
  await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${link.logroId} AND "teamId" = ${teamId} FOR UPDATE`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${link.logroId}::integer, ${userId}::integer)`
  const route = await getOrCreateAchievementRoute(tx, link.logroId, userId, link.logro.scope, seasonId)
  const integerSource = exactInt(source)
  if (integerSource !== null && route.currentValue !== integerSource) {
    await tx.achievementEvent.create({ data: { routeId: route.id, actorId, action: "CORRECT_PROGRESS", beforeValue: route.currentValue, afterValue: integerSource, pointsDelta: 0, reason: "Estadística vinculada", operationKey: operationKey() } })
    await tx.achievementRoute.update({ where: { id: route.id }, data: { currentValue: integerSource, version: { increment: 1 } } })
  }
  const events = await tx.achievementEvent.findMany({ where: { routeId: route.id, action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" }, select: { action: true, level: true, pointsDelta: true } })
  const grants = activeLevelGrants(events)
  let active = await tx.userLogro.findFirst({ where: { routeId: route.id, retiredAt: null } })
  let changed = false
  if (link.logro.kind === "LEVELLED") {
    const wanted = desiredLevel ? levelOrder.indexOf(desiredLevel) : -1
    for (const level of levelOrder) {
      const index = levelOrder.indexOf(level)
      const has = grants.some(item => item.level === level)
      if (index <= wanted && !has) {
        const target = link.logro.levels.find(item => item.level === level)
        if (!target) continue
        const credit = await routeCredit(tx, route.id)
        const delta = additionalLevelPoints(target.totalPoints, credit)
        if (!active) active = await tx.userLogro.create({ data: { userId, logroId: link.logroId, seasonId, routeId: route.id, awardedPoints: 0, isLevelMarker: true } })
        await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "GRANT", level, pointsDelta: delta, beforeValue: credit, afterValue: credit + delta, reason: "Concesión automática por estadística", operationKey: operationKey() } })
        changed = true
      }
      if (index > wanted && has) {
        const credit = await routeCredit(tx, route.id)
        const points = wanted < 0 ? credit : grants.filter(item => levelOrder.indexOf(item.level) >= index).reduce((sum, item) => sum + item.pointsDelta, 0)
        await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "REVOKE", level, pointsDelta: -Math.min(points, credit), beforeValue: credit, afterValue: Math.max(0, credit - points), reason: "Retirada automática por estadística", operationKey: operationKey() } })
        changed = true
        break
      }
    }
    if (active && wanted < 0) {
      const remaining = await routeCredit(tx, route.id)
      if (remaining) await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "REVOKE", pointsDelta: -remaining, beforeValue: remaining, afterValue: 0, reason: "Retirada automática por estadística", operationKey: operationKey() } })
      await tx.userLogro.update({ where: { id: active.id }, data: { retiredAt: new Date() } })
      changed = true
    }
    if (changed) await tx.achievementRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } })
    return
  }
  if (eligible && !active) {
    const credit = await routeCredit(tx, route.id)
    await tx.userLogro.create({ data: { userId, logroId: link.logroId, seasonId, routeId: route.id, awardedPoints: 0 } })
    const delta = Math.max(0, link.logro.puntos - credit)
    await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "GRANT", pointsDelta: delta, beforeValue: credit, afterValue: credit + delta, reason: "Concesión automática por estadística", operationKey: operationKey() } })
    changed = true
  } else if (!eligible && active) {
    const credit = await routeCredit(tx, route.id)
    await tx.userLogro.update({ where: { id: active.id }, data: { retiredAt: new Date() } })
    await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId, action: "REVOKE", pointsDelta: -credit, beforeValue: credit, afterValue: 0, reason: "Retirada automática por estadística", operationKey: operationKey() } })
    changed = true
  }
  if (changed) await tx.achievementRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } })
}

// 📚 La reconciliación vive dentro de la transacción que cambia la estadística para que valor, progreso y puntos no queden separados.
export async function reconcileStatisticAchievements(tx: Tx, teamId: number, actorId: number, seasonId: number): Promise<void> {
  if (!await statisticsReady(tx)) return
  const links = await tx.achievementStatisticLink.findMany({ where: { teamId }, include: { logro: { include: { levels: true } }, statistic: true }, orderBy: { logroId: "asc" } })
  const memberships = await tx.teamMembership.findMany({ where: { teamId }, select: { id: true, userId: true } })
  const memberIds = memberships.map(row => row.userId)
  for (const link of links) {
    if (link.logro.retiredAt || link.statistic.archivedAt) continue
    const currentValues = await tx.teamStatisticValue.findMany({ where: { teamId, statisticId: link.statisticId, membershipId: { in: memberships.map(row => row.id) }, season: { status: { in: ["ACTIVE", "CLOSED"] } } }, select: { userId: true, value: true, seasonId: true } })
    const values = currentValues.filter(row => row.seasonId === seasonId)
    const priorRoutes = await tx.achievementRoute.findMany({ where: { logroId: link.logroId, seasonId, endedAt: null, userId: { in: memberIds } }, select: { userId: true } })
    const userIds = [...new Set([...values.map(row => row.userId), ...priorRoutes.map(row => row.userId)])].sort((a, b) => a - b)
    if (link.mode === "MAXIMUM") {
      const numeric = values.map(row => ({ userId: row.userId, value: scaled(row.value.toString()) })).filter(row => row.value > 0n)
      const max = numeric.reduce<bigint | null>((current, row) => current === null || row.value > current ? row.value : current, null)
      for (const userId of userIds) await reconcileRoute(tx, teamId, actorId, link, userId, seasonId, numeric.find(row => row.userId === userId)?.value ?? 0n, max !== null && numeric.some(row => row.userId === userId && row.value === max), null)
      continue
    }
    const all = link.logro.scope === "PERMANENT" ? currentValues : values
    const priorRoutesThreshold = await tx.achievementRoute.findMany({ where: { logroId: link.logroId, seasonId: link.logro.scope === "PERMANENT" ? null : seasonId, endedAt: null, userId: { in: memberIds } }, select: { userId: true } })
    const users = [...new Set([...all.map(row => row.userId), ...priorRoutesThreshold.map(row => row.userId)])].sort((a, b) => a - b)
    for (const userId of users) {
      const source = all.filter(row => row.userId === userId).reduce((sum, row) => sum + scaled(row.value.toString()), 0n)
      const threshold = link.threshold ? scaled(link.threshold.toString()) : scaled(String(link.logro.targetValue ?? 0))
      const eligibleLevels = link.logro.levels.filter(level => source >= BigInt(level.targetValue) * 10000n).sort((a, b) => a.targetValue - b.targetValue)
      const desiredLevel = link.logro.kind === "LEVELLED" ? eligibleLevels[eligibleLevels.length - 1]?.level ?? null : null
      await reconcileRoute(tx, teamId, actorId, link, userId, link.logro.scope === "PERMANENT" ? null : seasonId, source, source >= threshold, desiredLevel)
    }
  }
}
