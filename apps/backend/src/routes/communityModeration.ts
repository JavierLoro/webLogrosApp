import express from "express"
import { PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { requireMediaOrigin } from "../middleware/mediaOrigin"
import prisma from "../lib/prisma"
import type { MediaRuntimePort } from "../lib/mediaRuntime"
import { communityClassificationSchema } from "../schemas/community"
import { communityCopyNotices, decideRehabilitation, moderationQueue, reportCommunity, requestRehabilitation, reviewReport } from "../lib/communityModeration"

const idSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(n => Number.isSafeInteger(n) && n <= 2147483647)
const message = z.string().trim().min(1).max(1000)
const report = z.object({ reason: z.string().trim().min(1).max(120), comment: message.nullable().optional() }).strict()
const review = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss"), reason: message }).strict(),
  z.object({ action: z.literal("withdraw"), reason: message, versionId: z.number().int().min(1).max(2147483647), fields: z.array(z.enum(["NOMBRE", "DESCRIPCION", "CRITERIOS", "IMAGEN"])).min(1).max(4).refine(v => new Set(v).size === v.length) }).strict(),
])
const request = z.object({ expectedVersion: z.number().int().min(1).max(2147483647), classification: communityClassificationSchema, confirmSecret: z.boolean() }).strict()
const decision = z.object({ versionId: z.number().int().min(1).max(2147483647), approve: z.boolean(), reason: message }).strict()
function parse<T>(schema: z.ZodType<T>, value: unknown): T { const result = schema.safeParse(value); if (!result.success) throw new AppError(400, "Datos no válidos"); return result.data }

// 📚 Cada ruta aplica sesión y edad; las mutaciones además comprueban Origin y permisos bajo lock.
export function createCommunityModerationRouter(options: { db?: PrismaClient; getRuntime: () => MediaRuntimePort | null }) {
  const db = options.db ?? prisma, router = express.Router()
  const noStore: express.RequestHandler = (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }
  const team = async (slug: string | string[]) => { const row = await db.team.findUnique({ where: { slug: String(slug) }, select: { id: true } }); if (!row) throw new AppError(404, "Equipo no encontrado"); return row.id }
  router.post("/comunidad/:id/denuncias", noStore, authMiddleware, requireMediaOrigin, async (req, res) => { const input = parse(report, req.body); res.status(201).json(await reportCommunity(db, req.userId!, parse(idSchema, req.params.id), input.reason, input.comment ?? null)) })
  router.get("/comunidad/moderacion", noStore, authMiddleware, async (req, res) => { res.json(await moderationQueue(db, req.userId!)) })
  router.post("/comunidad/moderacion/denuncias/:id", noStore, authMiddleware, requireMediaOrigin, async (req, res) => { const input = parse(review, req.body); await reviewReport(db, req.userId!, parse(idSchema, req.params.id), input.action, input.action === "withdraw" ? input.fields : [], input.reason, input.action === "withdraw" ? input.versionId : undefined); res.status(204).end() })
  router.post("/comunidad/moderacion/publicaciones/:id/rehabilitacion", noStore, authMiddleware, requireMediaOrigin, async (req, res) => { const input = parse(decision, req.body); await decideRehabilitation(db, req.userId!, parse(idSchema, req.params.id), input.versionId, input.approve, input.reason); res.status(204).end() })
  router.post("/equipos/:slug/logros/:id/rehabilitacion", noStore, authMiddleware, requireMediaOrigin, async (req, res) => { const input = parse(request, req.body); const runtime = options.getRuntime(); if (!runtime) throw new AppError(503, "Imágenes no disponibles"); res.status(201).json(await requestRehabilitation(db, req.userId!, await team(req.params.slug), parse(idSchema, req.params.id), input.expectedVersion, input.classification, input.confirmSecret, runtime.store)) })
  router.get("/equipos/:slug/avisos-comunidad", noStore, authMiddleware, async (req, res) => { res.json(await communityCopyNotices(db, req.userId!, await team(req.params.slug))) })
  router.post("/equipos/:slug/avisos-comunidad/:id/reconocer", noStore, authMiddleware, requireMediaOrigin, async (req, res) => { await communityCopyNotices(db, req.userId!, await team(req.params.slug), parse(idSchema, req.params.id)); res.status(204).end() })
  return router
}
