import { createHash } from "node:crypto"

// 📚 La huella cambia con cualquier campo editable y detecta un formulario basado en datos antiguos.
export function achievementDefinitionHash(value: { nombre: string; descripcion: string | null; criterios: string[]; puntos: number; categoria: string | null; scope: string; kind: string; targetValue: number | null; isSecret: boolean; levels: Array<{ level: string; targetValue: number; totalPoints: number }> }) {
  const levels = [...value.levels].sort((a, b) => a.level.localeCompare(b.level))
  return createHash("sha256").update(JSON.stringify([value.nombre, value.descripcion, value.criterios, value.puntos, value.categoria, value.scope, value.kind, value.targetValue, value.isSecret, levels.map(({ level, targetValue, totalPoints }) => [level, targetValue, totalPoints])])).digest("hex")
}
