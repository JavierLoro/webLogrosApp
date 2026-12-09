import { test } from "node:test"
import assert from "node:assert/strict"
import { crearLogroSchema, progressDeltaSchema, achievementConfigurationSchema, levelledDefinitionSchema } from "./logros"
import { aceptarPropuestaSchema } from "./propuestas"

test("niveles: cuatro metas crecientes y puntos totales válidos", () => {
  const levels = (["BRONZE", "SILVER", "GOLD", "PLATINUM"] as const).map((level, index) => ({ level, targetValue: index + 1, totalPoints: index * 10 }))
  const value = { kind: "LEVELLED", targetValue: null, levels }
  assert.equal(levelledDefinitionSchema.safeParse(value).success, true)
  assert.equal(levelledDefinitionSchema.safeParse({ ...value, levels: levels.slice(0, 3) }).success, false)
  assert.equal(levelledDefinitionSchema.safeParse({ ...value, levels: [levels[0], levels[0], levels[2], levels[3]] }).success, false)
  assert.equal(levelledDefinitionSchema.safeParse({ ...value, levels: levels.map((level, i) => i === 1 ? { ...level, targetValue: 1 } : level) }).success, false)
  assert.equal(levelledDefinitionSchema.safeParse({ ...value, levels: levels.map((level, i) => i === 1 ? { ...level, totalPoints: -1 } : level) }).success, false)
  assert.equal(levelledDefinitionSchema.safeParse({ ...value, targetValue: 1 }).success, false)
})

// 📚 La compatibilidad de la migración empieza en HTTP: un cliente antiguo sigue creando STANDARD público.
test("creación antigua conserva defaults conservadores", () => {
  const data = crearLogroSchema.parse({ nombre: "Primero", puntos: 10 })
  assert.equal(data.kind, "STANDARD")
  assert.equal(data.targetValue, null)
  assert.equal(data.isSecret, false)
  assert.equal(data.scope, "PERMANENT")
})

test("tipo y objetivo se validan juntos al crear y aprobar propuestas", () => {
  for (const schema of [crearLogroSchema, aceptarPropuestaSchema]) {
    const base = schema === crearLogroSchema ? { nombre: "Contador", puntos: 10 } : { puntos: 10 }
    for (const fields of [
      { kind: "PROGRESSIVE" }, { kind: "PROGRESSIVE", targetValue: null },
      { kind: "PROGRESSIVE", targetValue: 0 }, { kind: "PROGRESSIVE", targetValue: 1.5 },
      { kind: "STANDARD", targetValue: 1 }, { kind: "PROGRESSIVE", targetValue: 2147483648 },
    ]) assert.equal(schema.safeParse({ ...base, ...fields }).success, false)
    assert.equal(schema.safeParse({ ...base, kind: "PROGRESSIVE", targetValue: 2147483647, isSecret: true, scope: "SEASONAL" }).success, true)
  }
})

test("deltas son enteros positivos o negativos no nulos sin campos de tenant", () => {
  for (const delta of [1, -1, 2147483647, -2147483647]) assert.equal(progressDeltaSchema.safeParse({ userId: 1, delta, reason: "Corrección" }).success, true)
  for (const delta of [0, 0.1, NaN, Infinity, 2147483648, -2147483648]) assert.equal(progressDeltaSchema.safeParse({ userId: 1, delta, reason: "Corrección" }).success, false)
  assert.equal(progressDeltaSchema.safeParse({ userId: 1, delta: 1, reason: "Corrección", teamId: 2 }).success, false)
  assert.equal(progressDeltaSchema.safeParse({ userId: 1, delta: 1 }).success, false)
})

test("configuración permite cambiar secreto sin reinterpretar objetivo, tipo o temporada", () => {
  assert.equal(achievementConfigurationSchema.safeParse({ isSecret: false }).success, true)
  assert.equal(achievementConfigurationSchema.safeParse({ isSecret: true, targetValue: 3 }).success, false)
  assert.equal(achievementConfigurationSchema.safeParse({ isSecret: "false" }).success, false)
})
