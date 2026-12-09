import { Prisma } from "@prisma/client"
import { z } from "zod"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { lockMemberships } from "./membershipLifecycle"
import { lockAchievementProgress } from "./achievementProgress"
import { getOrCreateAchievementRoute } from "./achievementRoute"
import { achievementEditSchema } from "../schemas/logros"
import { achievementDefinitionHash } from "./achievementDefinition"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { statisticsReady } from "./statisticsAvailability"

type Edit = z.infer<typeof achievementEditSchema>

// 📚 Las filas legacy solo cuentan si aún no fueron incorporadas a una generación histórica.
async function scopeActivity(db: Prisma.TransactionClient, logroId: number, scope: "PERMANENT" | "SEASONAL", seasonId: number | null) {
  const [routes, progresses, awards] = await Promise.all([
    db.achievementRoute.findMany({ where: { logroId, scope, seasonId }, select: { userId: true, endedAt: true } }),
    db.achievementProgress.findMany({ where: { logroId, seasonId }, select: { userId: true } }),
    db.userLogro.findMany({ where: { logroId, seasonId, retiredAt: null, OR: [{ routeId: null }, { route: { endedAt: null } }] }, select: { userId: true } }),
  ])
  const knownRoutes = new Set(routes.map(route => route.userId))
  return new Set([...routes.filter(route => route.endedAt === null), ...progresses.filter(row => !knownRoutes.has(row.userId)), ...awards].map(row => row.userId))
}

// 📚 La vista previa informa del destino sin reservarlo: la escritura vuelve a validarlo bajo lock.
export async function previewAchievementScope(teamId: number, logroId: number, scope: "PERMANENT" | "SEASONAL", sourceSeasonId: number | null) {
  const logro = await prisma.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, include: { levels: true } })
  if (!logro) throw new AppError(404, "Logro no encontrado")
  if (scope === logro.scope) throw new AppError(400, "El alcance no cambia")
  if ((logro.scope === "PERMANENT" && sourceSeasonId !== null) || (logro.scope === "SEASONAL" && (sourceSeasonId === null || !await prisma.season.findFirst({ where: { id: sourceSeasonId, teamId } })))) throw new AppError(400, "Periodo de origen no válido")
  const destination = scope === "SEASONAL" ? await prisma.season.findFirst({ where: { teamId, status: "ACTIVE" }, select: { id: true, name: true } }) : null
  if (scope === "SEASONAL" && !destination) throw new AppError(409, "Este equipo no tiene temporada activa")
  const destSeasonId = destination?.id ?? null
  const [source, conflicts] = await Promise.all([
    scopeActivity(prisma, logroId, logro.scope, sourceSeasonId), scopeActivity(prisma, logroId, scope, destSeasonId),
  ])
  return { definitionHash: achievementDefinitionHash(logro), from: { scope: logro.scope, seasonId: sourceSeasonId }, to: { scope, seasonId: destSeasonId, seasonName: destination?.name ?? null }, affected: source.size, conflicts: [...source].filter(id => conflicts.has(id)).length, effects: { newProgress: 0, transferCopiesProgress: true, transferCopiesPoints: false, grantsCreated: false } }
}

// 📚 El mismo lock de definición serializa edición, concesión y elección de recorrido.
export async function editAchievement(teamId: number, logroId: number, actorId: number, input: Edit) {
  return prisma.$transaction(async tx => {
    await lockEligibleActor(tx, actorId)
    // 📚 Bloquear toda la plantilla en orden impide que una baja concurrente deje rutas nuevas huérfanas.
    const memberships = await tx.teamMembership.findMany({ where: { teamId }, select: { userId: true } })
    const locked = await lockMemberships(tx, teamId, [...memberships.map(member => member.userId), actorId])
    if (!locked.some(member => member.userId === actorId && member.role === "TEAM_ADMIN" && member.archivedAt === null)) throw new AppError(403, "Solo un administrador activo puede editar")
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${teamId} FOR UPDATE`
    const logro = await tx.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, include: { levels: true } })
    if (!logro) throw new AppError(404, "Logro no encontrado")
    if (await statisticsReady(tx) && await tx.achievementStatisticLink.findUnique({ where: { logroId } })) throw new AppError(409, "Desvincula la estadística antes de cambiar las reglas del logro")
    if (logro.scope !== input.expectedScope) throw new AppError(409, "El alcance cambió; revisa el efecto de nuevo")
    if (achievementDefinitionHash(logro) !== input.expectedDefinitionHash) throw new AppError(409, "La definición cambió; recarga antes de guardar")
    const changingScope = logro.scope !== input.definition.scope
    if (changingScope !== Boolean(input.scopeChange)) throw new AppError(400, "Selecciona nuevo recorrido o traslado al cambiar alcance")
    if (changingScope && input.scopeChange) {
      const sourceSeasonId = input.scopeChange.sourceSeasonId
      if ((logro.scope === "PERMANENT" && sourceSeasonId !== null) || (logro.scope === "SEASONAL" && (sourceSeasonId === null || !await tx.season.findFirst({ where: { id: sourceSeasonId, teamId } })))) throw new AppError(400, "Periodo de origen no válido")
      const destination = input.definition.scope === "SEASONAL" ? await tx.season.findFirst({ where: { teamId, status: "ACTIVE" } }) : null
      if (input.definition.scope === "SEASONAL" && !destination) throw new AppError(409, "Este equipo no tiene temporada activa")
      const destSeasonId = destination?.id ?? null
      // 📚 Congelar cada cerrado antes de cambiar el alcance evita reinterpretar su pasado.
      const closed = await tx.season.findMany({ where: { teamId, status: "CLOSED" }, select: { id: true }, orderBy: { id: "asc" } })
      for (const season of closed) {
        await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${season.id} FOR UPDATE`
        const locked = await tx.season.findUniqueOrThrow({ where: { id: season.id } })
        if (locked.rankingSnapshot || await tx.seasonRankingRevision.findFirst({ where: { seasonId: season.id } })) continue
        throw new AppError(409, "El ranking histórico no tiene baseline; requiere preparación antes de editar")
      }
      const [source, destinationActivity] = await Promise.all([
        scopeActivity(tx, logroId, logro.scope, sourceSeasonId), scopeActivity(tx, logroId, input.definition.scope, destSeasonId),
      ])
      const userIds = [...source].sort((a, b) => a - b)
      for (const userId of userIds) {
        await lockAchievementProgress(tx, logroId, userId)
        if (destinationActivity.has(userId)) throw new AppError(409, "El recorrido de destino ya tiene actividad")
        const source = await getOrCreateAchievementRoute(tx, logroId, userId, logro.scope, sourceSeasonId)
        await tx.achievementRoute.update({ where: { id: source.id }, data: { endedAt: new Date() } })
        const generation = (await tx.achievementRoute.aggregate({ where: { logroId, userId }, _max: { generation: true } }))._max.generation ?? 0
        await tx.achievementRoute.create({ data: { logroId, userId, scope: input.definition.scope, seasonId: destSeasonId, generation: generation + 1, currentValue: input.scopeChange.mode === "TRANSFER" ? source.currentValue : 0, sourceRouteId: input.scopeChange.mode === "TRANSFER" ? source.id : null } })
      }
    }
    const { levels, ...definition } = input.definition
    await tx.achievementLevel.deleteMany({ where: { logroId } })
    const updated = await tx.logro.update({ where: { id: logroId }, data: { ...definition, ...(levels ? { levels: { create: levels } } : {}) }, include: { levels: { orderBy: { level: "asc" } } } })
    return updated
  })
}
