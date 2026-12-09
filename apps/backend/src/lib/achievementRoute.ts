import type { AchievementScope, Prisma } from "@prisma/client"
import { AppError } from "../errors/AppError"
import { effectiveRouteCredit } from "./levelPoints"

// 📚 Bajo el lock logro/jugador, la primera ruta adopta solo el legado del mismo periodo.
export async function getOrCreateAchievementRoute(tx: Prisma.TransactionClient, logroId: number, userId: number, scope: AchievementScope, seasonId: number | null) {
  const current = await tx.achievementRoute.findFirst({ where: { logroId, userId, scope, seasonId, endedAt: null } })
  if (current) return current
  const [last, generationResult] = await Promise.all([
    tx.achievementRoute.findFirst({ where: { logroId, userId, scope, seasonId }, select: { id: true } }),
    tx.achievementRoute.aggregate({ where: { logroId, userId }, _max: { generation: true } }),
  ])
  const generation = generationResult._max.generation ?? 0
  const progress = last ? null : await tx.achievementProgress.findFirst({ where: { logroId, userId, seasonId } })
  const route = await tx.achievementRoute.create({ data: { logroId, userId, scope, seasonId, generation: generation + 1, currentValue: progress?.currentValue ?? 0 } })
  // 📚 Una concesión retirada pertenece a otra ficha y nunca debe volver con una reincorporación.
  await tx.userLogro.updateMany({ where: { logroId, userId, seasonId, routeId: null, retiredAt: null }, data: { routeId: route.id } })
  return route
}

// 📚 Solo los eventos de este recorrido modifican su crédito; no se mezclan temporadas.
export async function routeCredit(tx: Prisma.TransactionClient, routeId: number) {
  const [awards, events] = await Promise.all([
    tx.userLogro.findMany({ where: { routeId }, select: { awardedPoints: true } }),
    tx.achievementEvent.findMany({ where: { routeId }, select: { pointsDelta: true } }),
  ])
  const legacy = awards.reduce((sum, award) => sum + award.awardedPoints, 0)
  try { return effectiveRouteCredit(legacy, events.map(event => event.pointsDelta)) }
  catch { throw new AppError(409, "El crédito del recorrido no es válido") }
}
