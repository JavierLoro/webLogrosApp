import { Prisma, PrismaClient } from "@prisma/client"
import { AppError } from "../errors/AppError"
import prisma from "./prisma"
import { lockMediaJobCoordination } from "./mediaJobCoordination"
import { cancelActiveTargetJobs } from "./mediaJobCancellation"
import { imageReferenceCount } from "./mediaTargets"
import { z } from "zod"
import { mediaAssetVariantSchema } from "./mediaPublication"
import { readTeam, type RankingSnapshot } from "./teamRead"
import { statisticsReady } from "./statisticsAvailability"

type LockedMember = { id: number; userId: number; role: string; archivedAt: Date | null }

// 📚 Ordenar actor y objetivo evita que dos operaciones opuestas bloqueen una fila cada una y esperen circularmente.
export async function lockMemberships(tx: Prisma.TransactionClient, teamId: number, userIds: number[]) {
  return tx.$queryRaw<LockedMember[]>(Prisma.sql`
    SELECT "id", "userId", "role", "archivedAt" FROM "TeamMembership"
    WHERE "teamId" = ${teamId} AND "userId" IN (${Prisma.join(userIds)}) ORDER BY "id" FOR UPDATE`)
}

// 📚 Una comprobación bajo lock mantiene vigente el permiso hasta el commit; el middleware por sí solo no cierra esa carrera.
export async function lockActiveAccess(tx: Prisma.TransactionClient, teamId: number, actorId: number, admin = false, targetId?: number) {
  const rows = await lockMemberships(tx, teamId, [actorId, ...(targetId === undefined ? [] : [targetId])])
  const actor = rows.find(row => row.userId === actorId)
  if (!actor || actor.archivedAt !== null) throw new AppError(403, "No perteneces a este equipo")
  if (admin && actor.role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede modificar este equipo")
  if (targetId !== undefined && !rows.some(row => row.userId === targetId && row.archivedAt === null)) throw new AppError(404, "Jugador no encontrado en este equipo")
  return actor
}

// 📚 La fila estable conserva identidad y resultados; Team serializa el último administrador después de bloquear las membresías.
// 📚 El guard de pertenencia ata la acción a la fila que vio la interfaz: si el usuario
// 📚 salió y volvió, un clic antiguo no puede actuar sobre una generación distinta.
export async function changeMembershipAccess(teamId: number, actorId: number, targetId: number, action: "leave" | "archive" | "reactivate", db: PrismaClient = prisma, expectedMembershipId?: number) {
  return db.$transaction(async tx => {
    const rows = await lockMemberships(tx, teamId, [actorId, targetId])
    const actor = rows.find(row => row.userId === actorId)
    const target = rows.find(row => row.userId === targetId)
    if (!actor || actor.archivedAt !== null) throw new AppError(403, "No perteneces a este equipo")
    if (action === "leave" ? actorId !== targetId : actor.role !== "TEAM_ADMIN") throw new AppError(403, "No puedes cambiar este acceso")
    if (!target) throw new AppError(404, "Jugador no encontrado en este equipo")
    if (expectedMembershipId !== undefined && target.id !== expectedMembershipId) throw new AppError(409, "La ficha del jugador cambió; recarga antes de actuar")
    await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR UPDATE`
    const team = await tx.team.findUnique({ where: { id: teamId }, select: { ownerUserId: true } })
    if (team?.ownerUserId === targetId && action !== "reactivate") throw new AppError(409, "El propietario debe transferir la titularidad antes de salir")
    // 📚 Archivar o reactivar un administrador también cambia sus privilegios: no puede eludir la titularidad.
    // 📚 Fail closed: sin propietario no existe una autoridad válida para cambiar el acceso de otro administrador.
    if (action !== "leave" && target.role === "TEAM_ADMIN") {
      if (team?.ownerUserId == null) throw new AppError(409, "La titularidad del equipo está pendiente", "TEAM_OWNER_UNASSIGNED")
      if (team.ownerUserId !== actorId) throw new AppError(403, "Solo el propietario puede gestionar el acceso de administradores")
    }
    if (action !== "reactivate" && target.archivedAt === null && target.role === "TEAM_ADMIN") {
      const admins = await tx.teamMembership.count({ where: { teamId, role: "TEAM_ADMIN", archivedAt: null } })
      if (admins <= 1) throw new AppError(409, "El equipo debe conservar un administrador activo")
    }
    const archivedAt = action === "reactivate" ? null : target.archivedAt ?? new Date()
    if (action !== "reactivate") {
      // 📚 La cancelación persiste aunque reingrese antes de terminar Sharp/S3; solo negar acceso ahora no impediría ese commit tardío.
      await lockMediaJobCoordination(tx)
      const jobs = await tx.mediaJob.findMany({ where: { ownerId: targetId, teamId, activeResourceKey: { not: null } }, select: { resourceKey: true } })
      for (const job of jobs) await cancelActiveTargetJobs(tx, job.resourceKey)
    }
    return tx.teamMembership.update({ where: { id: target.id }, data: { archivedAt }, select: { userId: true, role: true, archivedAt: true } })
  })
}

// 📚 La baja contextual es una transacción: el snapshot histórico y la revocación se confirman juntos.
export async function removeMembership(teamId: number, actorId: number, targetId: number, confirm: boolean, expectedMembershipId: number, db: PrismaClient = prisma) {
  if (confirm !== true) throw new AppError(400, "La baja requiere confirmación explícita")
  return db.$transaction(async tx => {
    const currentMembers = await tx.teamMembership.findMany({ where: { teamId }, select: { userId: true } })
    const rows = await lockMemberships(tx, teamId, [...currentMembers.map(row => row.userId), actorId, targetId])
    const actor = rows.find(row => row.userId === actorId)
    const target = rows.find(row => row.userId === targetId)
    if (!actor || actor.archivedAt !== null || actor.role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador activo puede eliminar jugadores")
    if (!target || target.id !== expectedMembershipId) throw new AppError(409, "La ficha del jugador cambió; recarga antes de eliminar")
    await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR UPDATE`
    const team = await tx.team.findUnique({ where: { id: teamId }, select: { ownerUserId: true } })
    if (team?.ownerUserId === targetId) throw new AppError(409, "El propietario debe transferir la titularidad antes de eliminarse")
    if (target.role === "TEAM_ADMIN" && team?.ownerUserId !== actorId) throw new AppError(403, "Solo el propietario puede eliminar a otro administrador")
    const member = await tx.teamMembership.findUniqueOrThrow({ where: { id: target.id }, select: { displayName: true, avatarAssetId: true, user: { select: { globalAlias: true } } } })
    const alias = member.displayName?.trim() || member.user.globalAlias?.trim() || `Miembro ${targetId}`
    const removedAt = new Date()

    // 📚 Congelamos la clasificación completa antes de retirar puntos: conservar solo al eliminado desplazaría los demás puestos.
    const closed = await tx.season.findMany({ where: { teamId, status: "CLOSED" }, select: { id: true, rankingSnapshot: true } })
    const retainedAwardIds = new Set<number>()
    for (const season of closed) {
      const ranking: RankingSnapshot = season.rankingSnapshot
        ? season.rankingSnapshot as unknown as RankingSnapshot
        : (await readTeam(teamId, season.id, tx))!
      const players = ranking.players.map(player => player.id === targetId && !player.historical
        ? { ...player, displayName: alias, historical: true } : player)
      for (const id of ranking.awardIds) retainedAwardIds.add(id)
      const rankingSnapshot = JSON.parse(JSON.stringify({ ...ranking, players })) as Prisma.InputJsonValue
      const hasBaseline = !season.rankingSnapshot && await tx.seasonRankingRevision.findFirst({ where: { seasonId: season.id } })
      if (!hasBaseline) await tx.season.update({ where: { id: season.id }, data: { rankingSnapshot } })
      // 📚 La baja anonimiza también cada revisión sin recalcular sus puntos ni posiciones.
      const revisions = await tx.seasonRankingRevision.findMany({ where: { seasonId: season.id } })
      for (const revision of revisions) {
        const snapshot = revision.snapshot as unknown as RankingSnapshot
        const revisedPlayers = snapshot.players.map(player => player.id === targetId && !player.historical ? { ...player, displayName: alias, historical: true } : player)
        for (const id of snapshot.awardIds) retainedAwardIds.add(id)
        await tx.seasonRankingRevision.update({ where: { id: revision.id }, data: { snapshot: JSON.parse(JSON.stringify({ ...snapshot, players: revisedPlayers })) as Prisma.InputJsonValue } })
      }
    }

    // 📚 Publicación usa membresía → destino → coordinación: adquirir los destinos primero evita un interbloqueo con otro revisor.
    await tx.$queryRaw`SELECT "id" FROM "AchievementDraft" WHERE "userId" = ${targetId} AND "teamId" = ${teamId} ORDER BY "id" FOR UPDATE`
    await tx.$queryRaw`SELECT "id" FROM "PropuestaLogro" WHERE "userId" = ${targetId} AND "teamId" = ${teamId} ORDER BY "id" FOR UPDATE`
    await tx.$queryRaw`SELECT "id" FROM "CommunityProposal" WHERE "proposerId" = ${targetId} AND "teamId" = ${teamId} ORDER BY "id" FOR UPDATE`
    const drafts = await tx.achievementDraft.findMany({ where: { userId: targetId, teamId }, select: { imageAssetId: true } })
    const pendingProposals = await tx.propuestaLogro.findMany({ where: { userId: targetId, teamId, status: "PENDING" }, select: { imageAssetId: true } })
    const pendingCommunity = await tx.communityProposal.findMany({ where: { proposerId: targetId, teamId, status: "PENDING" }, select: { imageAssetId: true } })
    const assets = new Set([member.avatarAssetId, ...drafts.map(d => d.imageAssetId), ...pendingProposals.map(p => p.imageAssetId), ...pendingCommunity.map(p => p.imageAssetId)].filter((id): id is string => id !== null))
    await lockMediaJobCoordination(tx)
    const jobs = await tx.mediaJob.findMany({ where: { ownerId: targetId, teamId, activeResourceKey: { not: null } }, select: { resourceKey: true } })
    for (const job of jobs) await cancelActiveTargetJobs(tx, job.resourceKey)
    // 📚 El alias se fija una sola vez por generación: una segunda baja no renombra decisiones antiguas.
    await tx.solicitudLogro.updateMany({ where: { userId: targetId, logro: { teamId }, authorAlias: null }, data: { authorAlias: alias } })
    await tx.propuestaLogro.updateMany({ where: { userId: targetId, teamId, authorAlias: null }, data: { authorAlias: alias } })
    await tx.solicitudLogro.updateMany({ where: { userId: targetId, status: "PENDING", logro: { teamId } }, data: { status: "CANCELED", reviewedAt: removedAt } })
    await tx.propuestaLogro.updateMany({ where: { userId: targetId, teamId, status: "PENDING" }, data: { status: "CANCELED", reviewedAt: removedAt, imageAssetId: null, imageRepairAllowed: false } })
    // 📚 La propuesta comunitaria pendiente se cancela sin borrar su decisión ni tocar otros equipos.
    await tx.communityProposal.updateMany({ where: { proposerId: targetId, teamId, status: "PENDING" }, data: { status: "CANCELED", reviewedAt: removedAt, imageAssetId: null } })
    await tx.achievementDraft.updateMany({ where: { userId: targetId, teamId }, data: { status: "DISCARDED", fields: {}, imageAssetId: null, resultId: null, submittedVersion: null, version: { increment: 1 }, updatedAt: removedAt } })
    // 📚 Solo conservamos concesiones necesarias para los cerrados: las actuales sin referencia histórica se eliminan.
    await tx.userLogro.deleteMany({ where: { userId: targetId, logro: { teamId }, routeId: null, retiredAt: null, id: { notIn: [...retainedAwardIds] } } })
    await tx.userLogro.updateMany({ where: { userId: targetId, logro: { teamId }, retiredAt: null }, data: { retiredAt: removedAt } })
    // 📚 Una reincorporación crea otra generación, sin recuperar el avance del recorrido retirado.
    await tx.achievementRoute.updateMany({ where: { userId: targetId, logro: { teamId }, endedAt: null }, data: { endedAt: removedAt } })
    await tx.achievementProgress.deleteMany({ where: { userId: targetId, logro: { teamId } } })
    // 📚 Solo las filas cerradas sobreviven desligadas de la ficha; el reingreso obtiene otra membresía y parte sin acumulado.
    if (await statisticsReady(tx)) await tx.teamStatisticValue.deleteMany({ where: { membershipId: target.id, season: { status: { not: "CLOSED" } } } })
    await tx.teamMembership.delete({ where: { id: target.id } })
    const activeSeason = await tx.season.findFirst({ where: { teamId, status: "ACTIVE" }, select: { id: true } })
    if (activeSeason) {
      const { reconcileStatisticAchievements } = await import("./statisticsAutomation")
      await reconcileStatisticAchievements(tx, teamId, actorId, activeSeason.id)
    }
    // 📚 El diario queda confirmado con la baja; S3 se limpia después y un fallo remoto no restaura acceso ni pierde el reintento.
    for (const id of assets) {
      if (await imageReferenceCount(tx, id) !== 0) continue
      const asset = await tx.mediaAsset.findFirstOrThrow({ where: { id, teamId, globalOwnerId: null } })
      const variants = z.array(mediaAssetVariantSchema).min(1).max(3).parse(asset.variants)
      await tx.mediaAsset.update({ where: { id }, data: { state: "RETIRED" } })
      await tx.mediaAssetCleanup.upsert({ where: { assetId: id }, create: { assetId: id, keys: variants.map(v => v.key) }, update: { status: "PENDING", completedAt: null } })
    }
    return { userId: targetId, removedAt }
  }, { timeout: 15_000 })
}
