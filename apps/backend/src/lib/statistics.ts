import { Prisma } from "@prisma/client"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { lockMemberships } from "./membershipLifecycle"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { reconcileStatisticAchievements } from "./statisticsAutomation"
import { requireStatistics } from "./statisticsAvailability"

type Db = typeof prisma | Prisma.TransactionClient
type Change = { userId: number; statisticId: number; value: string | null; expectedVersion: number; expectedUpdatedAt?: string }

// 📚 El mismo orden de membresías y equipo serializa edición, bajas y cierre sin perder una corrección concurrente.
export async function lockStatisticsTeam(tx: Prisma.TransactionClient, teamId: number, actorId: number) {
  await lockEligibleActor(tx, actorId)
  const ids = await tx.teamMembership.findMany({ where: { teamId }, select: { userId: true } })
  const members = await lockMemberships(tx, teamId, [...ids.map(row => row.userId), actorId])
  if (!members.some(row => row.userId === actorId && row.archivedAt === null && row.role === "TEAM_ADMIN")) throw new AppError(403, "Solo un administrador activo puede modificar estadísticas")
  await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR UPDATE`
  return members
}

async function selectedSeason(teamId: number, seasonId: number | undefined, db: Db) {
  const season = seasonId === undefined
    ? await db.season.findFirst({ where: { teamId, status: "ACTIVE" } })
    : await db.season.findFirst({ where: { id: seasonId, teamId } })
  if (seasonId !== undefined && !season) throw new AppError(404, "Temporada no encontrada")
  if (season?.status === "PLANNED") throw new AppError(409, "La temporada aún no ha comenzado")
  return season
}

// 📚 El acumulado se consulta incluso sin temporada activa; una ficha nueva no hereda las filas de una eliminada.
export async function listTeamStatistics(teamId: number, seasonId: number | undefined, userId?: number, includeMeta = false, db: Db = prisma) {
  await requireStatistics(db)
  const season = await selectedSeason(teamId, seasonId, db)
  const members = await db.teamMembership.findMany({ where: { teamId, ...(userId === undefined ? {} : { userId, archivedAt: null }) }, select: { id: true, userId: true } })
  if (userId !== undefined && !members.length) throw new AppError(404, "Jugador no encontrado")
  const stats = await db.teamStatistic.findMany({ where: { teamId, ...(season?.status === "CLOSED" ? {} : { archivedAt: null }) }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] })
  const rows = await db.teamStatisticValue.findMany({ where: { teamId, statisticId: { in: stats.map(row => row.id) }, membershipId: { in: members.map(row => row.id) }, season: { status: { in: ["ACTIVE", "CLOSED"] } } } })
  return stats.map(stat => {
    const own = rows.filter(row => row.statisticId === stat.id)
    return { id: stat.id, name: stat.name, unit: stat.unit, sortOrder: stat.sortOrder, seasonId: season?.id ?? null,
      global: userId !== undefined && own.length ? own.reduce((total, row) => total.add(row.value), new Prisma.Decimal(0)).toString() : null,
      values: own.filter(row => row.seasonId === season?.id).map(row => ({ userId: row.userId, value: row.value.toString(), ...(includeMeta ? { previousValue: row.previousValue?.toString() ?? null, updatedAt: row.updatedAt, updatedById: row.updatedById, version: row.version } : {}) })) }
  })
}

export async function listAdminStatistics(teamId: number, db: Db = prisma) {
  await requireStatistics(db)
  return db.teamStatistic.findMany({ where: { teamId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], include: { achievementLinks: { select: { logroId: true, mode: true, threshold: true } } } })
}

async function definitionWrite<T>(teamId: number, actorId: number, write: (tx: Prisma.TransactionClient) => Promise<T>) {
  try { return await prisma.$transaction(async tx => { await requireStatistics(tx); await lockStatisticsTeam(tx, teamId, actorId); return write(tx) }, { timeout: 30000 }) }
  catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new AppError(409, "Ya existe una estadística con ese nombre"); throw error }
}

export async function createTeamStatistic(teamId: number, actorId: number, input: { name: string; unit?: string | null }) {
  return definitionWrite(teamId, actorId, tx => tx.teamStatistic.create({ data: { teamId, name: input.name, unit: input.unit ?? null } }))
}

export async function updateTeamStatistic(teamId: number, id: number, actorId: number, input: { name?: string; unit?: string | null; sortOrder?: number; archived?: boolean }) {
  return definitionWrite(teamId, actorId, async tx => {
    if (!await tx.teamStatistic.findFirst({ where: { id, teamId } })) throw new AppError(404, "Estadística no encontrada")
    if (input.archived && await tx.achievementStatisticLink.count({ where: { teamId, statisticId: id } })) throw new AppError(409, "Desvincula sus logros antes de archivar la estadística")
    return tx.teamStatistic.update({ where: { id }, data: { ...(input.name === undefined ? {} : { name: input.name }), ...(input.unit === undefined ? {} : { unit: input.unit }), ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }), ...(input.archived === undefined ? {} : { archivedAt: input.archived ? new Date() : null }) } })
  })
}

// 📚 Ambas orientaciones escriben el mismo lote atómico; comprobar la versión también al borrar evita perder cambios ajenos.
async function updateValues(teamId: number, actorId: number, seasonId: number, changes: Change[]) {
  return prisma.$transaction(async tx => {
    await requireStatistics(tx)
    const members = await lockStatisticsTeam(tx, teamId, actorId)
    await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${seasonId} AND "teamId" = ${teamId} FOR UPDATE`
    const season = await selectedSeason(teamId, seasonId, tx)
    if (season?.status !== "ACTIVE") throw new AppError(409, "Solo se pueden editar estadísticas de la temporada activa")
    const keys = changes.map(row => `${row.statisticId}:${row.userId}`)
    if (new Set(keys).size !== keys.length) throw new AppError(400, "El lote contiene valores repetidos")
    const output = []
    for (const item of changes) {
      const member = members.find(row => row.userId === item.userId && row.archivedAt === null)
      if (!member) throw new AppError(404, "Jugador no encontrado en este equipo")
      if (!await tx.teamStatistic.findFirst({ where: { id: item.statisticId, teamId, archivedAt: null } })) throw new AppError(404, "Estadística no encontrada")
      const current = await tx.teamStatisticValue.findFirst({ where: { statisticId: item.statisticId, membershipId: member.id, seasonId } })
      if ((current?.version ?? 0) !== item.expectedVersion) throw new AppError(409, "La estadística cambió; recarga antes de guardar")
      if (item.expectedUpdatedAt && current?.updatedAt.toISOString() !== new Date(item.expectedUpdatedAt).toISOString()) throw new AppError(409, "La estadística cambió; recarga antes de guardar")
      if (item.value === null) { if (current) await tx.teamStatisticValue.delete({ where: { id: current.id } }); continue }
      const value = new Prisma.Decimal(item.value)
      if (current?.value.eq(value)) { output.push(current); continue }
      output.push(current
        ? await tx.teamStatisticValue.update({ where: { id: current.id }, data: { value, previousValue: current.value, updatedById: actorId, version: { increment: 1 } } })
        : await tx.teamStatisticValue.create({ data: { teamId, statisticId: item.statisticId, userId: item.userId, membershipId: member.id, seasonId, value, previousValue: null, updatedById: actorId, version: 1 } }))
    }
    await reconcileStatisticAchievements(tx, teamId, actorId, seasonId)
    return output
  }, { timeout: 30000 })
}

