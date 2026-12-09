/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { emptyLevels, parseLevels, prepareAchievementSubmission, draftFields, sourceForm } = require("../src/app/(workspace)/equipos/[slug]/logros/nuevo/formModel.ts")
const { controlBody, operationUUID } = require("../src/app/components/logros/controlModel.ts")

test("valida metas acumuladas y usa los puntos totales de Platino", () => {
  const levels = emptyLevels().map((row, i) => ({ ...row, targetValue: String(i + 1), totalPoints: String((i + 1) * 10) }))
  const values = { nombre: "Constancia", descripcion: "", criterios: [], categoria: "", puntos: "999", kind: "LEVELLED", levels }
  const result = prepareAchievementSubmission("TEAM_ADMIN", values)
  assert.equal(result.ok, true)
  assert.equal(result.body.puntos, 40)
  assert.deepEqual(result.body.levels.map(row => row.totalPoints), [10, 20, 30, 40])
  assert.equal(parseLevels(levels.map((row, i) => i === 2 ? { ...row, targetValue: "2" } : row)), null)
  assert.equal(parseLevels(levels.map((row, i) => i === 0 ? { ...row, totalPoints: "-1" } : row)), null)
  assert.throws(() => draftFields("TEAM_ADMIN", { ...values, levels: levels.map((row, i) => i === 0 ? { ...row, targetValue: "" } : row) }))
})

test("estándar y progresivo envían niveles nulos", () => {
  const values = { nombre: "Logro", descripcion: "", criterios: [], categoria: "", puntos: "0", kind: "STANDARD" }
  assert.equal(prepareAchievementSubmission("TEAM_ADMIN", values).body.levels, null)
  const progressive = prepareAchievementSubmission("TEAM_ADMIN", { ...values, kind: "PROGRESSIVE", targetValue: "5" })
  assert.equal(progressive.body.targetValue, 5)
  assert.equal(progressive.body.levels, null)
})

test("control conserva recorrido y versión sin mezclar concesión con corrección", () => {
  const input = { userId: 7, seasonId: 4, routeId: 9, version: 3, action: "GRANT", level: "GOLD", value: "12", reason: "  revisión  ", exception: true }
  assert.deepEqual(controlBody(input), { userId: 7, seasonId: 4, routeId: 9, expectedVersion: 3, action: "GRANT", level: "GOLD", reason: "revisión", exception: true })
  assert.deepEqual(controlBody({ ...input, routeId: null, seasonId: null, action: "CORRECT_POINTS", exception: false }), { userId: 7, seasonId: null, expectedVersion: 3, action: "CORRECT_POINTS", value: 12, reason: "revisión" })
})
test("variación propuesta conserva la configuración fijada para revisión", () => {
  const levels = emptyLevels().map((row, index) => ({ level: row.level, targetValue: index + 1, totalPoints: index * 10 }))
  const result = sourceForm({ puntos: 30, kind: "LEVELLED", scope: "SEASONAL", targetValue: null, levels })
  assert.equal(result.kind, "LEVELLED")
  assert.equal(result.scope, "SEASONAL")
  assert.deepEqual(result.levels.map(row => row.targetValue), ["1", "2", "3", "4"])
  assert.deepEqual(result.levels.map(row => row.totalPoints), ["0", "10", "20", "30"])
})
test("genera UUID v4 con getRandomValues sin depender de randomUUID", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "crypto")
  let calls = 0
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues(bytes) { calls++; bytes.fill(255); return bytes } } })
  try {
    assert.equal(operationUUID(), "ffffffff-ffff-4fff-bfff-ffffffffffff")
    assert.match(operationUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(calls, 2)
  } finally {
    if (previous) Object.defineProperty(globalThis, "crypto", previous)
    else delete globalThis.crypto
  }
})
