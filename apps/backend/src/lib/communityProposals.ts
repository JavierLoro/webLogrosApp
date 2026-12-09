import { PrismaClient } from "@prisma/client"
import { z } from "zod"
import { isDeepStrictEqual } from "node:util"
import { AppError } from "../errors/AppError"
import { communityProposalSchema, communityClassificationSchema } from "../schemas/community"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { lockActiveAccess } from "./membershipLifecycle"
import { lockMediaJobCoordination } from "./mediaJobCoordination"
import { imageReferenceCount } from "./mediaTargets"
import { mediaAssetVariantSchema, type MediaPublicationStore } from "./mediaPublication"
import { assertReadyVariationImage, lockCommunityLineage } from "./communityMedia"
import { assertSourceImage, publishLocked, sourceSnapshot, validateClassification } from "./communityPublications"
import { adoptLocked } from "./communityAdoption"
import { assertCommunityContentAllowed, assertCommunityDefinitionAllowed } from "./communityContent"
import { recordParticipation } from "./participation"
import { recordAdminNotifications, recordPlayerNotification } from "./playerNotificationEvents"

// 📚 La propuesta fija su contenido y la imagen antes de enviarse a revisión; el administrador no aprueba datos cambiados.
export async function createCommunityProposal(db: PrismaClient, actorId: number, teamId: number, input: z.infer<typeof communityProposalSchema>, store: MediaPublicationStore) {
  return db.$transaction(async tx => {
    await lockEligibleActor(tx, actorId)
    const member = await lockActiveAccess(tx, teamId, actorId)
    if (member.role !== "PLAYER") throw new AppError(403, "Solo un jugador puede proponer esta acción")
    if (input.kind === "ADOPT") {
      const version = await tx.communityVersion.findUnique({ where: { id: input.versionId }, select: { publicationId: true } })
      if (!version) throw new AppError(404, "Publicación no encontrada")
      await lockCommunityLineage(tx, input.versionId)
      await assertCommunityContentAllowed(tx, input.versionId)
      await lockMediaJobCoordination(tx)
      await assertReadyVariationImage(tx, input.versionId, store)
      const existing = await tx.communityProposal.findFirst({ where: { teamId, proposerId: actorId, kind: "ADOPT", versionId: input.versionId, status: "PENDING" } })
      if (existing) return { id: existing.id, status: existing.status }
      const row = await tx.communityProposal.create({ data: { teamId, proposerId: actorId, kind: "ADOPT", versionId: input.versionId } })
      await recordAdminNotifications(tx, teamId, actorId, "ADMIN_COMMUNITY_CREATED", row.id, row.createdAt)
      await recordParticipation(tx, teamId, actorId)
      return { id: row.id, status: row.status }
    }
    const { row, definition } = await sourceSnapshot(tx, teamId, input.logroId)
    if (row.isSecret && !await tx.userLogro.count({ where: { logroId: row.id } })) throw new AppError(404, "Logro no encontrado")
    const initial = await tx.communityPublication.findUnique({ where: { logroId: row.id }, include: { versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } })
    const lineageVersion = initial?.versions[0]?.id ?? row.originVersionId
    if (lineageVersion) await lockCommunityLineage(tx, lineageVersion)
    if (initial && !initial.versions[0]) await tx.$queryRaw`SELECT "id" FROM "CommunityPublication" WHERE "id" = ${initial.id} FOR UPDATE`
    const pub = await tx.communityPublication.findUnique({ where: { logroId: row.id }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } })
    if ((pub?.versions[0]?.version ?? null) !== input.expectedVersion || (pub && ["MODERATED", "REHABILITATION_PENDING"].includes(pub.status))) throw new AppError(409, "La publicación cambió")
    await validateClassification(tx, input.classification)
    await lockMediaJobCoordination(tx)
    const imageAssetId = await assertSourceImage(tx, row, store)
    await assertCommunityDefinitionAllowed(tx, pub?.id ?? null, definition, imageAssetId, row.originVersionId)
    const existing = await tx.communityProposal.findFirst({ where: { teamId, proposerId: actorId, kind: "PUBLISH", logroId: row.id, status: "PENDING" } })
    if (existing && existing.imageAssetId === imageAssetId && existing.expectedPublicationVersion === input.expectedVersion && isDeepStrictEqual(existing.definition, definition) && isDeepStrictEqual(existing.classification, input.classification)) return { id: existing.id, status: existing.status }
    const proposal = await tx.communityProposal.create({ data: { teamId, proposerId: actorId, kind: "PUBLISH", logroId: row.id, definition, classification: input.classification, imageAssetId, expectedPublicationVersion: input.expectedVersion } })
    await recordAdminNotifications(tx, teamId, actorId, "ADMIN_COMMUNITY_CREATED", proposal.id, proposal.createdAt)
    await recordParticipation(tx, teamId, actorId)
    return { id: proposal.id, status: proposal.status }
  }, { timeout: 30000 })
}

