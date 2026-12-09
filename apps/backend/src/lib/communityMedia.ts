import { Prisma } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { mediaAssetVariantSchema, type MediaPublicationStore } from "./mediaPublication"
import { headPrivateMediaImage } from "./mediaImageRead"

const assetSelect = { id: true, state: true, variants: true, createdAt: true } as const

// 📚 Bloquear todos los ancestros en orden estable serializa revisión y copia sin ciclos entre variantes.
export async function lockCommunityLineage(tx: Prisma.TransactionClient, originVersionId: number) {
  const rows = await tx.$queryRaw<Array<{ id: number }>>(Prisma.sql`
    WITH RECURSIVE lineage AS (
      SELECT p.id, p."variationOfVersionId" FROM "CommunityPublication" p JOIN "CommunityVersion" v ON v."publicationId" = p.id WHERE v.id = ${originVersionId}
      UNION
      SELECT p.id, p."variationOfVersionId" FROM lineage l JOIN "CommunityVersion" v ON v.id = l."variationOfVersionId" JOIN "CommunityPublication" p ON p.id = v."publicationId"
    ) SELECT id FROM lineage ORDER BY id`)
  if (!rows.length) throw new AppError(404, "Publicación no encontrada")
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "CommunityPublication" WHERE id IN (${Prisma.join(rows.map(row => row.id))}) ORDER BY id FOR UPDATE`)
}

// 📚 La procedencia conecta equipo, publicación y versión: un identificador de asset por sí solo no concede acceso.
export async function sharedAchievementImage(db: Pick<Prisma.TransactionClient, "logro" | "communityContentBlock">, logroId: number, teamId: number) {
  const logro = await db.logro.findFirst({
    where: { id: logroId, teamId },
    select: { sharedImageAssetId: true, sharedImageAsset: { select: assetSelect }, originVersion: { select: { imageAssetId: true } }, adoptionCopies: {
      where: { adoption: { teamId } },
      select: { adoption: { select: { publicationId: true } }, version: { select: { publicationId: true, imageAssetId: true } } },
    } },
  })
  if (!logro?.sharedImageAssetId || !logro.sharedImageAsset) return null
  if (logro.originVersion?.imageAssetId !== logro.sharedImageAssetId && !logro.adoptionCopies.some(copy => copy.adoption.publicationId === copy.version.publicationId && copy.version.imageAssetId === logro.sharedImageAssetId)) return null
  const blocked = await db.communityContentBlock.count({ where: { field: "IMAGEN", assetId: logro.sharedImageAssetId } })
  return blocked ? null : logro.sharedImageAsset
}

// 📚 La versión ya fijada conserva la imagen aunque se retire voluntariamente su publicación; moderación sí bloquea sus bytes.
export async function inheritedVersionImage(db: Pick<Prisma.TransactionClient, "communityVersion" | "communityContentBlock">, versionId: number | null) {
  if (!versionId) return null
  const version = await db.communityVersion.findUnique({ where: { id: versionId }, select: { imageAssetId: true, imageAsset: { select: assetSelect } } })
  if (!version || await db.communityContentBlock.count({ where: { field: "IMAGEN", assetId: version.imageAssetId } })) return null
  return version.imageAsset
}

// 📚 La asignación inicial requiere publicación visible y objetos reales; caller mantiene el lock multimedia hasta confirmar el pin.
export async function assertReadyVariationImage(tx: Prisma.TransactionClient, versionId: number, store: MediaPublicationStore, requirePublished = true) {
  const version = await tx.communityVersion.findFirst({ where: { id: versionId, ...(requirePublished ? { publication: { status: "PUBLISHED" as const } } : {}) }, select: { imageAssetId: true, imageAsset: { select: assetSelect } } })
  if (!version || version.imageAsset.state !== "READY" || await tx.communityContentBlock.count({ where: { field: "IMAGEN", assetId: version.imageAssetId } })) throw new AppError(409, "La imagen comunitaria no está disponible")
  const variants = z.array(mediaAssetVariantSchema).min(1).max(3).safeParse(version.imageAsset.variants)
  if (!variants.success) throw new AppError(503, "La imagen comunitaria no está disponible")
  try {
    for (const variant of variants.data) {
      if (!await headPrivateMediaImage(store, version.imageAssetId, variant, AbortSignal.timeout(30_000))) throw new AppError(409, "La imagen comunitaria no está disponible")
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(503, "La imagen comunitaria no está disponible")
  }
  return version.imageAsset
}

// 📚 El bloqueo sigue a los bytes también en versiones anteriores o variaciones, incluso después de rehabilitar la publicación.
export async function communityVersionImage(db: Pick<Prisma.TransactionClient, "communityVersion" | "communityContentBlock">, versionId: number) {
  const version = await db.communityVersion.findFirst({
    where: { id: versionId, publication: { status: "PUBLISHED" } },
    select: { imageAssetId: true, imageAsset: { select: assetSelect } },
  })
  if (!version || await db.communityContentBlock.count({ where: { field: "IMAGEN", assetId: version.imageAssetId } })) return null
  return version.imageAsset
}
