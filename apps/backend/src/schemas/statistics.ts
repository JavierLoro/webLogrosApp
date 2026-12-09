import { z } from "zod"

const decimal = z.string().trim().regex(/^\d{1,15}(?:\.\d{1,4})?$/, "Valor decimal no válido")
const id = z.number().int().positive().max(2147483647)

export const createStatisticSchema = z.object({ name: z.string().trim().min(1).max(120), unit: z.string().trim().max(40).nullable().optional() }).strict()
export const updateStatisticSchema = z.object({ name: z.string().trim().min(1).max(120).optional(), unit: z.string().trim().max(40).nullable().optional(), sortOrder: z.number().int().min(0).max(10000).optional(), archived: z.boolean().optional() }).strict()
export const statisticValuesSchema = z.object({
  seasonId: id,
  values: z.array(z.object({ userId: id, value: decimal.nullable(), expectedVersion: z.number().int().nonnegative().max(2147483647), expectedUpdatedAt: z.string().datetime({ offset: true }).optional() }).strict()).min(1).max(500),
}).strict()
export const playerStatisticValuesSchema = z.object({
  seasonId: id,
  values: z.array(z.object({ statisticId: id, value: decimal.nullable(), expectedVersion: z.number().int().nonnegative().max(2147483647), expectedUpdatedAt: z.string().datetime({ offset: true }).optional() }).strict()).min(1).max(500),
}).strict()
export const statisticLinkSchema = z.object({ logroId: id, statisticId: id, mode: z.enum(["THRESHOLD", "MAXIMUM"]), threshold: decimal.nullable().optional() }).strict()

