import type { Prisma, PrismaClient } from "@prisma/client"
import { blockedInheritedText } from "./communityContent"
import { communitySourceConfigurations } from "./communitySourceConfiguration"

// 📚 El borrador conserva el texto para corregirlo, pero su DTO oculta fragmentos bloqueados heredados.
export async function presentDrafts<T extends { id: string; originVersionId: number | null; fields: Prisma.JsonValue }>(db: Prisma.TransactionClient | PrismaClient, rows: T[]) {
  const inputs = rows.map((row, index) => {
    const fields = row.fields && typeof row.fields === "object" && !Array.isArray(row.fields) ? row.fields as Record<string, unknown> : {}
    return { id: index + 1, originVersionId: row.originVersionId, nombre: typeof fields.nombre === "string" ? fields.nombre : "", descripcion: typeof fields.descripcion === "string" ? fields.descripcion : null, criterios: Array.isArray(fields.criterios) && fields.criterios.every(item => typeof item === "string") ? fields.criterios as string[] : [] }
  })
  const [blocked, configurations] = await Promise.all([blockedInheritedText(db, inputs), communitySourceConfigurations(db, rows.map(row => row.originVersionId))])
  return rows.map((row, index) => {
    const { originVersionId: _origin, ...visible } = row
    const fields: Record<string, Prisma.JsonValue | undefined> = row.fields && typeof row.fields === "object" && !Array.isArray(row.fields) ? { ...row.fields } : {}
    const moderatedFields = blocked.get(index + 1) ?? []
    if (moderatedFields.includes("NOMBRE")) fields.nombre = ""
    if (moderatedFields.includes("DESCRIPCION")) fields.descripcion = ""
    if (moderatedFields.includes("CRITERIOS")) fields.criterios = []
    return { ...visible, fields, moderatedFields, hasCommunitySource: row.originVersionId !== null, sourceConfiguration: row.originVersionId === null ? null : configurations.get(row.originVersionId) ?? null }
  })
}
