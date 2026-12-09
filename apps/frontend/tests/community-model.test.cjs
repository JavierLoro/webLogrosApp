/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { classificationValid, discoveryQuery, publicationAllowed, currentTeamState, teamSelectionUrl, verifiedTeamContext } = require("../src/app/(workspace)/comunidad/model.ts")

test("clasificación exige categorías y deporte o General exclusivo", () => {
  assert.equal(classificationValid({ isGeneral: true, sportIds: [], categoryIds: ["equipo"] }), true)
  assert.equal(classificationValid({ isGeneral: true, sportIds: ["futbol"], categoryIds: ["equipo"] }), false)
  assert.equal(classificationValid({ isGeneral: false, sportIds: ["ultimate"], categoryIds: ["equipo"] }), true)
  assert.equal(classificationValid({ isGeneral: false, sportIds: [], categoryIds: ["equipo"] }), false)
  assert.equal(classificationValid({ isGeneral: false, sportIds: ["ultimate"], categoryIds: ["equipo", "equipo"] }), false)
  assert.equal(classificationValid({ isGeneral: false, sportIds: ["a", "b", "c", "d", "e"], categoryIds: ["equipo"] }), false)
})
test("consulta conserva filtros múltiples y codifica el equipo", () => {
  const query = new URLSearchParams(discoveryQuery({ team: "equipo especial", q: " pase ", sports: ["futbol", "ultimate"], categories: ["equipo", "juego"], order: "recent", offset: 20 }))
  assert.equal(query.get("team"), "equipo especial")
  assert.equal(query.get("q"), "pase")
  assert.deepEqual(query.getAll("sport"), ["futbol", "ultimate"])
  assert.deepEqual(query.getAll("category"), ["equipo", "juego"])
  assert.equal(query.get("offset"), "20")
  assert.equal(query.has("kind"), false)
  const filtered = new URLSearchParams(discoveryQuery({ q: "", sports: [], categories: [], kind: "LEVELLED", order: "relevant", offset: 0 }))
  assert.equal(filtered.get("kind"), "LEVELLED")
})
test("jugador propone un secreto; administrador confirma antes de publicarlo", () => {
  const valid = { isGeneral: true, sportIds: [], categoryIds: ["equipo"] }
  assert.equal(publicationAllowed(valid, true, true, "PLAYER", false), true)
  assert.equal(publicationAllowed(valid, true, true, "TEAM_ADMIN", false), false)
  assert.equal(publicationAllowed(valid, true, true, "TEAM_ADMIN", true), true)
  assert.equal(publicationAllowed(valid, false, true, "PLAYER", false), false)
})
test("al cambiar cuenta o rol no se reutiliza contexto del mismo equipo", () => {
  const admin = { teams: [{ slug: "lobos", role: "TEAM_ADMIN" }] }
  const player = { teams: [{ slug: "lobos", role: "PLAYER" }] }
  const context = { me: { id: 1, role: "TEAM_ADMIN" } }
  const previous = { slug: "lobos", session: admin, value: context }
  assert.equal(currentTeamState(previous, "lobos", player, false), null)
  assert.equal(currentTeamState(previous, "lobos", admin, true), null)
  assert.equal(verifiedTeamContext(2, context, "PLAYER"), false)
  assert.equal(verifiedTeamContext(1, context, "PLAYER"), false)
  assert.equal(verifiedTeamContext(1, context, "TEAM_ADMIN"), true)
})
test("quitar equipo conserva otros parámetros y permite reanudar sin contexto", () => {
  assert.equal(teamSelectionUrl('/comunidad', 'team=lobos', ''), '/comunidad')
  assert.equal(teamSelectionUrl('/comunidad/9', 'team=lobos&otro=1', ''), '/comunidad/9?otro=1')
  assert.equal(teamSelectionUrl('/comunidad', 'otro=1', 'equipo nuevo'), '/comunidad?otro=1&team=equipo+nuevo')
})
