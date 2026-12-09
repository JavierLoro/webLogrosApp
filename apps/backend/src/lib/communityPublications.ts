import { Prisma, PrismaClient } from "@prisma/client"
import { z } from "zod"
import { isDeepStrictEqual } from "node:util"
import { AppError } from "../errors/AppError"
import { communityClassificationSchema, communityDefinitionSchema } from "../schemas/community"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { lockActiveAccess } from "./membershipLifecycle"
import { lockMediaJobCoordination } from "./mediaJobCoordination"
import { mediaAssetVariantSchema, type MediaPublicationStore } from "./mediaPublication"
import { headPrivateMediaImage } from "./mediaImageRead"
import { assertCommunityDefinitionAllowed } from "./communityContent"
import { lockCommunityLineage } from "./communityMedia"

export type Classification = z.infer<typeof communityClassificationSchema>
const order = ["BRONZE", "SILVER", "GOLD", "PLATINUM"]

// 📚 La fotografía pública se construye por lista permitida: nunca arrastra progreso o datos personales.
export function achievementCommunityDefinition(row: Prisma.LogroGetPayload<{ include: { levels: true } }>) {
  const definition = communityDefinitionSchema.safeParse({ nombre: row.nombre, descripcion: row.descripcion, criterios: row.criterios, puntos: row.puntos, scope: row.scope, isSecret: row.isSecret, kind: row.kind, targetValue: row.targetValue, levels: row.kind === "LEVELLED" ? row.levels.map(({ level, targetValue, totalPoints }) => ({ level, targetValue, totalPoints })).sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)) : null })
  if (!definition.success) throw new AppError(409, "La definición del logro no está lista para compartir")
  return definition.data
}

