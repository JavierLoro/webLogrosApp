import type { Prisma } from "@prisma/client"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"

// 📚 El código HMR puede preceder a la migración autorizada: las funciones antiguas siguen operativas hasta activarla.
export async function statisticsReady(db: Prisma.TransactionClient = prisma) {
  const rows = await db.$queryRaw<Array<{ ready: boolean }>>`SELECT to_regclass('public."TeamStatistic"') IS NOT NULL AS ready`
  return rows[0].ready
}

export async function requireStatistics(db: Prisma.TransactionClient = prisma) {
  if (!await statisticsReady(db)) throw new AppError(503, "Las estadísticas personalizadas están pendientes de activación")
}
