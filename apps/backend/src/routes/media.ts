import express, { Request, Response } from "express"
import { PrismaClient } from "@prisma/client"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { receiveAndQueueMediaJob } from "../lib/mediaUploadIntake"
import { imageReferenceCount, imageTargetKey, imageTargetKind, lockImageTarget, type ImageTarget } from "../lib/mediaTargets"
import { lockMediaJobCoordination } from "../lib/mediaJobCoordination"
import { cleanupMediaAssetCleanup } from "../lib/mediaAssetCleanup"
import { assertAllowedOrigin } from "../middleware/mediaOrigin"
import { receiveAchievementImage } from "../lib/mediaAchievementTarget"
import { requestMediaJobCancellation } from "../lib/mediaJobCancellation"
import { cleanupTerminalMediaJobTemporaryFiles } from "../lib/mediaTemporaryCleanup"
import { createMediaHttpUploadBridge } from "../lib/mediaHttpUpload"
import { headPrivateMediaImage, primePrivateMediaImage, readPrivateMediaImage } from "../lib/mediaImageRead"
import { multipartContentTypeSchema } from "../lib/mediaUploadProtocol"
import { mediaAssetVariantSchema, type MediaPublicationStore } from "../lib/mediaPublication"
import type { MediaRuntimePort } from "../lib/mediaRuntime"
import prisma from "../lib/prisma"
import { inheritedVersionImage, sharedAchievementImage } from "../lib/communityMedia"

type MediaRouterOptions = {
  db?: PrismaClient
  getRuntime: () => MediaRuntimePort | null
}

const positiveIdSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(Number.isSafeInteger)
const jobIdSchema = z.string().uuid()
const imageSizeSchema = z.enum(["320", "640", "1280"]).transform(Number)
const logoSizeSchema = z.enum(["128", "512"]).transform(Number)
export const safeJobSelect = {
  id: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  completedAt: true,
  failureCode: true,
} as const
export const mediaStateJobSelect = {
  ...safeJobSelect,
  cancelRequestedAt: true,
} as const
export const activeMediaStates = ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"] as const

export type MediaResourceJobState = {
  id: string
  status: string
  createdAt: Date
  updatedAt: Date
  completedAt: Date | null
  failureCode: string | null
  cancelRequestedAt: Date | null
}

// 📚 Proyección única del job: mantenerla separada del registro Prisma evita que una ampliación del modelo filtre storage keys por accidente.
export function presentMediaResourceJob(job: MediaResourceJobState | null) {
  if (!job) return null
  return {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
    failureCode: job.failureCode,
    cancelRequested: Boolean(job.cancelRequestedAt),
  }
}

// 📚 El ID de ruta se valida como texto decimal canónico para rechazar arrays, signos y conversiones sorprendentes de Number().
function parsePositiveId(value: string | string[]): number {
  if (Array.isArray(value)) throw new AppError(400, "ID no válido")
  const parsed = positiveIdSchema.safeParse(value)
  if (!parsed.success) throw new AppError(400, "ID no válido")
  return parsed.data
}

// 📚 Un rechazo antes del parser mantiene el JSON de error y cierra el socket para no dejar un body sin consumir en keep-alive.
function rejectUnconsumedBody(req: Request, res: Response, error: AppError): never {
  req.pause()
  res.setHeader("Connection", "close")
  throw error
}

// 📚 Los errores de una carga detenida por límite se traducen a respuestas claras después de que el facade confirme su teardown.
function uploadBridgeError(failure: ReturnType<typeof createMediaHttpUploadBridge>["failure"]): AppError {
  if (failure === "BODY_TOO_LARGE") return new AppError(413, "El formulario de imagen supera el límite permitido")
  if (failure === "RECEIVE_TIMEOUT") return new AppError(408, "La recepción de imagen superó el tiempo permitido")
  if (failure === "RUNTIME_ABORTED") return new AppError(503, "La recepción de imágenes se ha detenido")
  return new AppError(400, "La recepción de imagen se interrumpió")
}