export async function updateStatisticValues(teamId: number, statisticId: number, actorId: number, seasonId: number, values: Array<{ userId: number; value: string | null; expectedVersion: number; expectedUpdatedAt?: string }>) {
  return updateValues(teamId, actorId, seasonId, values.map(row => ({ ...row, statisticId })))
}

export async function updatePlayerStatisticValues(teamId: number, userId: number, actorId: number, seasonId: number, values: Array<{ statisticId: number; value: string | null; expectedVersion: number; expectedUpdatedAt?: string }>) {
  return updateValues(teamId, actorId, seasonId, values.map(row => ({ ...row, userId })))
}

export async function linkAchievementStatistic(teamId: number, actorId: number, input: { logroId: number; statisticId: number; mode: "THRESHOLD" | "MAXIMUM"; threshold?: string | null }) {
  return definitionWrite(teamId, actorId, async tx => {
    const [logro, statistic] = await Promise.all([tx.logro.findFirst({ where: { id: input.logroId, teamId, retiredAt: null }, include: { levels: true } }), tx.teamStatistic.findFirst({ where: { id: input.statisticId, teamId, archivedAt: null } })])
    if (!logro || !statistic) throw new AppError(404, "Logro o estadística no encontrado")
    if (input.mode === "MAXIMUM" && (logro.scope !== "SEASONAL" || logro.kind !== "STANDARD")) throw new AppError(409, "El premio al máximo requiere un logro estándar de temporada")
    const threshold = input.mode === "THRESHOLD" && logro.kind !== "LEVELLED" ? new Prisma.Decimal(input.threshold ?? logro.targetValue ?? 0) : null
    if (input.mode === "THRESHOLD" && logro.kind !== "LEVELLED" && !threshold?.greaterThan(0)) throw new AppError(400, "La meta debe ser mayor que cero")
    const result = await tx.achievementStatisticLink.upsert({ where: { logroId: input.logroId }, create: { teamId, logroId: input.logroId, statisticId: input.statisticId, mode: input.mode, threshold }, update: { statisticId: input.statisticId, mode: input.mode, threshold } })
    const active = await tx.season.findFirst({ where: { teamId, status: "ACTIVE" } })
    if (active) await reconcileStatisticAchievements(tx, teamId, actorId, active.id)
    return result
  })
}

export async function unlinkAchievementStatistic(teamId: number, actorId: number, logroId: number) {
  return definitionWrite(teamId, actorId, async tx => {
    const deleted = await tx.achievementStatisticLink.deleteMany({ where: { teamId, logroId } })
    if (!deleted.count) throw new AppError(404, "Vínculo no encontrado")
    // 📚 Desvincular conserva el premio ya concedido; la UI confirma que pasa a control manual.
  })
}
