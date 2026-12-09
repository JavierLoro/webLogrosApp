import { Prisma, PrismaClient, CommunityContentField } from "@prisma/client"
import { AppError } from "../errors/AppError"
import { communityContentHash, assertCommunityContentAllowed, assertCommunityDefinitionAllowed, blockedCopyFields } from "./communityContent"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { lockActiveAccess } from "./membershipLifecycle"
import { assertSourceImage, sourceSnapshot, validateClassification, type Classification } from "./communityPublications"
import { lockMediaJobCoordination } from "./mediaJobCoordination"
import type { MediaPublicationStore } from "./mediaPublication"
import { lockCommunityLineage } from "./communityMedia"
import { recordAdminNotifications } from "./playerNotificationEvents"

// 📚 Se revalida el permiso global dentro de la transacción para que un JWT antiguo no conserve el rol.
async function lockPlatform(tx: Prisma.TransactionClient, actorId: number) {
  await lockEligibleActor(tx, actorId)
  if (!(await tx.user.findUnique({ where: { id: actorId }, select: { isSuperAdmin: true } }))?.isSuperAdmin) throw new AppError(403, "Solo la administración de plataforma puede revisar")
}

export async function reportCommunity(db: PrismaClient, actorId: number, publicationId: number, reason: string, comment: string | null) {
  return db.$transaction(async tx => {
    await lockEligibleActor(tx, actorId)
    const first = await tx.communityVersion.findFirst({ where: { publicationId }, orderBy: { version: "desc" }, select: { id: true } })
    if (!first) throw new AppError(404, "Publicación no encontrada")
    await lockCommunityLineage(tx, first.id)
    const p = await tx.communityPublication.findFirst({ where: { id: publicationId, status: "PUBLISHED" }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } })
    if (!p?.versions[0]) throw new AppError(404, "Publicación no encontrada")
    await assertCommunityContentAllowed(tx, p.versions[0].id)
    return tx.communityReport.create({ data: { publicationId, userId: actorId, reason, comment }, select: { id: true } })
  })
}

// 📚 El listado de revisión expone exclusivamente fotografías comunitarias, nunca el catálogo privado del equipo.
export async function moderationQueue(db: PrismaClient, actorId: number) {
  return db.$transaction(async tx => {
    await lockPlatform(tx, actorId)
    const reports = await tx.communityReport.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { id: true, reason: true, comment: true, createdAt: true, publication: { select: { id: true, status: true, versions: { orderBy: { version: "desc" }, take: 1, select: { id: true, version: true, definition: true, isGeneral: true, sports: { select: { sportId: true } }, categories: { select: { categoryId: true } } } } } } } })
    const pending = await tx.communityPublication.findMany({ where: { status: "REHABILITATION_PENDING" }, select: { id: true, versions: { orderBy: { version: "desc" }, take: 1, select: { id: true, version: true, definition: true, isGeneral: true, sports: { select: { sportId: true } }, categories: { select: { categoryId: true } } } } } })
    return { reports, pending }
  })
}

// 📚 El aviso solo señala campos todavía heredados; no altera la copia ni sus resultados.
async function notifyCopies(tx: Prisma.TransactionClient, versionId: number, fields: CommunityContentField[], actorId: number) {
  const source = await tx.communityVersion.findUniqueOrThrow({ where: { id: versionId } })
  const descendants = await tx.$queryRaw<Array<{ id: number }>>(Prisma.sql`WITH RECURSIVE lineage AS (
    SELECT "publicationId" AS id FROM "CommunityVersion" WHERE id = ${versionId}
    UNION SELECT p.id FROM "CommunityPublication" p JOIN "CommunityVersion" v ON v.id = p."variationOfVersionId" JOIN lineage l ON l.id = v."publicationId"
  ) SELECT id FROM lineage`)
  const copies = await tx.communityAdoptionCopy.findMany({ where: { version: { publicationId: { in: descendants.map(x => x.id) } }, retiredAt: null, logro: { retiredAt: null } }, include: { logro: true } })
  const definition = source.definition as Record<string, unknown>
  for (const copy of copies) {
    const actual: Record<string, unknown> = { nombre: copy.logro.nombre, descripcion: copy.logro.descripcion, criterios: copy.logro.criterios }
    const affected = fields.filter(field => field === "IMAGEN" ? copy.logro.sharedImageAssetId === source.imageAssetId : communityContentHash(field, actual) === communityContentHash(field, definition))
    if (affected.length) {
      const notice = await tx.communityCopyNotice.create({ data: { copyId: copy.id, affectedFields: affected } })
      await recordAdminNotifications(tx, copy.logro.teamId, actorId, "ADMIN_COPY_NOTICE", notice.id, notice.createdAt)
    }
  }
}