// 📚 La ruta elige el tipo; el navegador solo identifica el recurso de ese tenant, nunca una clave de almacenamiento.
function requestImageTarget(req: Request, teamId: number): ImageTarget {
  if (req.path === "/logo" || req.path === "/logo/estado") return { kind: "logo", teamId, id: teamId }
  if (req.path.startsWith("/borradores/")) {
    const parsed = jobIdSchema.safeParse(req.params.id)
    if (!parsed.success) throw new AppError(400, "ID de borrador no válido")
    return { kind: "draft", teamId, id: parsed.data.toLowerCase() }
  }
  return { kind: req.path.startsWith("/propuestas/") ? "proposal" : "achievement", teamId, id: parsePositiveId(req.params.id) }
}

// 📚 If-None-Match se procesa solo después de autorizar y comprobar el HEAD del objeto privado.
function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  return header.split(",").some((value) => {
    const candidate = value.trim()
    return candidate === "*" || candidate === etag || candidate === `W/${etag}`
  })
}

// 📚 La fábrica inyecta Prisma y runtime para probar la API HTTP sin depender de singleton ni arrancar workers.
export function createMediaRouter(options: MediaRouterOptions) {
  const db = options.db ?? prisma
  const router = express.Router({ mergeParams: true })

  // 📚 El router se monta bajo todo el catálogo, así que el guard se limita a nuestros paths para no alterar las rutas existentes.
  const protectMediaRoute: express.RequestHandler = (req, res, next) => {
    res.setHeader("Cache-Control", "no-store")
    if (req.method === "POST") res.setHeader("Connection", "close")
    next()
  }
  const imagePaths = ["/logros/:id/imagen", "/borradores/:id/imagen", "/propuestas/:id/imagen", "/logo"]
  const imageStatePaths = ["/logros/:id/imagen/estado", "/borradores/:id/imagen/estado", "/propuestas/:id/imagen/estado", "/logo/estado"]
  const mediaPaths = [...imagePaths, ...imageStatePaths, "/media/trabajos/:id", "/media/trabajos/:id/cancelar"]
  router.use(mediaPaths, protectMediaRoute, authMiddleware)
  // 📚 Resolver después de autenticar permite leer logos sin membresía, sin abrir las demás rutas del equipo.
  router.use(mediaPaths, async (req, _res, next) => {
    if (!req.team) {
      const slug = req.params.slug
      if (typeof slug !== "string") throw new AppError(400, "Equipo no válido")
      const team = await db.team.findUnique({ where: { slug } })
      if (!team) throw new AppError(404, "Equipo no encontrado")
      req.team = team
    }
    next()
  })

  router.post(imagePaths, async (req, res) => {
    const teamId = req.team?.id
    if (!req.userId || !teamId) throw new AppError(401, "Sesión y equipo requeridos")
    await uploadMediaImage(req, res, requestImageTarget(req, teamId), options.getRuntime(), db)
  })

  // 📚 Retirar es opcional para logos; un trabajo activo exige terminar o cancelar antes para impedir que reaparezca después.
  router.delete("/logo", async (req, res) => {
    const userId = req.userId!
    const teamId = req.team!.id
    const runtime = options.getRuntime()
    if (!runtime || !runtime.accepting()) throw new AppError(503, "La gestión de imágenes no está disponible")
    assertAllowedOrigin(req.get("origin"), runtime.allowedOrigins)
    const cleanupId = await db.$transaction(async tx => {
      const target: ImageTarget = { kind: "logo", teamId, id: teamId }
      const assetId = await lockImageTarget(tx, target, userId)
      await lockMediaJobCoordination(tx)
      if (await tx.mediaJob.count({ where: { activeResourceKey: imageTargetKey(target) } })) throw new AppError(409, "Hay un trabajo de logo activo")
      if (!assetId) return null
      await tx.team.update({ where: { id: teamId }, data: { logoAssetId: null } })
      if (await imageReferenceCount(tx, assetId)) return null
      const asset = await tx.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
      const variants = z.array(mediaAssetVariantSchema).min(1).max(3).parse(asset.variants)
      await tx.mediaAsset.update({ where: { id: assetId }, data: { state: "RETIRED" } })
      return (await tx.mediaAssetCleanup.create({ data: { assetId, keys: variants.map(v => v.key) } })).id
    })
    if (cleanupId) {
      try { await cleanupMediaAssetCleanup(cleanupId, runtime.store, db) }
      catch { console.error("Logo cleanup pending") }
    }
    runtime.wake()
    res.status(204).end()
  })

  router.get("/media/trabajos/:id", async (req, res) => {
    const userId = req.userId
    const teamId = req.team?.id
    if (!userId || !teamId) throw new AppError(401, "Sesión y equipo requeridos")
    const parsedId = jobIdSchema.safeParse(req.params.id)
    if (!parsedId.success) throw new AppError(400, "ID de trabajo no válido")
    const membership = await db.teamMembership.findUnique({
      where: { userId_teamId: { userId, teamId }, archivedAt: null }, select: { id: true },
    })
    if (!membership) throw new AppError(403, "No perteneces a este equipo")
    const job = await db.mediaJob.findFirst({
      where: { id: parsedId.data, ownerId: userId, teamId },
      select: safeJobSelect,
    })
    if (!job) throw new AppError(404, "Trabajo de imagen no encontrado")
    // 📚 El estado devuelto es directamente el DTO público, sin envolver ni proyectar claves privadas del registro.
    res.json(job)
  })

  // 📚 Persistimos la intención antes de despertar el ejecutor: otra petición o
  // 📚 un reinicio pueden observarla sin depender del AbortController de esta ruta.
  router.post("/media/trabajos/:id/cancelar", async (req, res) => {
    const ownerId = req.userId
    const teamId = req.team?.id
    if (!ownerId || !teamId) throw new AppError(401, "Sesión y equipo requeridos")
    const parsedId = jobIdSchema.safeParse(req.params.id)
    if (!parsedId.success) throw new AppError(400, "ID de trabajo no válido")
    const runtime = options.getRuntime()
    if (!runtime || !runtime.accepting()) throw new AppError(503, "La gestión de imágenes no está disponible")
    assertAllowedOrigin(req.get("origin"), runtime.allowedOrigins)
    const result = await requestMediaJobCancellation({ id: parsedId.data, ownerId, teamId }, db)
    if (result.cancellation === "canceled") {
      // 📚 El terminal ya está confirmado; fallar al borrar deja un pending
      // 📚 recuperable, nunca convierte una cancelación correcta en fallo de subida.
      try { await cleanupTerminalMediaJobTemporaryFiles(parsedId.data, runtime.temporaryRoot, db) }
      catch { console.error("Media cancellation cleanup pending", { jobId: parsedId.data }) }
    }
    runtime.wake()
    // 📚 202 significa petición registrada, no proceso ya cerrado. Solo CANCELED
    // 📚 confirmado responde 200; un commit definitivo que ganó la carrera da 409.
    res.status(result.cancellation === "requested" ? 202 : result.cancellation === "canceled" ? 200 : 409).json(result)
  })

  router.get(imageStatePaths, async (req, res) => {
    const userId = req.userId
    const teamId = req.team?.id
    if (!userId || !teamId) throw new AppError(401, "Sesión y equipo requeridos")
    // 📚 Imagen y job deben observar el mismo commit: mezclar un asset antiguo con un job recién terminado dejaría al frontal en un estado imposible.
    const state = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      const target = requestImageTarget(req, teamId)
      const kind = target.kind
      const membership = await tx.teamMembership.findUnique({
        where: { userId_teamId: { userId, teamId }, archivedAt: null }, select: { role: true },
      })
      if (!membership || (kind === "logo" && membership.role !== "TEAM_ADMIN")) throw new AppError(403, "No puedes gestionar esta imagen")

      let imageAsset: { state: string; createdAt: Date } | null = null
      let resourceId = 0
      let isSecret = false
      if (kind === "logo") {
        const row = await tx.team.findUnique({ where: { id: teamId }, select: { logoAsset: { select: { state: true, createdAt: true } } } })
        if (!row) throw new AppError(404, "Equipo no encontrado")
        imageAsset = row.logoAsset
      } else if (kind === "achievement") {
        resourceId = target.id as number
        const row = await tx.logro.findFirst({ where: { id: resourceId, teamId }, select: { id: true, isSecret: true, imageAsset: { select: { state: true, createdAt: true } } } })
        if (!row) throw new AppError(404, "Logro no encontrado")
        imageAsset = row.imageAsset ?? await sharedAchievementImage(tx, resourceId, teamId)
        isSecret = row.isSecret
      } else if (kind === "draft") {
        const row = await tx.achievementDraft.findFirst({ where: { id: target.id as string, teamId, userId, status: "DRAFT" }, select: { originVersionId: true, imageAsset: { select: { state: true, createdAt: true } } } })
        if (!row) throw new AppError(404, "Borrador no encontrado")
        imageAsset = row.imageAsset ?? await inheritedVersionImage(tx, row.originVersionId)
      } else {
        resourceId = target.id as number
        const row = await tx.propuestaLogro.findFirst({
          where: { id: resourceId, teamId, ...(membership.role === "TEAM_ADMIN" ? {} : { userId }) },
          select: { status: true, originVersionId: true, imageAsset: { select: { state: true, createdAt: true } }, logro: { select: { id: true, isSecret: true, imageAsset: { select: { state: true, createdAt: true } } } } },
        })
        if (!row) throw new AppError(404, "Propuesta no encontrada")
        if (row.status === "ACCEPTED") {
          if (!row.logro) throw new AppError(404, "Propuesta no encontrada")
          resourceId = row.logro.id
          isSecret = row.logro.isSecret
          imageAsset = row.logro.imageAsset ?? await sharedAchievementImage(tx, resourceId, teamId)
        } else imageAsset = row.imageAsset ?? await inheritedVersionImage(tx, row.originVersionId)
      }
      if (membership.role !== "TEAM_ADMIN" && isSecret) {
        const revealed = await tx.userLogro.count({ where: { logroId: resourceId, logro: { teamId } } })
        if (revealed === 0) throw new AppError(404, "Logro no encontrado")
      }

      const resourceKey = imageTargetKey(target)
      const [job, activeOther] = await Promise.all([
        tx.mediaJob.findFirst({ where: { teamId, resourceKey, ownerId: userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: mediaStateJobSelect }),
        tx.mediaJob.findFirst({ where: { teamId, resourceKey, ownerId: { not: userId }, status: { in: [...activeMediaStates] } }, select: { id: true } }),
      ])
      return { imageReady: imageAsset?.state === "READY", imageVersion: imageAsset?.state === "READY" ? imageAsset.createdAt.toISOString() : null, busy: Boolean(activeOther) || Boolean(job && activeMediaStates.includes(job.status as typeof activeMediaStates[number])), job: presentMediaResourceJob(job) }
    }, { isolationLevel: "RepeatableRead", maxWait: 2000, timeout: 5000 })
    // 📚 La respuesta combina solo datos saneados del servidor: el cliente puede recuperar su trabajo tras recargar, pero nunca recibe claves del almacén ni el job ajeno.
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Vary", "Cookie")
    res.json(state)
  })

  router.get(imagePaths, async (req, res) => {
    const userId = req.userId
    const teamId = req.team?.id
    if (!userId || !teamId) throw new AppError(401, "Sesión y equipo requeridos")
    const kind = requestImageTarget(req, teamId).kind
    const achievementId = kind === "draft" || kind === "logo" ? 0 : parsePositiveId(req.params.id)
    const membership = await db.teamMembership.findUnique({
      where: { userId_teamId: { userId, teamId }, archivedAt: null }, select: { role: true },
    })
    if (kind !== "logo" && !membership) throw new AppError(403, "No perteneces a este equipo")
    const rawSize = req.query.size
    if (Array.isArray(rawSize)) throw new AppError(400, "Tamaño de imagen no válido")
    const size = rawSize === undefined ? { success: true as const, data: kind === "logo" ? 512 : 1280 } : (kind === "logo" ? logoSizeSchema : imageSizeSchema).safeParse(rawSize)
    if (!size.success) throw new AppError(400, "Tamaño de imagen no válido")
    const requestedSize = size.data

    const assetSelect = { id: true, state: true, variants: true } as const
    let achievement: { id: number; isSecret: boolean; imageAsset: { id: string; state: string; variants: unknown } | null } | null = null
    if (kind === "logo") {
      const team = await db.team.findUnique({ where: { id: teamId }, select: { logoAsset: { select: assetSelect } } })
      if (team) achievement = { id: 0, isSecret: false, imageAsset: team.logoAsset }
    } else if (kind === "achievement") achievement = await db.logro.findFirst({
      where: { id: achievementId, teamId }, select: { id: true, isSecret: true, imageAsset: { select: assetSelect } },
    })
    else if (kind === "draft") {
      const parsed = jobIdSchema.safeParse(req.params.id)
      if (!parsed.success) throw new AppError(400, "ID de borrador no válido")
      const draft = await db.achievementDraft.findFirst({ where: { id: parsed.data, userId, teamId, status: "DRAFT" }, select: { originVersionId: true, imageAsset: { select: assetSelect } } })
      if (draft) achievement = { id: 0, isSecret: false, imageAsset: draft.imageAsset ?? await inheritedVersionImage(db, draft.originVersionId) }
    } else {
      const proposal = await db.propuestaLogro.findFirst({ where: { id: achievementId, teamId, ...(membership?.role === "TEAM_ADMIN" ? {} : { userId }) }, include: { imageAsset: { select: assetSelect }, logro: { select: { id: true, isSecret: true, imageAsset: { select: assetSelect } } } } })
      if (proposal) achievement = proposal.status === "ACCEPTED" ? proposal.logro : { id: 0, isSecret: false, imageAsset: proposal.imageAsset ?? await inheritedVersionImage(db, proposal.originVersionId) }
    }
    if (!achievement) throw new AppError(404, "Logro no encontrado")
    if (membership?.role !== "TEAM_ADMIN" && achievement.isSecret) {
      const revealed = await db.userLogro.count({ where: { logroId: achievement.id, logro: { teamId } } })
      if (revealed === 0) throw new AppError(404, "Logro no encontrado")
    }
    const imageAsset = achievement.imageAsset ?? (achievement.id ? await sharedAchievementImage(db, achievement.id, teamId) : null)
    await sendMediaImage(req, res, imageAsset, requestedSize, options.getRuntime())
  })

  return router
}

