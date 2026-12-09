export type AchievementFormRole = "PLAYER" | "TEAM_ADMIN"

export type AchievementFormValues = {
  nombre: string
  descripcion: string
  puntos: string
  categoria: string
  criterios: string[]
  kind?: "STANDARD" | "PROGRESSIVE" | "LEVELLED"
  levels?: LevelFields[]
  targetValue?: string
  scope?: "PERMANENT" | "SEASONAL"
  isSecret?: boolean
}

export type LevelFields = { level: import("@/types/api").AchievementLevelName; targetValue: string; totalPoints: string }
export const emptyLevels = (): LevelFields[] => ["BRONZE", "SILVER", "GOLD", "PLATINUM"].map(level => ({ level: level as LevelFields["level"], targetValue: "", totalPoints: "" }))
export function sourceForm(source: import("@/types/api").SourceConfiguration) {
  return { points: String(source.puntos), kind: source.kind, scope: source.scope, target: source.targetValue?.toString() ?? "", levels: source.levels?.map(level => ({ level: level.level, targetValue: String(level.targetValue), totalPoints: String(level.totalPoints) })) ?? emptyLevels() }
}
export function parseLevels(levels: LevelFields[] | undefined): import("@/types/api").AchievementLevel[] | null {
  const names = ["BRONZE", "SILVER", "GOLD", "PLATINUM"]
  if (!levels || levels.length !== 4) return null
  let previous = 0
  const result: import("@/types/api").AchievementLevel[] = []
  for (const [index, row] of levels.entries()) {
    const target = Number(row.targetValue), points = Number(row.totalPoints)
    if (row.level !== names[index] || !row.targetValue.trim() || !row.totalPoints.trim() || !Number.isInteger(target) || target <= previous || target > 2147483647 || !Number.isInteger(points) || points < 0 || points > 2147483647) return null
    result.push({ level: row.level, targetValue: target, totalPoints: points }); previous = target
  }
  return result
}
export type AchievementFormErrors = Partial<Record<"nombre" | "descripcion" | "puntos" | "categoria" | "criterios" | "targetValue" | "levels", string>>

export function draftFields(role: AchievementFormRole, values: AchievementFormValues) {
  const fields: import("@/types/api").AchievementDraftFields = {
    nombre: values.nombre, descripcion: values.descripcion, criterios: values.criterios,
  }
  if (role === "TEAM_ADMIN") {
    Object.assign(fields, { categoria: values.categoria, kind: values.kind ?? "STANDARD", scope: values.scope ?? "PERMANENT", isSecret: values.isSecret ?? false })
    if (values.kind === "LEVELLED") {
      const levels = parseLevels(values.levels)
      if (levels) { fields.levels = levels; fields.puntos = levels[3].totalPoints }
      else if (values.levels?.some(row => row.targetValue.trim() || row.totalPoints.trim())) throw new Error("Completa las cuatro metas y puntos antes de guardar el borrador.")
    } else if (values.puntos.trim()) {
      const points = Number(values.puntos)
      if (!Number.isInteger(points) || points < 0 || points > 2147483647) throw new Error("Los puntos deben ser un entero entre 0 y 2.147.483.647.")
      fields.puntos = points
    }
    if (values.kind === "PROGRESSIVE" && values.targetValue?.trim()) {
      const target = Number(values.targetValue)
      if (!Number.isInteger(target) || target < 1 || target > 2147483647) throw new Error("El objetivo debe ser un entero entre 1 y 2.147.483.647.")
      fields.targetValue = target
    } else fields.targetValue = null
    if (values.kind !== "LEVELLED") fields.levels = null
  }
  return fields
}

type ProposalBody = {
  nombre: string
  descripcion: string
  criterios: string[]
}

type AchievementBody = {
  kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED"
  targetValue: number | null
  levels: import("@/types/api").AchievementLevel[] | null
  scope: "PERMANENT" | "SEASONAL"
  isSecret: boolean
  nombre: string
  puntos: number
  descripcion?: string
  categoria?: string
  criterios: string[]
}

type PreparedSubmission =
  | { ok: false; errors: AchievementFormErrors }
  | { ok: true; endpoint: "propuestas"; redirect: "solicitudes"; body: ProposalBody }
  | { ok: true; endpoint: "logros"; redirect: "logros"; body: AchievementBody }

export function prepareAchievementSubmission(role: AchievementFormRole, values: AchievementFormValues): PreparedSubmission {
  const nombre = values.nombre.trim()
  const descripcion = values.descripcion.trim()
  const categoria = values.categoria.trim()
  const puntosText = values.puntos.trim()
  const criterios = values.criterios.map((criterion) => criterion.trim()).filter(Boolean)
  const errors: AchievementFormErrors = {}

  if (!nombre) errors.nombre = "Escribe un nombre para el logro."
  else if (nombre.length > 120) errors.nombre = "El nombre no puede superar 120 caracteres."

  if (role === "PLAYER" && !descripcion) errors.descripcion = "Describe la idea que quieres proponer."
  else if (descripcion.length > 1000) errors.descripcion = "La descripción no puede superar 1000 caracteres."

  if (values.criterios.length > 10) errors.criterios = "Puedes añadir como máximo 10 criterios."
  else if (values.criterios.some((criterion) => criterion.trim().length > 300)) errors.criterios = "Cada criterio puede tener como máximo 300 caracteres."
  else if (role === "PLAYER" && criterios.length === 0) errors.criterios = "Añade al menos un criterio para enviar la propuesta."

  if (role === "TEAM_ADMIN") {
    if (values.kind === "PROGRESSIVE" && (!values.targetValue?.trim() || !Number.isInteger(Number(values.targetValue)) || Number(values.targetValue) <= 0 || Number(values.targetValue) > 2147483647)) errors.targetValue = "Indica un objetivo entero entre 1 y 2.147.483.647."
    const puntos = Number(puntosText)
    if (values.kind === "LEVELLED") { if (!parseLevels(values.levels)) errors.levels = "Indica cuatro metas enteras crecientes y puntos totales no negativos." }
    else if (!puntosText) errors.puntos = "Indica cuántos puntos vale el logro."
    else if (!Number.isInteger(puntos) || puntos < 0 || puntos > 2147483647) errors.puntos = "Los puntos deben ser un entero entre 0 y 2.147.483.647."
    if (categoria.length > 80) errors.categoria = "La categoría no puede superar 80 caracteres."
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  if (role === "PLAYER") {
    return {
      ok: true,
      endpoint: "propuestas",
      redirect: "solicitudes",
      body: { nombre, descripcion, criterios },
    }
  }

  const levels = values.kind === "LEVELLED" ? parseLevels(values.levels) : null
  const puntos = levels ? levels[3].totalPoints : Number(puntosText)
  return {
    ok: true,
    endpoint: "logros",
    redirect: "logros",
    body: {
      kind: values.kind ?? "STANDARD",
      targetValue: values.kind === "PROGRESSIVE" ? Number(values.targetValue) : null,
      levels,
      scope: values.scope ?? "PERMANENT",
      isSecret: values.isSecret ?? false,
      nombre,
      puntos,
      ...(descripcion ? { descripcion } : {}),
      ...(categoria ? { categoria } : {}),
      criterios,
    },
  }
}
