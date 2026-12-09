import { Prisma, PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { lockEligibleActor } from "./lockedAgeEligibility"
import { assertCommunityContentAllowed, communityVisibleSql } from "./communityContent"
import { lockCommunityLineage } from "./communityMedia"

const list = z.union([z.string().min(1).max(80), z.array(z.string().min(1).max(80)).min(1)]).transform(v => Array.isArray(v) ? v : [v])
const integer = (max: number) => z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).refine(n => Number.isSafeInteger(n) && n <= max)
export const discoveryQuery = z.object({
  q: z.string().trim().min(1).max(120).optional(), sport: list.optional(), category: list.optional(),
  kind: z.enum(["STANDARD", "PROGRESSIVE", "LEVELLED"]).optional(),
  order: z.enum(["relevant", "popular", "recent"]).default("relevant"),
  limit: integer(50).refine(n => n > 0).default(20), offset: integer(1000000).default(0),
  team: z.string().min(1).max(100).optional(),
}).strict().refine(q => !q.sport || (q.sport.length <= 4 && new Set(q.sport).size === q.sport.length && (!q.sport.includes("general") || q.sport.length === 1)))
  .refine(q => !q.category || (q.category.length <= 5 && new Set(q.category).size === q.category.length))

type Query = z.output<typeof discoveryQuery>
type Aggregate = { id: number; adoptionCount: bigint; positiveCount: bigint; positiveByMe: boolean }

