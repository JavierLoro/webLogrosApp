import { Prisma } from "@prisma/client"
import { AppError } from "../errors/AppError"

export type ImageTarget = ({ teamId: number } & (
  { kind: "achievement"; id: number } | { kind: "draft"; id: string } | { kind: "proposal"; id: number } | { kind: "logo"; id: number } | { kind: "memberAvatar"; id: number }
)) | { kind: "userAvatar"; teamId: null; id: number }

// 📚 El formato del procesamiento se deriva del destino autorizado, nunca del formulario.
export function imageTargetKind(target: ImageTarget) {
  return target.kind === "userAvatar" || target.kind === "memberAvatar" ? "avatar" : target.kind === "logo" ? "logo" : "achievement"
}

// 📚 Comparar ámbito y dueño además de la clave protege también recuperación y limpieza, donde ya no hay una petición HTTP.
export function imageTargetMatches(target: ImageTarget, job: { teamId: number | null; ownerId: number }, asset?: { teamId: number | null; globalOwnerId: number | null }) {
  return target.teamId === job.teamId && (target.kind !== "userAvatar" || target.id === job.ownerId)
    && (!asset || asset.teamId === target.teamId && asset.globalOwnerId === (target.kind === "userAvatar" ? target.id : null))
}

// 📚 El destino lógico reserva el recurso; imageKind elige las variantes de Sharp.
export function imageTargetKey(target: ImageTarget): string {
  if (target.kind === "userAvatar") return `user:${target.id}:avatar`
  if (target.kind === "memberAvatar") return `team:${target.teamId}:membership:${target.id}:avatar`
  const id = target.kind === "draft" ? target.id.toLowerCase() : target.id
  return `team:${target.teamId}:${target.kind}:${id}:image`
}

// 📚 El UUID se normaliza: distintas mayúsculas no pueden reservar dos veces el mismo borrador.
export function parseImageTarget(key: string): ImageTarget | null {
  const global = /^user:([1-9]\d*):avatar$/.exec(key)
  if (global) return Number.isSafeInteger(Number(global[1])) ? { kind: "userAvatar", teamId: null, id: Number(global[1]) } : null
  const member = /^team:([1-9]\d*):membership:([1-9]\d*):avatar$/.exec(key)
  if (member) return [member[1], member[2]].every(id => Number.isSafeInteger(Number(id))) ? { kind: "memberAvatar", teamId: Number(member[1]), id: Number(member[2]) } : null
  const match = /^team:([1-9]\d*):(achievement|draft|proposal|logo):([^:]+):image$/.exec(key)
  if (!match || !Number.isSafeInteger(Number(match[1]))) return null
  const teamId = Number(match[1])
  if (match[2] === "draft") {
    return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(match[3])
      ? { teamId, kind: "draft", id: match[3].toLowerCase() } : null
  }
  const id = Number(match[3])
  if (match[2] === "logo") return id === teamId && match[3] === String(teamId) ? { teamId, kind: "logo", id } : null
  return /^[1-9]\d*$/.test(match[3]) && Number.isSafeInteger(id)
    ? { teamId, kind: match[2] as "achievement" | "proposal", id } : null
}

// 📚 Las claves conservan su origen tras transferir la referencia: no se copian objetos ni se renombran claves históricas.
export function imageObjectKey(target: ImageTarget, jobId: string, filename: string): string {
  if (target.kind === "userAvatar") return `media/users/${target.id}/avatar/jobs/${jobId}/${filename}`
  if (target.kind === "memberAvatar") return `media/teams/${target.teamId}/memberships/${target.id}/avatar/jobs/${jobId}/${filename}`
  const folder = target.kind === "achievement" ? "achievements" : target.kind === "draft" ? "drafts" : target.kind === "logo" ? "logos" : "proposals"
  return `media/teams/${target.teamId}/${folder}/${target.id}/jobs/${jobId}/${filename}`
}

