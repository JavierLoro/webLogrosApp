import { Prisma } from "@prisma/client"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { lockMemberships } from "./membershipLifecycle"

// 📚 La gobernanza vive en transacciones: autorización y escritura deben observar el mismo estado bloqueado.
export async function teamGovernance(teamId: number, actorId: number, db = prisma) {
  return db.$transaction(async tx => {
    const actor = (await lockMemberships(tx, teamId, [actorId])).find(m => m.userId === actorId)
    if (!actor || actor.archivedAt !== null || actor.role !== "TEAM_ADMIN") throw new AppError(403, "No eres administrador activo")
    const team = await tx.team.findUnique({ where: { id: teamId }, select: { ownerUserId: true } })
    if (!team) throw new AppError(404, "Equipo no encontrado")
    return { ownerUserId: team.ownerUserId, canManageAdmins: team.ownerUserId === actorId }
  })
}

// 📚 El mismo orden que archivo/salida (membresías ordenadas → Team) evita bloqueos cruzados.
async function locked(tx: Prisma.TransactionClient, teamId: number, actorId: number, targetId: number) {
  const rows = await lockMemberships(tx, teamId, [actorId, targetId])
  const actor = rows.find(x => x.userId === actorId), target = rows.find(x => x.userId === targetId)
  await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR UPDATE`
  const team = await tx.team.findUnique({ where: { id: teamId }, select: { ownerUserId: true } })
  if (!actor || actor.archivedAt !== null || actor.role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede modificar este equipo")
  if (!team) throw new AppError(404, "Equipo no encontrado")
  if (team.ownerUserId === null) throw new AppError(409, "La titularidad del equipo está pendiente", "TEAM_OWNER_UNASSIGNED")
  if (!target || target.archivedAt !== null) throw new AppError(404, "Miembro no encontrado")
  if (team.ownerUserId !== actorId) throw new AppError(403, "Solo el propietario puede gestionar administradores y titularidad")
  return { actor, target, team }
}

export async function changeMemberRole(teamId: number, actorId: number, targetId: number, role: "TEAM_ADMIN" | "PLAYER") {
  return prisma.$transaction(async tx => {
    const { target, team } = await locked(tx, teamId, actorId, targetId)
    if (team.ownerUserId === targetId && role !== "TEAM_ADMIN") throw new AppError(409, "El propietario debe transferir la titularidad antes de dejar la administración")
    await tx.teamMembership.update({ where: { id: target.id }, data: { role } })
    return { userId: targetId, role }
  })
}

export async function transferOwnership(teamId: number, actorId: number, targetId: number, leaveAdministration: boolean) {
  return prisma.$transaction(async tx => {
    const { target } = await locked(tx, teamId, actorId, targetId)
    if (targetId === actorId) throw new AppError(409, "No puedes transferirte la titularidad a ti mismo")
    if (target.role !== "TEAM_ADMIN") await tx.teamMembership.update({ where: { id: target.id }, data: { role: "TEAM_ADMIN" } })
    await tx.team.update({ where: { id: teamId }, data: { ownerUserId: targetId } })
    if (leaveAdministration) await tx.teamMembership.updateMany({ where: { teamId, userId: actorId, archivedAt: null }, data: { role: "PLAYER" } })
    const me = await tx.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: actorId, teamId } }, select: { role: true } })
    return { ownerUserId: targetId, meRole: me.role }
  })
}