// 📚 Una recepción compartida conserva límites, leases y teardown idénticos para catálogo, logos y avatares.
export async function uploadMediaImage(req: Request, res: Response, target: ImageTarget, runtime: MediaRuntimePort | null, db: PrismaClient) {
  const userId = req.userId!
  if (!runtime || !runtime.accepting()) {
    rejectUnconsumedBody(req, res, new AppError(503, "La recepción de imágenes no está disponible"))
  }
  assertAllowedOrigin(req.get("origin"), runtime.allowedOrigins)
  const mediaType = req.get("content-type")
  if (!mediaType || !multipartContentTypeSchema.safeParse(mediaType).success) {
    rejectUnconsumedBody(req, res, new AppError(415, "La imagen debe enviarse como multipart/form-data"))
  }

  // 📚 La admisión repetirá esta autorización bajo locks antes de reservar capacidad.
  await db.$transaction(tx => lockImageTarget(tx, target, userId))

  let receipt: Awaited<ReturnType<MediaRuntimePort["acquireReceipt"]>>
  try {
    receipt = await runtime.acquireReceipt()
  } catch (error) {
    if (error instanceof AppError) rejectUnconsumedBody(req, res, error)
    throw error
  }
  const bridge = createMediaHttpUploadBridge(req, res, receipt.signal)
  let receiptReleased = false
  const releaseReceipt = (): void => {
    if (receiptReleased) return
    receiptReleased = true
    receipt.release()
  }
  try {
    const result = await receipt.runOwned(() => target.kind === "achievement"
      ? receiveAchievementImage(bridge.source, req.headers, { ownerId: userId, teamId: target.teamId, achievementId: target.id }, { temporaryRoot: runtime.temporaryRoot, signal: bridge.signal }, db)
      : receiveAndQueueMediaJob(bridge.source, req.headers, { ownerId: userId, ...(target.teamId === null ? {} : { teamId: target.teamId }), resourceKey: imageTargetKey(target), imageKind: imageTargetKind(target) }, { temporaryRoot: runtime.temporaryRoot, signal: bridge.signal }, db))
    bridge.markAccepted()
    releaseReceipt()
    runtime.wake()
    res.status(202).json({ job: result.job, cancellation: result.cancellation })
  } catch (error) {
    if (res.destroyed || res.writableEnded) return
    if (bridge.failure === "CLIENT_DISCONNECTED") return
    if (bridge.failure) {
      res.setHeader("Connection", "close")
      throw uploadBridgeError(bridge.failure)
    }
    if (!req.complete) {
      req.pause()
      res.setHeader("Connection", "close")
    }
    throw error
  } finally {
    bridge.dispose()
    releaseReceipt()
  }
}

