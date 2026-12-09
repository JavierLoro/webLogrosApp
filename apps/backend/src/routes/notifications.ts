import express from "express"
import { z } from "zod"
import { authMiddleware } from "../middleware/auth"
import { requireMediaOrigin } from "../middleware/mediaOrigin"
import { AppError } from "../errors/AppError"
import { clearPlayerNotifications, markPlayerNotifications, readNotificationSummary, readPlayerNotifications } from "../lib/playerNotifications"

const id = z.number().int().positive().max(2147483647)
const scope = z.enum(["PERSONAL", "MANAGEMENT"])
const query = z.object({ before: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id).optional(), limit: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id.max(50)).optional().default(20), scope: scope.default("PERSONAL") }).strict()
const cut = z.object({ throughId: z.number().int().positive().max(2147483647), scope: scope.default("PERSONAL") }).strict()
const router = express.Router()
// 📚 Autenticación global, nunca userId del cliente; las escrituras añaden Origin contra CSRF.
router.use(authMiddleware, (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() })
router.get("/resumen", async (_req, res) => {
  if (Object.keys(_req.query).length) throw new AppError(400, "Consulta no válida")
  res.json(await readNotificationSummary(_req.userId!))
})
router.get("/", async (req, res) => {
  const parsed = query.safeParse(req.query)
  if (!parsed.success) throw new AppError(400, "Consulta no válida")
  res.json(await readPlayerNotifications(req.userId!, parsed.data.before, parsed.data.limit, parsed.data.scope))
})
router.post("/leidas", requireMediaOrigin, async (req, res) => {
  const parsed = cut.safeParse(req.body)
  if (!parsed.success || Object.keys(req.query).length) throw new AppError(400, "Corte no válido")
  await markPlayerNotifications(req.userId!, parsed.data.throughId, true, parsed.data.scope)
  res.sendStatus(204)
})
// 📚 La misma validación de corte y Origin protege también el vaciado persistente de la bandeja.
router.post("/limpiar", requireMediaOrigin, async (req, res) => {
  const parsed = cut.safeParse(req.body)
  if (!parsed.success || Object.keys(req.query).length) throw new AppError(400, "Corte no válido")
  await clearPlayerNotifications(req.userId!, parsed.data.throughId, parsed.data.scope)
  res.sendStatus(204)
})
router.post("/:id/leida", requireMediaOrigin, async (req, res) => {
  const parsed = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id).safeParse(req.params.id)
  if (!parsed.success || Object.keys(req.query).length || !z.object({}).strict().safeParse(req.body ?? {}).success) throw new AppError(400, "Notificación no válida")
  await markPlayerNotifications(req.userId!, parsed.data, false)
  res.sendStatus(204)
})
export default router
