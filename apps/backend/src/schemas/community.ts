import { z } from "zod"
import { achievementLevelsSchema, achievementScopeSchema, criteriosSchema } from "./logros"

const points = z.number().int().min(0).max(2147483647)
const fields = {
  nombre: z.string().trim().min(1).max(120), descripcion: z.string().trim().min(1).max(1000).nullable(),
  criterios: criteriosSchema, puntos: points, scope: achievementScopeSchema, isSecret: z.boolean(),
}
// 📚 La fotografía acepta solo definición pública, nunca jugadores, progreso ni IDs internos de imagen.
export const communityDefinitionSchema = z.discriminatedUnion("kind", [
  z.object({ ...fields, kind: z.literal("STANDARD"), targetValue: z.null(), levels: z.null() }).strict(),
  z.object({ ...fields, kind: z.literal("PROGRESSIVE"), targetValue: z.number().int().min(1).max(2147483647), levels: z.null() }).strict(),
  z.object({ ...fields, kind: z.literal("LEVELLED"), targetValue: z.null(), levels: achievementLevelsSchema }).strict(),
])

// 📚 La pertenencia real a catálogos se comprueba en la transacción que publique o actualice.
export const communityClassificationSchema = z.object({
  isGeneral: z.boolean(),
  sportIds: z.array(z.string().min(1).max(80)).max(4),
  categoryIds: z.array(z.string().min(1).max(80)).min(1).max(5),
}).strict().refine(value => (value.isGeneral ? value.sportIds.length === 0 : value.sportIds.length > 0)
  && new Set(value.sportIds).size === value.sportIds.length
  && new Set(value.categoryIds).size === value.categoryIds.length, "Clasificación no válida")

const positiveId = z.number().int().positive().max(2147483647)
export const communityPublishSchema = z.object({ expectedVersion: positiveId.nullable(), classification: communityClassificationSchema, confirmSecret: z.boolean() }).strict()
export const communityAdoptSchema = z.object({ expectedVersionId: positiveId }).strict()
export const communityProposalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PUBLISH"), logroId: positiveId, expectedVersion: positiveId.nullable(), classification: communityClassificationSchema }).strict(),
  z.object({ kind: z.literal("ADOPT"), versionId: positiveId }).strict(),
])
export const communityReviewSchema = z.object({ confirmSecret: z.boolean() }).strict()
export const communitySignatureSchema = z.object({ enabled: z.boolean() }).strict()