// 📚 La autorización pertenece al caller; HEAD/ETag/stream privado se implementan una sola vez para todos los recursos.
export async function sendMediaImage(req: Request, res: Response, asset: { id: string; state: string; variants: unknown } | null, requestedSize: number, runtime: MediaRuntimePort | null) {
  if (!asset || asset.state !== "READY") throw new AppError(404, "Imagen no encontrada")
  const parsedVariants = z.array(mediaAssetVariantSchema).min(1).max(3).safeParse(asset.variants)
  if (!parsedVariants.success) throw new AppError(503, "La imagen privada no está disponible")
  const variants = [...parsedVariants.data].sort((left, right) => Math.max(left.width, left.height) - Math.max(right.width, right.height))
  const variant = variants.find((item) => Math.max(item.width, item.height) >= requestedSize) ?? variants[variants.length - 1]
  if (!runtime) throw new AppError(503, "La lectura de imágenes no está disponible")
  // 📚 Un único plazo cubre HEAD, GET y envío para que un cliente lento no bloquee el cierre del servidor.
  const readDeadline = AbortSignal.timeout(30_000)

  let metadata
  try {
    metadata = await headPrivateMediaImage(runtime.store, asset.id, variant, readDeadline)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(503, "La imagen privada no está disponible")
  }
  if (!metadata) throw new AppError(404, "Imagen no encontrada")
  if (matchesIfNoneMatch(req.get("if-none-match"), metadata.etag)) {
    res.setHeader("Cache-Control", "private, no-cache")
    res.setHeader("Vary", "Cookie")
    res.setHeader("ETag", metadata.etag)
    res.status(304).end()
    return
  }

  let body
  try {
    const unprimed = await readPrivateMediaImage(runtime.store, variant, metadata, readDeadline)
    if (!unprimed) {
      res.setHeader("Cache-Control", "no-store")
      throw new AppError(404, "Imagen no encontrada")
    }
    body = await primePrivateMediaImage(unprimed, readDeadline)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(503, "La imagen privada no está disponible")
  }
  // 📚 Los headers binarios se fijan después del primer fragmento, para que los fallos S3 tempranos sigan siendo JSON 503.
  res.setHeader("Cache-Control", "private, no-cache")
  res.setHeader("Vary", "Cookie")
  res.setHeader("ETag", metadata.etag)
  res.setHeader("Content-Type", metadata.contentType)
  res.setHeader("Content-Length", metadata.contentLength)
  res.setHeader("X-Content-Type-Options", "nosniff")
  try {
    await pipeline(body, res, { signal: readDeadline })
  } catch {
    if (res.headersSent) res.destroy()
    else {
      res.setHeader("Cache-Control", "no-store")
      throw new AppError(503, "La imagen privada no está disponible")
    }
  }
}