export async function reviewReport(db: PrismaClient, actorId: number, reportId: number, action: "dismiss" | "withdraw", fields: CommunityContentField[], reason: string, versionId?: number) {
  await db.$transaction(async tx => {
    await lockPlatform(tx, actorId)
    const initial = await tx.communityReport.findUnique({ where: { id: reportId }, select: { publicationId: true, publication: { select: { versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } } } })
    if (!initial) throw new AppError(404, "Denuncia no encontrada")
    if (!initial.publication.versions[0]) throw new AppError(404, "Publicación no encontrada")
    await lockCommunityLineage(tx, initial.publication.versions[0].id)
    const report = await tx.communityReport.findUniqueOrThrow({ where: { id: reportId }, include: { publication: { include: { versions: { orderBy: { version: "desc" }, take: 1 } } } } })
    if (report.status !== "PENDING") throw new AppError(409, "La denuncia ya fue revisada")
    if (action === "dismiss") { await tx.communityReport.update({ where: { id: reportId }, data: { status: "DISMISSED", reviewedAt: new Date() } }); return }
    const version = report.publication.versions[0]
    if (report.publication.status !== "PUBLISHED" || !version || version.id !== versionId) throw new AppError(409, "La publicación cambió")
    if (fields.includes("DESCRIPCION") && (version.definition as Record<string, unknown>).descripcion === null) throw new AppError(400, "La publicación no tiene descripción")
    for (const field of fields) await tx.communityContentBlock.create({ data: { versionId: version.id, field, actorId, ...(field === "IMAGEN" ? { assetId: version.imageAssetId } : { contentHash: communityContentHash(field, version.definition) }) } })
    await notifyCopies(tx, version.id, fields, actorId)
    await tx.communityPublication.update({ where: { id: initial.publicationId }, data: { status: "MODERATED" } })
    await tx.communityReport.update({ where: { id: reportId }, data: { status: "WITHDRAWN", reviewedAt: new Date() } })
    await tx.communityReview.create({ data: { publicationId: initial.publicationId, actorId, action: "WITHDRAW", reason } })
  })
}

// 📚 La solicitud crea otra versión inmutable; la plataforma decide sobre esa versión, no sobre el logro privado mutable.
export async function requestRehabilitation(db: PrismaClient, actorId: number, teamId: number, logroId: number, expectedVersion: number, classification: Classification, confirmSecret: boolean, store: MediaPublicationStore) {
  return db.$transaction(async tx => {
    await lockEligibleActor(tx, actorId); await lockActiveAccess(tx, teamId, actorId, true)
    const { row, definition } = await sourceSnapshot(tx, teamId, logroId)
    if (row.isSecret && !confirmSecret) throw new AppError(400, "Confirma la publicación del secreto")
    const initial = await tx.communityPublication.findUnique({ where: { logroId }, include: { versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } })
    if (!initial?.versions[0]) throw new AppError(409, "La publicación no está moderada")
    await lockCommunityLineage(tx, initial.versions[0].id)
    const pub = await tx.communityPublication.findUnique({ where: { logroId }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } })
    if (!pub || pub.status !== "MODERATED" || pub.versions[0]?.version !== expectedVersion) throw new AppError(409, "La publicación cambió o no está moderada")
    await validateClassification(tx, classification); await lockMediaJobCoordination(tx)
    const imageAssetId = await assertSourceImage(tx, row, store)
    await assertCommunityDefinitionAllowed(tx, pub.id, definition, imageAssetId, row.originVersionId)
    const version = await tx.communityVersion.create({ data: { publicationId: pub.id, version: expectedVersion + 1, definition, imageAssetId, isGeneral: classification.isGeneral, sports: { create: classification.sportIds.map(sportId => ({ sportId })) }, categories: { create: classification.categoryIds.map(categoryId => ({ categoryId })) } } })
    await tx.communityPublication.update({ where: { id: pub.id }, data: { status: "REHABILITATION_PENDING" } })
    await tx.communityReview.create({ data: { publicationId: pub.id, actorId, action: "REHABILITATION_REQUEST", reason: `version:${version.id}` } })
    return { publicationId: pub.id, versionId: version.id, version: version.version }
  }, { timeout: 30000 })
}

export async function decideRehabilitation(db: PrismaClient, actorId: number, publicationId: number, versionId: number, approve: boolean, reason: string) {
  await db.$transaction(async tx => {
    await lockPlatform(tx, actorId)
    const initial = await tx.communityVersion.findFirst({ where: { publicationId }, orderBy: { version: "desc" }, select: { id: true } })
    if (!initial) throw new AppError(404, "Publicación no encontrada")
    await lockCommunityLineage(tx, initial.id)
    const pub = await tx.communityPublication.findUnique({ where: { id: publicationId }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } })
    if (!pub || pub.status !== "REHABILITATION_PENDING" || pub.versions[0]?.id !== versionId) throw new AppError(409, "La solicitud cambió")
    if (approve) await assertCommunityContentAllowed(tx, versionId)
    await tx.communityPublication.update({ where: { id: publicationId }, data: { status: approve ? "PUBLISHED" : "MODERATED" } })
    await tx.communityReview.create({ data: { publicationId, actorId, action: approve ? "REHABILITATE" : "REJECT_REHABILITATION", reason } })
  })
}

// 📚 El aviso pertenece al equipo de la copia y solo su administración puede consultarlo o reconocerlo.
export async function communityCopyNotices(db: PrismaClient, actorId: number, teamId: number, noticeId?: number) {
  return db.$transaction(async tx => {
    await lockEligibleActor(tx, actorId); await lockActiveAccess(tx, teamId, actorId, true)
    if (noticeId !== undefined) {
      const result = await tx.communityCopyNotice.updateMany({ where: { id: noticeId, copy: { adoption: { teamId } }, acknowledgedAt: null }, data: { acknowledgedAt: new Date() } })
      if (!result.count && !await tx.communityCopyNotice.findFirst({ where: { id: noticeId, copy: { adoption: { teamId } } }, select: { id: true } })) throw new AppError(404, "Aviso no encontrado")
      return null
    }
    const notices = await tx.communityCopyNotice.findMany({ where: { copy: { adoption: { teamId } }, acknowledgedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true, affectedFields: true, createdAt: true, copy: { select: { logroId: true } } } })
    const current = await Promise.all(notices.map(async notice => {
      const blocked = await blockedCopyFields(tx, teamId, notice.copy.logroId)
      const fields = Array.isArray(notice.affectedFields) ? notice.affectedFields.filter(field => typeof field === "string" && blocked.includes(field as CommunityContentField)) : []
      return { ...notice, affectedFields: fields }
    }))
    return current.filter(notice => notice.affectedFields.length > 0)
  })
}
