import express from "express"
import { PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { communityVersionImage } from "../lib/communityMedia"
import prisma from "../lib/prisma"
import type { MediaRuntimePort } from "../lib/mediaRuntime"
import { sendMediaImage } from "./media"

// 📚 La autorización de sesión y edad precede tanto a los bytes como a la respuesta 304.
export function createCommunityMediaRouter(options: { db?: PrismaClient; getRuntime: () => MediaRuntimePort | null }) {
  const db = options.db ?? prisma
  const router = express.Router()
  router.get("/comunidad/versiones/:id/imagen", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }, authMiddleware, async (req, res) => {
    const id = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(value => Number.isSafeInteger(value) && value <= 2147483647).safeParse(req.params.id)
    const size = z.enum(["320", "640", "1280"]).transform(Number).safeParse(req.query.size ?? "1280")
    if (!id.success || !size.success) throw new AppError(400, "Imagen no válida")
    await sendMediaImage(req, res, await communityVersionImage(db, id.data), size.data, options.getRuntime())
  })
  // 📚 La revisión de plataforma consulta solo una instantánea comunitaria y comprueba su rol antes del 304.
  router.get("/comunidad/admin/versiones/:id/imagen", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }, authMiddleware, async (req, res) => {
    const id = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(value => Number.isSafeInteger(value) && value <= 2147483647).safeParse(req.params.id)
    const size = z.enum(["320", "640", "1280"]).transform(Number).safeParse(req.query.size ?? "1280")
    if (!id.success || !size.success) throw new AppError(400, "Imagen no válida")
    const actor = await db.user.findUnique({ where: { id: req.userId! }, select: { isSuperAdmin: true } })
    if (!actor?.isSuperAdmin) throw new AppError(403, "Solo la administración de plataforma puede revisar esta imagen")
    const version = await db.communityVersion.findFirst({ where: { id: id.data, publication: { status: { in: ["PUBLISHED", "MODERATED", "REHABILITATION_PENDING"] } } }, select: { imageAsset: { select: { id: true, state: true, variants: true } } } })
    await sendMediaImage(req, res, version?.imageAsset ?? null, size.data, options.getRuntime())
  })
  return router
}
