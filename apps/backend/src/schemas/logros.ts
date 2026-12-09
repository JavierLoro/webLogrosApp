import { z } from "zod"

export const achievementScopeSchema = z.enum(["PERMANENT", "SEASONAL"])

// 📚 Una tupla fija hace explícito el orden y evita niveles omitidos o duplicados.
const levelPoints = z.number().int().min(0).max(2147483647)
const levelTarget = z.number().int().min(1).max(2147483647)
export const achievementLevelsSchema = z.tuple([
  z.object({ level: z.literal("BRONZE"), targetValue: levelTarget, totalPoints: levelPoints }).strict(),
  z.object({ level: z.literal("SILVER"), targetValue: levelTarget, totalPoints: levelPoints }).strict(),
  z.object({ level: z.literal("GOLD"), targetValue: levelTarget, totalPoints: levelPoints }).strict(),
  z.object({ level: z.literal("PLATINUM"), targetValue: levelTarget, totalPoints: levelPoints }).strict(),
]).refine(levels => levels.every((level, index) => index === 0 || level.targetValue > levels[index - 1].targetValue), "Las metas deben crecer estrictamente")

// 📚 El contrato nuevo se valida por separado hasta que las rutas implementen el recorrido completo.
export const levelledDefinitionSchema = z.object({
  kind: z.literal("LEVELLED"), targetValue: z.null(), levels: achievementLevelsSchema,
}).strict()

// 📚 strict impide que esta operación cambie accidentalmente el objetivo o el tenant.
export const achievementConfigurationSchema = z.object({ isSecret: z.boolean() }).strict()

export const achievementDefinitionFields = {
  kind: z.enum(["STANDARD", "PROGRESSIVE", "LEVELLED"]).default("STANDARD"),
  targetValue: z.number().int().min(1).max(2147483647).nullable().default(null),
  levels: achievementLevelsSchema.nullable().default(null),
  isSecret: z.boolean().default(false),
}

// 📚 Validación cruzada: solo el tipo progresivo tiene objetivo, siempre entero positivo.
export function validAchievementTarget(value: { kind: string; targetValue: number | null; levels: unknown | null }) {
  return value.kind === "PROGRESSIVE" ? value.targetValue !== null && value.levels === null
    : value.kind === "LEVELLED" ? value.targetValue === null && value.levels !== null
      : value.targetValue === null && value.levels === null
}

export const progressDeltaSchema = z.object({
  userId: z.number().int().min(1).max(2147483647),
  delta: z.number().int().min(-2147483647).max(2147483647).refine(value => value !== 0, "El incremento no puede ser cero"),
  reason: z.string().trim().min(1).max(1000),
}).strict()

// 📚 El cuerpo no acepta tenant ni actor: esos datos proceden de la sesión autorizada.
export const achievementControlSchema = z.object({
  userId: z.number().int().min(1).max(2147483647), seasonId: z.number().int().min(1).max(2147483647).nullable(),
  routeId: z.number().int().min(1).max(2147483647).optional(),
  expectedVersion: z.number().int().min(0).max(2147483647), operationKey: z.string().uuid().transform(value => value.toLowerCase()),
  action: z.enum(["GRANT", "REVOKE", "CORRECT_POINTS", "CORRECT_PROGRESS"]),
  level: z.enum(["BRONZE", "SILVER", "GOLD", "PLATINUM"]).optional(),
  value: z.number().int().min(0).max(2147483647).optional(),
  reason: z.string().trim().min(1).max(1000), exception: z.boolean().optional(),
}).strict().refine(value => (value.action === "CORRECT_POINTS" || value.action === "CORRECT_PROGRESS") === (value.value !== undefined)
  && ((value.action === "GRANT" || value.action === "REVOKE") || value.level === undefined)
  && (value.action === "GRANT" || value.exception === undefined), "Acción y datos no coinciden")

// 📚 Límites de texto y cantidad acotan el payload; trim impide criterios vacíos visualmente.
export const criteriosSchema = z.array(z.string().trim().min(1).max(300)).max(10)

// 📚 Esquema de validación para crear un logro. Se usa vía validate(crearLogroSchema) en la
//    ruta POST /logros. Valida FORMA, no solo presencia.
export const crearLogroSchema = z.object({
    nombre: z.string().trim().min(1).max(120),
    // 📚 number().int().nonnegative(): entero >= 0. .int() descarta decimales, .nonnegative()
    //    admite el 0 pero rechaza negativos (decisión de dominio: un logro puede valer 0 pts).
    puntos: z.number().int().nonnegative(),
    descripcion: z.string().trim().min(1).max(1000).optional(),
    categoria: z.string().trim().min(1).max(80).optional(),
    // 📚 Default vacío mantiene compatible la creación anterior con solo nombre y puntos.
    criterios: criteriosSchema.default([]),
    // 📚 El default conserva el contrato anterior: si el cliente no conoce temporadas,
    // 📚 el logro sigue comportándose como uno que solo se obtiene una vez.
    scope: achievementScopeSchema.default("PERMANENT"),
    ...achievementDefinitionFields,
}).strict().refine(validAchievementTarget, { path: ["targetValue"], message: "Solo los logros progresivos requieren un objetivo positivo" })

export const achievementEditSchema = z.object({
  definition: crearLogroSchema,
  expectedScope: achievementScopeSchema,
  expectedDefinitionHash: z.string().regex(/^[a-f0-9]{64}$/),
  scopeChange: z.object({ mode: z.enum(["NEW", "TRANSFER"]), sourceSeasonId: z.number().int().positive().max(2147483647).nullable() }).strict().optional(),
}).strict()

export const achievementScopePreviewSchema = z.object({
  scope: achievementScopeSchema,
  sourceSeasonId: z.number().int().positive().max(2147483647).nullable(),
}).strict()
