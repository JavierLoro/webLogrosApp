import { Prisma, PrismaClient } from "@prisma/client"
import { AppError } from "../errors/AppError"
import { communityDefinitionSchema } from "../schemas/community"
import { assertReadyVariationImage, lockCommunityLineage } from "./communityMedia"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { lockActiveAccess } from "./membershipLifecycle"
import { lockMediaJobCoordination } from "./mediaJobCoordination"
import { DRAFT_LIMIT, draftSelect } from "./achievementDrafts"
import type { MediaPublicationStore } from "./mediaPublication"
import { assertCommunityContentAllowed } from "./communityContent"

// 📚 Una adopción toma la versión exacta: una actualización posterior nunca cambia la copia.
export async function adoptLocked(tx: Prisma.TransactionClient, teamId: number, versionId: number, store: MediaPublicationStore) {
  const version = await tx.communityVersion.findUnique({ where: { id: versionId }, include: { publication: { include: { logro: true, versions: { orderBy: { version: "desc" }, take: 1 } } } } })
  if (!version) throw new AppError(404, "Publicación no encontrada")
  await lockCommunityLineage(tx, versionId)
  const publication = await tx.communityPublication.findUniqueOrThrow({ where: { id: version.publicationId }, include: { logro: true, versions: { orderBy: { version: "desc" }, take: 1 } } })
  if (publication.status !== "PUBLISHED" || publication.versions[0]?.id !== versionId) throw new AppError(409, "La versión comunitaria cambió")
  await assertCommunityContentAllowed(tx, versionId)
  if (publication.logro.teamId === teamId && !publication.logro.retiredAt) return { logroId: publication.logro.id, existing: true }
  const adoption = await tx.communityAdoption.findUnique({ where: { publicationId_teamId: { publicationId: publication.id, teamId } }, include: { copies: { where: { retiredAt: null, logro: { retiredAt: null } }, take: 1 } } })
  if (adoption?.copies[0]) return { logroId: adoption.copies[0].logroId, existing: true }
  await lockMediaJobCoordination(tx)
  const image = await assertReadyVariationImage(tx, versionId, store)
  const definition = communityDefinitionSchema.parse(version.definition)
  const { levels, descripcion, ...fields } = definition
  const logro = await tx.logro.create({ data: { ...fields, descripcion, teamId, originVersionId: versionId, sharedImageAssetId: image.id, levels: levels ? { create: levels } : undefined } })
  const link = adoption ?? await tx.communityAdoption.create({ data: { publicationId: publication.id, teamId } })
  await tx.communityAdoptionCopy.create({ data: { adoptionId: link.id, versionId, logroId: logro.id } })
  return { logroId: logro.id, existing: false }
}

export async function adoptCommunity(db: PrismaClient, actorId: number, teamId: number, versionId: number, store: MediaPublicationStore) {
  return db.$transaction(async tx => { await lockEligibleActor(tx, actorId); await lockActiveAccess(tx, teamId, actorId, true); return adoptLocked(tx, teamId, versionId, store) }, { timeout: 30000 })
}

// 📚 El lock de usuario comparte la cuota global con el formulario de borradores existente.
export async function createCommunityVariation(db: PrismaClient, actorId: number, teamId: number, versionId: number, store: MediaPublicationStore) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${actorId} FOR UPDATE`
    await lockEligibleActor(tx, actorId)
    const member = await lockActiveAccess(tx, teamId, actorId)
    if (await tx.achievementDraft.count({ where: { userId: actorId, status: "DRAFT" } }) >= DRAFT_LIMIT) throw new AppError(409, "Ya tienes 3 borradores")
    const version = await tx.communityVersion.findUnique({ where: { id: versionId } })
    if (!version) throw new AppError(404, "Publicación no encontrada")
    await lockCommunityLineage(tx, versionId)
    await assertCommunityContentAllowed(tx, versionId)
    await lockMediaJobCoordination(tx)
    await assertReadyVariationImage(tx, versionId, store)
    const definition = communityDefinitionSchema.parse(version.definition)
    const purpose = member.role === "TEAM_ADMIN" ? "DIRECT" : "PROPOSAL"
    const { descripcion, ...otherFields } = definition
    const fields = purpose === "DIRECT" ? { ...otherFields, ...(descripcion === null ? {} : { descripcion }) } : { nombre: definition.nombre, ...(descripcion === null ? {} : { descripcion }), criterios: definition.criterios }
    return tx.achievementDraft.create({ data: { userId: actorId, teamId, purpose, fields, originVersionId: versionId }, select: draftSelect })
  }, { timeout: 30000 })
}