export async function sourceSnapshot(tx: Prisma.TransactionClient, teamId: number, logroId: number) {
  await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${teamId} FOR UPDATE`
  const row = await tx.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, include: { levels: true } })
  if (!row) throw new AppError(404, "Logro no encontrado")
  const definition = achievementCommunityDefinition(row)
  return { row, definition }
}

// 📚 El servidor resuelve el asset desde el logro y verifica el almacenamiento sin aceptar claves del cliente.
export async function assertSourceImage(tx: Prisma.TransactionClient, row: Awaited<ReturnType<typeof sourceSnapshot>>["row"], store: MediaPublicationStore) {
  const id = row.imageAssetId ?? row.sharedImageAssetId
  if (!id) throw new AppError(409, "Se requiere una imagen lista")
  if (!row.imageAssetId) {
    const origin = row.originVersionId ? await tx.communityVersion.findUnique({ where: { id: row.originVersionId }, select: { imageAssetId: true } }) : null
    const copy = await tx.communityAdoptionCopy.findFirst({ where: { logroId: row.id, adoption: { teamId: row.teamId }, version: { imageAssetId: id } }, select: { adoption: { select: { publicationId: true } }, version: { select: { publicationId: true } } } })
    if (origin?.imageAssetId !== id && (!copy || copy.adoption.publicationId !== copy.version.publicationId)) throw new AppError(409, "Imagen compartida no autorizada")
  }
  const asset = await tx.mediaAsset.findUnique({ where: { id } })
  if (!asset || asset.state !== "READY" || await tx.communityContentBlock.count({ where: { field: "IMAGEN", assetId: id } })) throw new AppError(409, "Imagen no disponible")
  const variants = z.array(mediaAssetVariantSchema).min(1).max(3).safeParse(asset.variants)
  if (!variants.success) throw new AppError(503, "Imagen no disponible")
  try { for (const variant of variants.data) if (!await headPrivateMediaImage(store, id, variant, AbortSignal.timeout(5000))) throw new AppError(409, "Imagen no disponible") }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError(503, "Imagen no disponible") }
  return id
}

export async function validateClassification(tx: Prisma.TransactionClient, classification: Classification) {
  if (await tx.communitySport.count({ where: { id: { in: classification.sportIds } } }) !== classification.sportIds.length || await tx.communityCategory.count({ where: { id: { in: classification.categoryIds } } }) !== classification.categoryIds.length) throw new AppError(400, "Clasificación no válida")
}

// 📚 La versión esperada convierte una actualización concurrente en conflicto, sin sobrescribirla.
export async function publishLocked(tx: Prisma.TransactionClient, teamId: number, logroId: number, expectedVersion: number | null, classification: Classification, confirmSecret: boolean, store: MediaPublicationStore, expected?: { definition: unknown; imageAssetId: string }) {
  const { row, definition } = await sourceSnapshot(tx, teamId, logroId)
  if (row.isSecret && !confirmSecret) throw new AppError(400, "Confirma la publicación del secreto")
  const initial = await tx.communityPublication.findUnique({ where: { logroId }, include: { versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } })
  const lineageVersion = initial?.versions[0]?.id ?? row.originVersionId
  if (lineageVersion) await lockCommunityLineage(tx, lineageVersion)
  if (initial && !initial.versions[0]) await tx.$queryRaw`SELECT "id" FROM "CommunityPublication" WHERE "id" = ${initial.id} FOR UPDATE`
  const publication = await tx.communityPublication.findUnique({ where: { logroId }, include: { versions: { orderBy: { version: "desc" }, take: 1, include: { sports: true, categories: true } } } })
  if (publication && ["MODERATED", "REHABILITATION_PENDING"].includes(publication.status)) throw new AppError(409, "La publicación está moderada")
  const current = publication?.versions[0]?.version ?? null
  await validateClassification(tx, classification)
  await lockMediaJobCoordination(tx)
  const imageAssetId = await assertSourceImage(tx, row, store)
  await assertCommunityDefinitionAllowed(tx, publication?.id ?? null, definition, imageAssetId, row.originVersionId)
  if (expected && (!isDeepStrictEqual(expected.definition, definition) || expected.imageAssetId !== imageAssetId)) throw new AppError(409, "El logro propuesto cambió")
  if (current !== expectedVersion) {
    const latest = publication?.versions[0]
    const sameClassification = latest && latest.isGeneral === classification.isGeneral && isDeepStrictEqual(latest.sports.map(s => s.sportId).sort(), [...classification.sportIds].sort()) && isDeepStrictEqual(latest.categories.map(c => c.categoryId).sort(), [...classification.categoryIds].sort())
    if (publication?.status === "PUBLISHED" && latest && current === (expectedVersion ?? 0) + 1 && latest.imageAssetId === imageAssetId && isDeepStrictEqual(latest.definition, definition) && sameClassification) return { publicationId: publication.id, versionId: latest.id, version: latest.version }
    throw new AppError(409, "La publicación cambió")
  }
  const pub = publication ? await tx.communityPublication.update({ where: { id: publication.id }, data: { status: "PUBLISHED" } }) : await tx.communityPublication.create({ data: { logroId, variationOfVersionId: row.originVersionId } })
  const version = await tx.communityVersion.create({ data: { publicationId: pub.id, version: (current ?? 0) + 1, definition, imageAssetId, isGeneral: classification.isGeneral, sports: { create: classification.sportIds.map(sportId => ({ sportId })) }, categories: { create: classification.categoryIds.map(categoryId => ({ categoryId })) } } })
  return { publicationId: pub.id, versionId: version.id, version: version.version }
}

export async function publishCommunity(db: PrismaClient, actorId: number, teamId: number, logroId: number, expectedVersion: number | null, classification: Classification, confirmSecret: boolean, store: MediaPublicationStore) {
  return db.$transaction(async tx => { await lockEligibleActor(tx, actorId); await lockActiveAccess(tx, teamId, actorId, true); return publishLocked(tx, teamId, logroId, expectedVersion, classification, confirmSecret, store) }, { timeout: 30000 })
}
