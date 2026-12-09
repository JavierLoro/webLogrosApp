import { Prisma, PrismaClient } from "@prisma/client"
import { createHash } from "node:crypto"
import { AppError } from "../errors/AppError"

type Field = "NOMBRE" | "DESCRIPCION" | "CRITERIOS" | "IMAGEN"
const keys = { NOMBRE: "nombre", DESCRIPCION: "descripcion", CRITERIOS: "criterios" } as const

// 📚 La huella identifica el contenido exacto; los criterios se serializan igual al registrar y comparar.
export function communityContentHash(field: Exclude<Field, "IMAGEN">, definition: unknown) {
  const value = (definition as Record<string, unknown>)[keys[field]]
  return createHash("sha256").update(field === "CRITERIOS" ? JSON.stringify(value) : String(value ?? ""), "utf8").digest("hex")
}

// 📚 La ascendencia limita la comparación a contenido heredado, sin censurar títulos iguales independientes.
export async function blockedCommunityFields(tx: Prisma.TransactionClient, publicationId: number | null, definition: unknown, imageAssetId: string | null, originVersionId?: number | null) {
  const blocks = await tx.$queryRaw<Array<{ field: Field; contentHash: string | null; assetId: string | null; definition: unknown }>>(Prisma.sql`
    WITH RECURSIVE lineage AS (
      SELECT p.id, p."variationOfVersionId" FROM "CommunityPublication" p WHERE p.id = ${publicationId}
        OR p.id = (SELECT "publicationId" FROM "CommunityVersion" WHERE id = ${originVersionId ?? null})
      UNION
      SELECT parent.id, parent."variationOfVersionId" FROM lineage l JOIN "CommunityVersion" ov ON ov.id = l."variationOfVersionId" JOIN "CommunityPublication" parent ON parent.id = ov."publicationId"
    )
    SELECT b.field, b."contentHash", b."assetId", v.definition FROM "CommunityContentBlock" b JOIN "CommunityVersion" v ON v.id = b."versionId"
    WHERE v."publicationId" IN (SELECT id FROM lineage) OR (b.field = 'IMAGEN' AND b."assetId" = ${imageAssetId}::uuid)`)
  return [...new Set(blocks.filter(block => block.field === "IMAGEN" ? !!imageAssetId && block.assetId === imageAssetId : communityContentHash(block.field, definition) === (block.contentHash ?? communityContentHash(block.field, block.definition))).map(block => block.field))]
}

export async function assertCommunityDefinitionAllowed(tx: Prisma.TransactionClient, publicationId: number | null, definition: unknown, imageAssetId: string, originVersionId?: number | null) {
  if ((await blockedCommunityFields(tx, publicationId, definition, imageAssetId, originVersionId)).length) throw new AppError(409, "El contenido conserva un elemento bloqueado")
}

// 📚 La lectura local solo oculta campos que todavía coinciden con la versión heredada.
export async function blockedCopyFields(tx: Prisma.TransactionClient, teamId: number, logroId: number) {
  const logro = await tx.logro.findFirst({ where: { id: logroId, teamId }, select: { nombre: true, descripcion: true, criterios: true, sharedImageAssetId: true, originVersionId: true, adoptionCopies: { where: { adoption: { teamId } }, orderBy: { createdAt: "desc" }, take: 1, select: { versionId: true } } } })
  if (!logro) throw new AppError(404, "Logro no encontrado")
  const origin = logro.originVersionId ?? logro.adoptionCopies[0]?.versionId
  if (!origin) return []
  return blockedCommunityFields(tx, null, logro, logro.sharedImageAssetId, origin)
}

// 📚 Una sola consulta por lote sigue cada procedencia y compara después únicamente los campos de esa copia.
export async function blockedInheritedText(db: Prisma.TransactionClient | PrismaClient, rows: Array<{ id: number; originVersionId: number | null; nombre: string; descripcion: string | null; criterios: string[] }>) {
  const origins = rows.filter(row => row.originVersionId !== null)
  const result = new Map<number, Array<Exclude<Field, "IMAGEN">>>()
  if (!origins.length) return result
  const blocks = await db.$queryRaw<Array<{ copyId: number; field: Exclude<Field, "IMAGEN">; contentHash: string | null; definition: unknown }>>(Prisma.sql`
    WITH RECURSIVE lineage AS (
      SELECT input."copyId", p.id, p."variationOfVersionId" FROM (VALUES ${Prisma.join(origins.map(row => Prisma.sql`(${row.id}::integer, ${row.originVersionId}::integer)`))}) AS input("copyId", "originId")
      JOIN "CommunityVersion" origin ON origin.id = input."originId" JOIN "CommunityPublication" p ON p.id = origin."publicationId"
      UNION
      SELECT l."copyId", parent.id, parent."variationOfVersionId" FROM lineage l JOIN "CommunityVersion" origin ON origin.id = l."variationOfVersionId" JOIN "CommunityPublication" parent ON parent.id = origin."publicationId"
    ) SELECT l."copyId", b.field, b."contentHash", v.definition FROM lineage l JOIN "CommunityVersion" v ON v."publicationId" = l.id JOIN "CommunityContentBlock" b ON b."versionId" = v.id WHERE b.field <> 'IMAGEN'`)
  const byId = new Map(rows.map(row => [row.id, row]))
  for (const block of blocks) {
    const row = byId.get(block.copyId)
    if (row && communityContentHash(block.field, row) === (block.contentHash ?? communityContentHash(block.field, block.definition))) {
      const fields = result.get(row.id) ?? []
      if (!fields.includes(block.field)) fields.push(block.field)
      result.set(row.id, fields)
    }
  }
  return result
}

// 📚 Una versión fijada reutiliza la misma política antes de copiar o mostrar su contenido.
export async function assertCommunityContentAllowed(tx: Prisma.TransactionClient, versionId: number) {
  const version = await tx.communityVersion.findUnique({ where: { id: versionId }, select: { publicationId: true, definition: true, imageAssetId: true } })
  if (!version) throw new AppError(404, "Publicación no encontrada")
  await assertCommunityDefinitionAllowed(tx, version.publicationId, version.definition, version.imageAssetId)
}

// 📚 El filtro se aplica antes de contar y paginar; comparar JSON conserva exactamente los criterios de la versión heredada.
export const communityVisibleSql = Prisma.sql`NOT EXISTS (
  WITH RECURSIVE lineage AS (
    SELECT p.id, p."variationOfVersionId"
    UNION
    SELECT parent.id, parent."variationOfVersionId" FROM lineage l JOIN "CommunityVersion" ov ON ov.id = l."variationOfVersionId" JOIN "CommunityPublication" parent ON parent.id = ov."publicationId"
  )
  SELECT 1 FROM "CommunityContentBlock" b JOIN "CommunityVersion" blocked ON blocked.id = b."versionId"
  WHERE (b.field = 'IMAGEN' AND b."assetId" = v."imageAssetId") OR (blocked."publicationId" IN (SELECT id FROM lineage) AND (
    (b.field = 'NOMBRE' AND v.definition->'nombre' = blocked.definition->'nombre') OR
    (b.field = 'DESCRIPCION' AND v.definition->'descripcion' = blocked.definition->'descripcion') OR
    (b.field = 'CRITERIOS' AND v.definition->'criterios' = blocked.definition->'criterios')
  )))`
