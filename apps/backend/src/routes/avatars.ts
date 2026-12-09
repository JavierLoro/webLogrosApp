import express, { Request } from "express"
import { Prisma, PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { assertAllowedOrigin } from "../middleware/mediaOrigin"
import { imageReferenceCount, imageTargetKey, lockImageTarget, type ImageTarget } from "../lib/mediaTargets"
import { lockMediaJobCoordination } from "../lib/mediaJobCoordination"
import { cleanupMediaAssetCleanup } from "../lib/mediaAssetCleanup"
import { mediaAssetVariantSchema } from "../lib/mediaPublication"
import { requestMediaJobCancellation } from "../lib/mediaJobCancellation"
import { cleanupTerminalMediaJobTemporaryFiles } from "../lib/mediaTemporaryCleanup"
import type { MediaRuntimePort } from "../lib/mediaRuntime"
import prisma from "../lib/prisma"
import { activeMediaStates, mediaStateJobSelect, presentMediaResourceJob, safeJobSelect, sendMediaImage, uploadMediaImage } from "./media"

type AvatarTarget = Extract<ImageTarget, { kind: "userAvatar" | "memberAvatar" }>
const assetSelect = { id: true, state: true, variants: true, createdAt: true } as const
const idSchema = z.string().regex(/^[1-9]\d*$/).transform(Number).refine(id => Number.isSafeInteger(id) && id <= 2147483647)
const sizeSchema = z.enum(["96", "256"]).transform(Number)

// 📚 La URL usa userId; el destino persistido usa el ID estable de membresía para conservar el avatar al reingresar.
async function avatarTarget(req: Request, global: boolean, db: Prisma.TransactionClient): Promise<{ target: AvatarTarget; ownerId: number }> {
  const parsed = idSchema.safeParse(req.params.userId)
  if (!parsed.success) throw new AppError(400, "Usuario no válido")
  const ownerId = parsed.data
  if (global) {
    if (!await db.user.findUnique({ where: { id: ownerId }, select: { id: true } })) throw new AppError(404, "Usuario no encontrado")
    return { target: { kind: "userAvatar", teamId: null, id: ownerId }, ownerId }
  }
  const teamId = req.team!.id
  const reader = await db.teamMembership.findUnique({ where: { userId_teamId: { userId: req.userId!, teamId }, archivedAt: null }, select: { id: true } })
  if (!reader) throw new AppError(403, "No perteneces a este equipo")
  const member = await db.teamMembership.findUnique({ where: { userId_teamId: { userId: ownerId, teamId } }, select: { id: true } })
  if (!member) throw new AppError(404, "Jugador no encontrado")
  return { target: { kind: "memberAvatar", teamId, id: member.id }, ownerId }
}

// 📚 Leer una ficha archivada no devuelve acceso al propietario; la autorización del lector se comprobó por separado.
async function avatarAsset(db: Prisma.TransactionClient, target: AvatarTarget) {
  const row = target.kind === "userAvatar"
    ? await db.user.findUnique({ where: { id: target.id }, select: { avatarAsset: { select: assetSelect } } })
    : await db.teamMembership.findUnique({ where: { id: target.id, teamId: target.teamId }, select: { avatarAsset: { select: assetSelect } } })
  if (!row) throw new AppError(404, "Avatar no encontrado")
  return row.avatarAsset
}

// 📚 El mismo contrato sirve a cuenta y membresía; solo cambian ámbito y permiso, no recepción ni streaming.
export function createAvatarRouter(options: { global?: boolean; db?: PrismaClient; getRuntime: () => MediaRuntimePort | null }) {
  const db = options.db ?? prisma
  const global = options.global === true
  const router = express.Router({ mergeParams: true })
  const path = global ? "/usuarios/:userId/avatar" : "/jugadores/:userId/avatar"
  const paths = [path, `${path}/estado`, ...(global ? ["/media/trabajos/:id", "/media/trabajos/:id/cancelar"] : [])]
  router.use(paths, (req, res, next) => { res.setHeader("Cache-Control", "no-store"); if (req.method === "POST") res.setHeader("Connection", "close"); next() }, authMiddleware)
  router.use(paths, async (req, _res, next) => {
    // 📚 Una firma válida identifica un ID, pero no demuestra que la cuenta siga existiendo.
    if (!await db.user.findUnique({ where: { id: req.userId! }, select: { id: true } })) throw new AppError(401, "Sesión no válida")
    if (!global && !req.team) {
      if (typeof req.params.slug !== "string") throw new AppError(400, "Equipo no válido")
      const team = await db.team.findUnique({ where: { slug: req.params.slug } })
      if (!team) throw new AppError(404, "Equipo no encontrado")
      req.team = team
    }
    next()
  })
  router.post(path, async (req, res) => {
    const { target, ownerId } = await avatarTarget(req, global, db)
    if (ownerId !== req.userId) throw new AppError(403, "Solo puedes modificar tu avatar")
    await uploadMediaImage(req, res, target, options.getRuntime(), db)
  })
  router.get(path, async (req, res) => {
    const { target, ownerId } = await avatarTarget(req, global, db)
    // 📚 Autorizar antes de enviar o comparar ETag impide que un 304 confirme una foto sin permiso.
    if (global && target.kind === "userAvatar" && target.id !== req.userId) {
      const shared = await db.teamMembership.findFirst({ where: { userId: req.userId!, archivedAt: null, team: { miembros: { some: { userId: target.id, archivedAt: null } } } }, select: { id: true } })
      if (!shared) throw new AppError(403, "No compartes equipo con este usuario")
    }
    const size = req.query.size === undefined ? { success: true as const, data: 256 } : sizeSchema.safeParse(req.query.size)
    if (!size.success) throw new AppError(400, "Tamaño de avatar no válido")
    if (req.query.fallback !== undefined && (global || req.query.fallback !== "general")) throw new AppError(400, "Fallback no válido")
    let asset = await avatarAsset(db, target)
    if (!global && req.query.fallback === "general" && (!asset || asset.state !== "READY")) {
      // 📚 El respaldo conserva el permiso del equipo, también para su historial archivado ya autorizado.
      asset = await avatarAsset(db, { kind: "userAvatar", teamId: null, id: ownerId })
    }
    await sendMediaImage(req, res, asset, size.data, options.getRuntime())
  })
  router.get(`${path}/estado`, async (req, res) => {
    const state = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      const { target, ownerId } = await avatarTarget(req, global, tx)
      if (ownerId !== req.userId) throw new AppError(403, "Solo puedes gestionar tu avatar")
      const asset = await avatarAsset(tx, target)
      const job = await tx.mediaJob.findFirst({ where: { ownerId, teamId: target.teamId, resourceKey: imageTargetKey(target) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: mediaStateJobSelect })
      return { imageReady: asset?.state === "READY", imageVersion: asset?.state === "READY" ? asset.createdAt.toISOString() : null, busy: Boolean(job && activeMediaStates.includes(job.status as typeof activeMediaStates[number])), job: presentMediaResourceJob(job) }
    }, { isolationLevel: "RepeatableRead", maxWait: 2000, timeout: 5000 })
    res.setHeader("Vary", "Cookie")
    res.json(state)
  })
  router.delete(path, async (req, res) => {
    const { target, ownerId } = await avatarTarget(req, global, db)
    if (ownerId !== req.userId) throw new AppError(403, "Solo puedes modificar tu avatar")
    const runtime = options.getRuntime()
    if (!runtime || !runtime.accepting()) throw new AppError(503, "La gestión de imágenes no está disponible")
    assertAllowedOrigin(req.get("origin"), runtime.allowedOrigins)
    const cleanupId = await db.$transaction(async tx => {
      const assetId = await lockImageTarget(tx, target, ownerId)
      await lockMediaJobCoordination(tx)
      if (await tx.mediaJob.count({ where: { activeResourceKey: imageTargetKey(target) } })) throw new AppError(409, "Hay un trabajo de avatar activo")
      if (!assetId) return null
      if (target.kind === "userAvatar") await tx.user.update({ where: { id: ownerId }, data: { avatarAssetId: null } })
      else await tx.teamMembership.update({ where: { id: target.id }, data: { avatarAssetId: null } })
      if (await imageReferenceCount(tx, assetId)) return null
      const asset = await tx.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
      const variants = z.array(mediaAssetVariantSchema).min(1).max(3).parse(asset.variants)
      await tx.mediaAsset.update({ where: { id: assetId }, data: { state: "RETIRED" } })
      return (await tx.mediaAssetCleanup.create({ data: { assetId, keys: variants.map(v => v.key) } })).id
    })
    if (cleanupId) {
      try { await cleanupMediaAssetCleanup(cleanupId, runtime.store, db) }
      catch { console.error("Avatar cleanup pending") }
    }
    runtime.wake()
    res.status(204).end()
  })
  if (global) {
    // 📚 Estas rutas solo ven trabajos propios sin tenant: nunca convierten el endpoint global en un atajo de permisos de equipo.
    router.get("/media/trabajos/:id", async (req, res) => {
      const id = z.string().uuid().safeParse(req.params.id)
      if (!id.success) throw new AppError(400, "ID de trabajo no válido")
      const job = await db.mediaJob.findFirst({ where: { id: id.data, ownerId: req.userId!, teamId: null, resourceKey: imageTargetKey({ kind: "userAvatar", id: req.userId!, teamId: null }) }, select: safeJobSelect })
      if (!job) throw new AppError(404, "Trabajo no encontrado")
      res.json(job)
    })
    router.post("/media/trabajos/:id/cancelar", async (req, res) => {
      const id = z.string().uuid().safeParse(req.params.id)
      if (!id.success) throw new AppError(400, "ID de trabajo no válido")
      const runtime = options.getRuntime()
      if (!runtime || !runtime.accepting()) throw new AppError(503, "La gestión de imágenes no está disponible")
      assertAllowedOrigin(req.get("origin"), runtime.allowedOrigins)
      const result = await requestMediaJobCancellation({ id: id.data, ownerId: req.userId!, teamId: null }, db)
      if (result.cancellation === "canceled") {
        try { await cleanupTerminalMediaJobTemporaryFiles(id.data, runtime.temporaryRoot, db) }
        catch { console.error("Avatar cancellation cleanup pending") }
      }
      runtime.wake()
      res.status(result.cancellation === "requested" ? 202 : result.cancellation === "canceled" ? 200 : 409).json(result)
    })
  }
  return router
}