// 📚 Orden común membership → destino → coordinación global. Admisión y commit usan los mismos locks que envío y descarte.
export async function lockImageTarget(tx: Prisma.TransactionClient, target: ImageTarget, userId: number): Promise<string | null> {
  if (target.kind === "userAvatar") {
    if (target.id !== userId) throw new AppError(403, "Solo puedes modificar tu avatar")
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    const row = await tx.user.findUnique({ where: { id: userId }, select: { avatarAssetId: true } })
    if (!row) throw new AppError(401, "Sesión no válida")
    return row.avatarAssetId
  }
  const members = await tx.$queryRaw<Array<{ role: string }>>`
    SELECT "role" FROM "TeamMembership" WHERE "userId" = ${userId} AND "teamId" = ${target.teamId} AND "archivedAt" IS NULL FOR UPDATE`
  if (!members[0]) throw new AppError(403, "No perteneces a este equipo")
  if (target.kind === "memberAvatar") {
    const member = await tx.teamMembership.findFirst({ where: { id: target.id, userId, teamId: target.teamId, archivedAt: null }, select: { avatarAssetId: true } })
    if (!member) throw new AppError(403, "Solo puedes modificar tu avatar del equipo")
    return member.avatarAssetId
  }
  if (target.kind === "logo") {
    if (target.id !== target.teamId) throw new AppError(400, "Destino de logo no válido")
    if (members[0].role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede modificar el logo")
    // 📚 Bloquear Team serializa retirada y publicación sin tocar el logo vigente durante el procesamiento.
    await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${target.teamId} FOR UPDATE`
    const row = await tx.team.findUnique({ where: { id: target.teamId }, select: { logoAssetId: true } })
    if (!row) throw new AppError(404, "Equipo no encontrado")
    return row.logoAssetId
  }
  if (target.kind === "achievement") {
    if (members[0].role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede modificar esta imagen")
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${target.id} AND "teamId" = ${target.teamId} FOR UPDATE`
    const row = await tx.logro.findFirst({ where: { id: target.id, teamId: target.teamId } })
    if (!row) throw new AppError(404, "Logro no encontrado")
    return row.imageAssetId
  }
  if (target.kind === "draft") {
    await tx.$queryRaw`SELECT "id" FROM "AchievementDraft" WHERE "id" = ${target.id}::uuid AND "teamId" = ${target.teamId} FOR UPDATE`
    const row = await tx.achievementDraft.findFirst({ where: { id: target.id, teamId: target.teamId, userId } })
    if (!row) throw new AppError(404, "Borrador no encontrado")
    if (row.status !== "DRAFT") throw new AppError(409, "El borrador ya no se puede editar")
    if (row.purpose === "DIRECT" && members[0].role !== "TEAM_ADMIN") throw new AppError(403, "La publicación directa requiere administrador")
    return row.imageAssetId
  }
  await tx.$queryRaw`SELECT "id" FROM "PropuestaLogro" WHERE "id" = ${target.id} AND "teamId" = ${target.teamId} FOR UPDATE`
  const row = await tx.propuestaLogro.findFirst({ where: { id: target.id, teamId: target.teamId, userId } })
  if (!row) throw new AppError(404, "Propuesta no encontrada")
  if (row.status !== "PENDING" || !row.imageRepairAllowed || row.imageAssetId) throw new AppError(409, "La propuesta no admite una imagen")
  return row.imageAssetId
}

// 📚 Toda referencia viva, incluido el logo, protege sus bytes frente a recuperación y limpieza.
export async function imageReferenceCount(db: Pick<Prisma.TransactionClient, "logro" | "communityVersion" | "communityContentBlock" | "communityProposal" | "achievementDraft" | "propuestaLogro" | "team" | "user" | "teamMembership">, id: string): Promise<number> {
  return await db.logro.count({ where: { imageAssetId: id } })
    + await db.logro.count({ where: { sharedImageAssetId: id } })
    + await db.communityVersion.count({ where: { imageAssetId: id } })
    + await db.communityContentBlock.count({ where: { assetId: id } })
    + await db.communityProposal.count({ where: { imageAssetId: id } })
    + await db.achievementDraft.count({ where: { imageAssetId: id } })
    + await db.propuestaLogro.count({ where: { imageAssetId: id } })
    + await db.team.count({ where: { logoAssetId: id } })
    + await db.user.count({ where: { avatarAssetId: id } })
    + await db.teamMembership.count({ where: { avatarAssetId: id } })
}
