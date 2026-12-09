import express from "express"
import { PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { requireMediaOrigin } from "../middleware/mediaOrigin"
import { communityAdoptSchema, communityProposalSchema, communityPublishSchema, communityReviewSchema, communitySignatureSchema } from "../schemas/community"
import { publishCommunity } from "../lib/communityPublications"
import { adoptCommunity, createCommunityVariation } from "../lib/communityAdoption"
import { createCommunityProposal, reviewCommunityProposal } from "../lib/communityProposals"
import { lockEligibleActor } from "../lib/lockedAgeEligibility"
import { lockActiveAccess } from "../lib/membershipLifecycle"
import type { MediaRuntimePort } from "../lib/mediaRuntime"
import prisma from "../lib/prisma"
import { readCommunityDetail } from "../lib/communityDiscovery"
import { sharedAchievementImage } from "../lib/communityMedia"
import { draftSelect } from "../lib/achievementDrafts"
import { presentDrafts } from "../lib/draftVisibility"
import { assertCommunityContentAllowed, assertCommunityDefinitionAllowed } from "../lib/communityContent"
import { communityDefinitionSchema } from "../schemas/community"
import { isDeepStrictEqual } from "node:util"
import { achievementCommunityDefinition } from "../lib/communityPublications"
import { sendMediaImage } from "./media"

const idSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(value => Number.isSafeInteger(value) && value <= 2147483647)
function id(value: string | string[]) { const parsed = idSchema.safeParse(value); if (!parsed.success) throw new AppError(400, "Identificador no válido"); return parsed.data }
function body<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new AppError(400, "Datos no válidos"); return parsed.data }

// 📚 El detalle público solo proyecta la definición y la firma elegida; nunca expone miembros ni claves privadas.
export function createCommunityDetailRouter(options: { db?: PrismaClient }) {
  const db = options.db ?? prisma
  const router = express.Router()
  router.get("/comunidad/:id", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }, authMiddleware, async (req, res) => {
    const query = z.object({ team: z.string().min(1).max(100).optional() }).strict().safeParse(req.query)
    if (!query.success) throw new AppError(400, "Consulta no válida")
    res.json(await readCommunityDetail(db, req.userId!, id(req.params.id), query.data.team))
  })
  return router
}

