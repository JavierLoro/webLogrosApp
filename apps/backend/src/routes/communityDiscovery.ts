import express from "express"
import { PrismaClient } from "@prisma/client"
import { z } from "zod"
import { AppError } from "../errors/AppError"
import { discoveryQuery, discoverCommunity, setCommunityVote } from "../lib/communityDiscovery"
import prisma from "../lib/prisma"
import { authMiddleware } from "../middleware/auth"
import { requireMediaOrigin } from "../middleware/mediaOrigin"

const idSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(n => Number.isSafeInteger(n) && n <= 2147483647)

// 📚 Sesión y edad protegen la lectura; Origin se exige además al cambiar datos con cookies.
export function createCommunityDiscoveryRouter(options: { db?: PrismaClient } = {}) {
  const db = options.db ?? prisma
  const router = express.Router()
  const noStore: express.RequestHandler = (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next() }
  router.get("/comunidad", noStore, authMiddleware, async (req, res) => {
    const parsed = discoveryQuery.safeParse(req.query)
    if (!parsed.success) throw new AppError(400, "Filtros no válidos")
    res.json(await discoverCommunity(db, req.userId!, parsed.data))
  })
  const vote = (active: boolean): express.RequestHandler => async (req, res) => {
    const id = idSchema.safeParse(req.params.id)
    if (!id.success) throw new AppError(400, "Identificador no válido")
    await setCommunityVote(db, req.userId!, id.data, active)
    res.status(204).end()
  }
  router.put("/comunidad/:id/positivo", noStore, authMiddleware, requireMediaOrigin, vote(true))
  router.delete("/comunidad/:id/positivo", noStore, authMiddleware, requireMediaOrigin, vote(false))
  return router
}