export async function reviewCommunityProposal(db: PrismaClient, actorId: number, teamId: number, id: number, approve: boolean, confirmSecret: boolean, store: MediaPublicationStore | null) {
  return db.$transaction(async tx => {
    await lockEligibleActor(tx, actorId)
    await lockActiveAccess(tx, teamId, actorId, true)
    await tx.$queryRaw`SELECT "id" FROM "CommunityProposal" WHERE "id" = ${id} AND "teamId" = ${teamId} FOR UPDATE`
    const proposal = await tx.communityProposal.findFirst({ where: { id, teamId } })
    if (!proposal) throw new AppError(404, "Propuesta no encontrada")
    if (proposal.status === "APPROVED" && approve) return { status: proposal.status, publicationId: proposal.resultPublicationId, logroId: proposal.resultLogroId }
    if (proposal.status === "REJECTED" && !approve) return { status: proposal.status, publicationId: null, logroId: null }
    if (proposal.status !== "PENDING") throw new AppError(409, "La propuesta ya se resolvió")
    let publicationId: number | null = null
    let logroId: number | null = null
    if (approve && !store) throw new AppError(503, "Imágenes no disponibles")
    if (approve && proposal.kind === "PUBLISH") {
      if (!proposal.logroId || !proposal.imageAssetId) throw new AppError(409, "Propuesta incompleta")
      const result = await publishLocked(tx, teamId, proposal.logroId, proposal.expectedPublicationVersion, communityClassificationSchema.parse(proposal.classification), confirmSecret, store!, { definition: proposal.definition, imageAssetId: proposal.imageAssetId })
      publicationId = result.publicationId
    } else if (approve) {
      if (!proposal.versionId) throw new AppError(409, "Propuesta incompleta")
      logroId = (await adoptLocked(tx, teamId, proposal.versionId, store!)).logroId
    } else await lockMediaJobCoordination(tx)
    await tx.communityProposal.update({ where: { id }, data: { status: approve ? "APPROVED" : "REJECTED", reviewerId: actorId, reviewedAt: new Date(), imageAssetId: null, resultPublicationId: publicationId, resultLogroId: logroId } })
    await recordPlayerNotification(tx, teamId, proposal.proposerId, approve ? "COMMUNITY_APPROVED" : "COMMUNITY_REJECTED", id, proposal.createdAt)
    if (!approve && proposal.imageAssetId && await imageReferenceCount(tx, proposal.imageAssetId) === 0) {
      const asset = await tx.mediaAsset.findUniqueOrThrow({ where: { id: proposal.imageAssetId } })
      const variants = z.array(mediaAssetVariantSchema).min(1).max(3).parse(asset.variants)
      await tx.mediaAsset.update({ where: { id: asset.id }, data: { state: "RETIRED" } })
      await tx.mediaAssetCleanup.create({ data: { assetId: asset.id, keys: variants.map(v => v.key) } })
    }
    return { status: approve ? "APPROVED" : "REJECTED", publicationId, logroId }
  }, { timeout: 30000 })
}
