import type { Prisma, PrismaClient } from "@prisma/client"
import { communityDefinitionSchema } from "../schemas/community"

// 📚 La configuración viene de la versión fijada, no de una publicación que pudo cambiar después.
export async function communitySourceConfigurations(db: Prisma.TransactionClient | PrismaClient, versionIds: Array<number | null>) {
  const ids = [...new Set(versionIds.filter((id): id is number => id !== null))]
  const result = new Map<number, { puntos: number; scope: "PERMANENT" | "SEASONAL"; kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED"; targetValue: number | null; levels: Array<{ level: "BRONZE" | "SILVER" | "GOLD" | "PLATINUM"; targetValue: number; totalPoints: number }> | null }>()
  if (!ids.length) return result
  const versions = await db.communityVersion.findMany({ where: { id: { in: ids } }, select: { id: true, definition: true } })
  for (const version of versions) {
    const parsed = communityDefinitionSchema.safeParse(version.definition)
    if (!parsed.success) continue
    const { puntos, scope, kind, targetValue, levels } = parsed.data
    result.set(version.id, { puntos, scope, kind, targetValue, levels })
  }
  return result
}