// 📚 Cada acción resuelve el equipo y comprueba el rol contextual sin confiar en identificadores enviados en el cuerpo.
export function createCommunityRouter(options: { db?: PrismaClient; getRuntime: () => MediaRuntimePort | null }) {
  const db = options.db ?? prisma
  const router = express.Router({ mergeParams: true })
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }, authMiddleware)
  router.use(async (req, _res, next) => { const team = await db.team.findUnique({ where: { slug: String(req.params.slug) } }); if (!team) throw new AppError(404, "Equipo no encontrado"); req.team = team; next() })
  router.use((req, res, next) => req.method === "GET" ? next() : requireMediaOrigin(req, res, next))
  const store = () => { const runtime = options.getRuntime(); if (!runtime) throw new AppError(503, "Imágenes no disponibles"); return runtime.store }

  // 📚 La consulta mantiene la censura de secretos y no expone el identificador del archivo ni la identidad interna del autor.
  router.get("/logros/:id/publicacion", async (req, res) => {
    const logroId = id(req.params.id), teamId = req.team!.id
    const member = await db.teamMembership.findFirst({ where: { userId: req.userId!, teamId, archivedAt: null }, select: { role: true } })
    if (!member) throw new AppError(403, "No perteneces a este equipo")
    const logro = await db.logro.findFirst({ where: { id: logroId, teamId, retiredAt: null }, select: { isSecret: true, authorUserId: true, imageAsset: { select: { state: true } }, publication: { include: { versions: { orderBy: { version: "desc" }, take: 1, include: { sports: true, categories: true } } } } } })
    if (!logro || (member.role !== "TEAM_ADMIN" && logro.isSecret && !await db.userLogro.count({ where: { logroId, logro: { teamId } } }))) throw new AppError(404, "Logro no encontrado")
    const shared = logro.imageAsset ? null : await sharedAchievementImage(db, logroId, teamId)
    const version = logro.publication?.versions[0]
    res.json({ publication: logro.publication && version ? { id: logro.publication.id, status: logro.publication.status, versionId: version.id, version: version.version, classification: { isGeneral: version.isGeneral, sportIds: version.sports.map(row => row.sportId), categoryIds: version.categories.map(row => row.categoryId) }, signatureOptIn: logro.publication.signatureOptIn } : null, canSign: logro.authorUserId === req.userId, imageAvailable: (logro.imageAsset ?? shared)?.state === "READY" })
  })
  router.post("/logros/:id/publicacion", async (req, res) => { const input = body(communityPublishSchema, req.body); res.json(await publishCommunity(db, req.userId!, req.team!.id, id(req.params.id), input.expectedVersion, input.classification, input.confirmSecret, store())) })
  router.post("/versiones/:id/incorporar", async (req, res) => { const versionId = id(req.params.id); if (body(communityAdoptSchema, req.body).expectedVersionId !== versionId) throw new AppError(409, "La versión cambió"); res.json(await adoptCommunity(db, req.userId!, req.team!.id, versionId, store())) })
  router.post("/versiones/:id/variacion", async (req, res) => {
    body(z.object({}).strict(), req.body ?? {})
    const created = await createCommunityVariation(db, req.userId!, req.team!.id, id(req.params.id), store())
    const row = await db.achievementDraft.findFirstOrThrow({ where: { id: created.id, userId: req.userId!, teamId: req.team!.id }, select: { ...draftSelect, originVersionId: true } })
    const [visible] = await presentDrafts(db, [row])
    res.status(201).json(visible)
  })
  router.post("/propuestas", async (req, res) => { res.status(201).json(await createCommunityProposal(db, req.userId!, req.team!.id, body(communityProposalSchema, req.body), store())) })
  router.get("/propuestas", async (req, res) => {
    const rows = await db.$transaction(async tx => {
      const member = await tx.teamMembership.findFirst({ where: { userId: req.userId!, teamId: req.team!.id, archivedAt: null } })
      if (!member) throw new AppError(403, "No perteneces a este equipo")
      const proposals = await tx.communityProposal.findMany({ where: { teamId: req.team!.id, ...(member.role === "TEAM_ADMIN" ? {} : { proposerId: req.userId! }) }, include: {
        logro: { include: { levels: true, publication: { select: { id: true, status: true, versions: { orderBy: { version: "desc" }, take: 1, select: { version: true } } } } } },
        imageAsset: { select: { state: true } },
        version: { include: { imageAsset: { select: { state: true } }, sports: true, categories: true, publication: { include: { logro: { select: { team: { select: { nombre: true, slug: true } }, author: { select: { globalAlias: true } } } }, versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } } } },
      }, orderBy: { createdAt: "desc" } })
      return Promise.all(proposals.map(async proposal => {
        let available = false
        if (proposal.kind === "ADOPT" && proposal.version) {
          const version = proposal.version
          if (version.imageAsset.state === "READY" && version.publication.status === "PUBLISHED" && version.publication.versions[0]?.id === version.id) {
            try { await assertCommunityContentAllowed(tx, version.id); available = true } catch (error) { if (!(error instanceof AppError) || error.statusCode !== 409) throw error }
          }
        } else if (proposal.kind === "PUBLISH" && proposal.logro && !proposal.logro.retiredAt && proposal.imageAssetId && proposal.imageAsset?.state === "READY" && !["MODERATED", "REHABILITATION_PENDING"].includes(proposal.logro.publication?.status ?? "") && (proposal.logro.publication?.versions[0]?.version ?? null) === proposal.expectedPublicationVersion) {
          try {
            await assertCommunityDefinitionAllowed(tx, proposal.logro.publication?.id ?? null, proposal.definition, proposal.imageAssetId, proposal.logro.originVersionId)
            available = (proposal.logro.imageAssetId ?? proposal.logro.sharedImageAssetId) === proposal.imageAssetId && isDeepStrictEqual(achievementCommunityDefinition(proposal.logro), proposal.definition)
          } catch (error) { if (!(error instanceof AppError) || error.statusCode !== 409) throw error }
        }
        const version = proposal.version
        return { id: proposal.id, kind: proposal.kind, status: proposal.status, logroId: proposal.logroId, versionId: proposal.versionId,
          available, definition: available ? (proposal.kind === "ADOPT" ? communityDefinitionSchema.parse(version!.definition) : proposal.definition) : null,
          classification: available ? (proposal.kind === "ADOPT" ? { isGeneral: version!.isGeneral, sportIds: version!.sports.map(row => row.sportId), categoryIds: version!.categories.map(row => row.categoryId) } : proposal.classification) : null,
          source: available && version ? { publicationId: version.publicationId, versionId: version.id, version: version.version, team: version.publication.logro.team, signature: version.publication.signatureOptIn ? version.publication.logro.author?.globalAlias ?? null : null, imageUrl: `/comunidad/versiones/${version.id}/imagen` } : null,
          imageUrl: available && proposal.kind === "PUBLISH" ? `/equipos/${req.team!.slug}/comunidad/propuestas/${proposal.id}/imagen` : null,
          expectedPublicationVersion: proposal.expectedPublicationVersion, resultPublicationId: proposal.resultPublicationId, resultLogroId: proposal.resultLogroId, createdAt: proposal.createdAt, reviewedAt: proposal.reviewedAt }
      }))
    }, { isolationLevel: "RepeatableRead" })
    res.json(rows)
  })
  router.get("/propuestas/:id/imagen", async (req, res) => {
    const proposalId = id(req.params.id), teamId = req.team!.id
    const member = await db.teamMembership.findFirst({ where: { userId: req.userId!, teamId, archivedAt: null }, select: { role: true } })
    if (!member) throw new AppError(403, "No perteneces a este equipo")
    const asset = await db.$transaction(async tx => {
      const proposal = await tx.communityProposal.findFirst({ where: { id: proposalId, teamId, kind: "PUBLISH", status: "PENDING", ...(member.role === "TEAM_ADMIN" ? {} : { proposerId: req.userId! }) }, include: { imageAsset: { select: { id: true, state: true, variants: true } }, logro: { include: { levels: true, publication: { select: { id: true, status: true, versions: { orderBy: { version: "desc" }, take: 1, select: { version: true } } } } } } } })
      if (!proposal?.logro || proposal.logro.retiredAt || !proposal.imageAsset || !proposal.imageAssetId || ["MODERATED", "REHABILITATION_PENDING"].includes(proposal.logro.publication?.status ?? "") || (proposal.logro.publication?.versions[0]?.version ?? null) !== proposal.expectedPublicationVersion) return null
      try {
        await assertCommunityDefinitionAllowed(tx, proposal.logro.publication?.id ?? null, proposal.definition, proposal.imageAssetId, proposal.logro.originVersionId)
        if ((proposal.logro.imageAssetId ?? proposal.logro.sharedImageAssetId) !== proposal.imageAssetId || !isDeepStrictEqual(achievementCommunityDefinition(proposal.logro), proposal.definition)) return null
        return proposal.imageAsset
      } catch (error) { if (error instanceof AppError && error.statusCode === 409) return null; throw error }
    }, { isolationLevel: "RepeatableRead" })
    const size = z.enum(["320", "640", "1280"]).transform(Number).safeParse(req.query.size ?? "1280")
    if (!size.success) throw new AppError(400, "Tamaño de imagen no válido")
    await sendMediaImage(req, res, asset, size.data, options.getRuntime())
  })
  router.post("/propuestas/:id/aprobar", async (req, res) => { const input = body(communityReviewSchema, req.body); res.json(await reviewCommunityProposal(db, req.userId!, req.team!.id, id(req.params.id), true, input.confirmSecret, store())) })
  router.post("/propuestas/:id/rechazar", async (req, res) => { res.json(await reviewCommunityProposal(db, req.userId!, req.team!.id, id(req.params.id), false, false, options.getRuntime()?.store ?? null)) })
  router.post("/logros/:id/retirar-publicacion", async (req, res) => {
    const logroId = id(req.params.id)
    await db.$transaction(async tx => {
      await lockEligibleActor(tx, req.userId!); await lockActiveAccess(tx, req.team!.id, req.userId!, true)
      await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${req.team!.id} FOR UPDATE`
      const publication = await tx.communityPublication.findFirst({ where: { logroId, logro: { teamId: req.team!.id } } })
      if (!publication) throw new AppError(404, "Publicación no encontrada")
      if (publication.status === "PUBLISHED") await tx.communityPublication.update({ where: { id: publication.id }, data: { status: "WITHDRAWN" } })
    })
    res.status(204).end()
  })
  router.patch("/logros/:id/firma", async (req, res) => {
    const logroId = id(req.params.id); const input = body(communitySignatureSchema, req.body)
    await db.$transaction(async tx => {
      await lockEligibleActor(tx, req.userId!); await lockActiveAccess(tx, req.team!.id, req.userId!)
      await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${req.team!.id} FOR UPDATE`
      const logro = await tx.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, authorUserId: req.userId! } })
      if (!logro) throw new AppError(404, "Logro no encontrado")
      const result = await tx.communityPublication.updateMany({ where: { logroId }, data: { signatureOptIn: input.enabled } })
      if (!result.count) throw new AppError(404, "Publicación no encontrada")
    })
    res.status(204).end()
  })
  return router
}