// 📚 SQL cuenta en origen: ningún identificador de votante o equipo adoptante sale como dato público.
export async function discoverCommunity(db: PrismaClient, userId: number, query: Query, publicationId?: number) {
  // 📚 Una instantánea compartida evita que el total y las páginas describan estados distintos durante la consulta.
  return db.$transaction(async db => {
  const sports = query.sport?.filter(s => s !== "general") ?? []
  const categories = query.category ?? []
  if (sports.length && await db.communitySport.count({ where: { id: { in: sports } } }) !== sports.length) throw new AppError(400, "Deporte no válido")
  if (categories.length && await db.communityCategory.count({ where: { id: { in: categories } } }) !== categories.length) throw new AppError(400, "Categoría no válida")
  const team = query.team ? await db.team.findUnique({ where: { slug: query.team }, select: { id: true } }) : null
  if (query.team && (!team || !await db.teamMembership.findFirst({ where: { teamId: team.id, userId, archivedAt: null }, select: { id: true } }))) throw new AppError(403, "No perteneces a este equipo")
  const text = query.q ? `%${query.q.replace(/[\\%_]/g, "\\$&")}%` : null
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  // 📚 La búsqueda ampliada consulta solo metadatos públicos de la versión vigente y del equipo autor; no atraviesa copias, votantes ni texto moderado.
  const where = Prisma.sql`p.status = 'PUBLISHED' AND ${communityVisibleSql}
    ${publicationId === undefined ? Prisma.empty : Prisma.sql`AND p.id = ${publicationId}`}
    ${text ? Prisma.sql`AND (
      v.definition->>'nombre' ILIKE ${text}
      OR v.definition->>'descripcion' ILIKE ${text}
      OR (v.definition->'criterios')::text ILIKE ${text}
      OR EXISTS (SELECT 1 FROM "Logro" l JOIN "Team" author_team ON author_team.id = l."teamId" WHERE l.id = p."logroId" AND author_team.nombre ILIKE ${text})
      OR EXISTS (SELECT 1 FROM "CommunityVersionCategory" search_category JOIN "CommunityCategory" category ON category.id = search_category."categoryId" WHERE search_category."versionId" = v.id AND category.nombre ILIKE ${text})
    )` : Prisma.empty}
    ${query.sport?.includes("general") ? Prisma.sql`AND v."isGeneral"` : sports.length ? Prisma.sql`AND (v."isGeneral" OR EXISTS (SELECT 1 FROM "CommunityVersionSport" s WHERE s."versionId" = v.id AND s."sportId" IN (${Prisma.join(sports)})))` : Prisma.empty}
    ${query.kind ? Prisma.sql`AND v.definition->>'kind' = ${query.kind}` : Prisma.empty}`
  const source = Prisma.sql`FROM "CommunityPublication" p JOIN LATERAL (SELECT * FROM "CommunityVersion" WHERE "publicationId" = p.id ORDER BY version DESC LIMIT 1) v ON true`
  const base = Prisma.sql`${source} WHERE ${where} ${categories.length ? Prisma.sql`AND EXISTS (SELECT 1 FROM "CommunityVersionCategory" c WHERE c."versionId" = v.id AND c."categoryId" IN (${Prisma.join(categories)}))` : Prisma.empty}`
  const order = query.order === "recent" ? Prisma.sql`p."createdAt" DESC, p.id DESC` : Prisma.sql`"rankAdoptions" DESC, "rankVotes" DESC, p."createdAt" DESC, p.id DESC`
  const recent = query.order === "relevant"
  // 📚 Las facetas omiten solo su propio filtro; los destacados son globales y usan la misma visibilidad.
  // 📚 Una transacción usa una sola conexión: esperar cada consulta evita solapar operaciones en el cliente PostgreSQL.
  const rows = await db.$queryRaw<Aggregate[]>(Prisma.sql`SELECT p.id,
      (SELECT count(*) FROM "CommunityAdoption" a WHERE a."publicationId" = p.id) AS "adoptionCount",
      (SELECT count(*) FROM "CommunityVote" x WHERE x."publicationId" = p.id AND x.active) AS "positiveCount",
      EXISTS (SELECT 1 FROM "CommunityVote" x WHERE x."publicationId" = p.id AND x."userId" = ${userId} AND x.active) AS "positiveByMe",
      (SELECT count(*) FROM "CommunityAdoption" a WHERE a."publicationId" = p.id ${recent ? Prisma.sql`AND a."firstAdoptedAt" >= ${cutoff}` : Prisma.empty}) AS "rankAdoptions",
      (SELECT count(*) FROM "CommunityVote" x WHERE x."publicationId" = p.id AND x.active ${recent ? Prisma.sql`AND x."firstVotedAt" >= ${cutoff}` : Prisma.empty}) AS "rankVotes"
      ${base} ORDER BY ${order} LIMIT ${query.limit} OFFSET ${query.offset}`)
  const totals = await db.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT count(*) AS total ${base}`)
  const categoryCounts = publicationId !== undefined ? [] : await db.$queryRaw<Array<{ id: string; count: bigint }>>(Prisma.sql`
      SELECT c."categoryId" AS id, count(*) AS count ${source}
      JOIN "CommunityVersionCategory" c ON c."versionId" = v.id
      WHERE ${where} GROUP BY c."categoryId" ORDER BY c."categoryId"`)
  const featuredTeams = publicationId !== undefined ? [] : await db.$queryRaw<Array<{ nombre: string; slug: string; positiveCount: bigint; adoptionCount: bigint; publicationCount: bigint }>>(Prisma.sql`
      SELECT t.nombre, t.slug, sum((SELECT count(*) FROM "CommunityVote" x WHERE x."publicationId" = p.id AND x.active)) AS "positiveCount",
        sum((SELECT count(*) FROM "CommunityAdoption" a WHERE a."publicationId" = p.id AND a."teamId" <> t.id)) AS "adoptionCount",
        count(*) AS "publicationCount"
      ${source} JOIN "Logro" l ON l.id = p."logroId" JOIN "Team" t ON t.id = l."teamId"
      WHERE p.status = 'PUBLISHED' AND ${communityVisibleSql}
      GROUP BY t.id, t.nombre, t.slug
      ORDER BY "positiveCount" DESC, "adoptionCount" DESC, "publicationCount" DESC, t.slug ASC LIMIT 5`)
  const publications = await db.communityPublication.findMany({ where: { id: { in: rows.map(r => r.id) }, status: "PUBLISHED" }, include: {
    variationOfVersion: { select: { publicationId: true } },
    logro: { select: { id: true, retiredAt: true, teamId: true, team: { select: { nombre: true, slug: true } }, author: { select: { globalAlias: true } } } },
    versions: { orderBy: { version: "desc" }, take: 1, include: { sports: true, categories: true, contentBlocks: true } },
  } })
  const origins = [...new Set(publications.flatMap(p => p.variationOfVersion ? [p.variationOfVersion.publicationId] : []))]
  const originAuthors = origins.length ? await db.communityPublication.findMany({ where: { id: { in: origins } }, select: { id: true, signatureOptIn: true, logro: { select: { team: { select: { nombre: true, slug: true } }, author: { select: { globalAlias: true } } } } } }) : []
  // 📚 Solo se atribuye al origen si su definición pública actual sigue visible tras moderación.
  const visibleOrigins = origins.length ? await db.$queryRaw<Array<{ id: number; nombre: string; teamNombre: string; teamSlug: string }>>(Prisma.sql`
    SELECT p.id, v.definition->>'nombre' AS nombre, t.nombre AS "teamNombre", t.slug AS "teamSlug"
    FROM "CommunityPublication" p JOIN LATERAL (SELECT * FROM "CommunityVersion" WHERE "publicationId" = p.id ORDER BY version DESC LIMIT 1) v ON true
    JOIN "Logro" l ON l.id = p."logroId" JOIN "Team" t ON t.id = l."teamId"
    WHERE p.id IN (${Prisma.join(origins)}) AND p.status = 'PUBLISHED' AND ${communityVisibleSql}`) : []
  const copies = team ? await db.communityAdoptionCopy.findMany({ where: { adoption: { teamId: team.id, publicationId: { in: rows.map(r => r.id) } }, retiredAt: null, logro: { retiredAt: null } }, select: { logroId: true, adoption: { select: { publicationId: true } } } }) : []
  const items = rows.flatMap(row => {
    const p = publications.find(p => p.id === row.id); const v = p?.versions[0]
    if (!p || !v || v.contentBlocks.length) return []
    const copy = copies.find(c => c.adoption.publicationId === p.id)
    const origin = visibleOrigins.find(item => item.id === p.variationOfVersion?.publicationId)
    const author = originAuthors.find(item => item.id === p.variationOfVersion?.publicationId)
    const signature = author?.signatureOptIn ? author.logro.author?.globalAlias ?? null : null
    const variationOf = author ? origin ? { available: true, id: origin.id, nombre: origin.nombre, team: author.logro.team, signature } : { available: false, nombre: "Publicación retirada", team: author.logro.team, signature } : null
    return [{ id: p.id, versionId: v.id, version: v.version, definition: v.definition, classification: { isGeneral: v.isGeneral, sportIds: v.sports.map(s => s.sportId), categoryIds: v.categories.map(c => c.categoryId) }, team: p.logro.team, signature: p.signatureOptIn ? p.logro.author?.globalAlias ?? null : null, variationOf, imageUrl: `/comunidad/versiones/${v.id}/imagen`, positiveCount: Number(row.positiveCount), adoptionCount: Number(row.adoptionCount), positiveByMe: row.positiveByMe, ...(team ? { ownCopy: p.logro.teamId === team.id && !p.logro.retiredAt ? { logroId: p.logro.id } : copy ? { logroId: copy.logroId } : null } : {}) }]
  })
  return { items, total: Number(totals[0].total), limit: query.limit, offset: query.offset,
    categoryCounts: categoryCounts.map(c => ({ id: c.id, count: Number(c.count) })),
    featuredTeams: featuredTeams.map(t => ({ team: { nombre: t.nombre, slug: t.slug }, positiveCount: Number(t.positiveCount), adoptionCount: Number(t.adoptionCount), publicationCount: Number(t.publicationCount) })) }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

// 📚 Detalle y listado comparten la misma lista permitida y las mismas comprobaciones de privacidad.
export async function readCommunityDetail(db: PrismaClient, userId: number, publicationId: number, team?: string) {
  const result = await discoverCommunity(db, userId, discoveryQuery.parse({ team }), publicationId)
  if (!result.items[0]) throw new AppError(404, "Publicación no encontrada")
  return result.items[0]
}

// 📚 La clave compuesta y la primera fecha persistente hacen que repetir o reactivar no infle la tendencia.
export async function setCommunityVote(db: PrismaClient, userId: number, publicationId: number, active: boolean) {
  await db.$transaction(async tx => {
    await lockEligibleActor(tx, userId)
    const initial = await tx.communityVersion.findFirst({ where: { publicationId }, orderBy: { version: "desc" }, select: { id: true } })
    if (!initial) throw new AppError(404, "Publicación no encontrada")
    await lockCommunityLineage(tx, initial.id)
    const p = await tx.communityPublication.findFirst({ where: { id: publicationId, status: "PUBLISHED" }, include: { versions: { orderBy: { version: "desc" }, take: 1, include: { contentBlocks: true } } } })
    const v = p?.versions[0]
    if (!v) throw new AppError(404, "Publicación no encontrada")
    try { await assertCommunityContentAllowed(tx, v.id) } catch (error) { if (error instanceof AppError) throw new AppError(404, "Publicación no encontrada"); throw error }
    if (active) await tx.communityVote.upsert({ where: { publicationId_userId: { publicationId, userId } }, create: { publicationId, userId }, update: { active: true } })
    else await tx.communityVote.updateMany({ where: { publicationId, userId, active: true }, data: { active: false } })
  })
}
