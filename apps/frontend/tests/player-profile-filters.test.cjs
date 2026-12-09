/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { filterProfileAchievements, pageCount, profileFilterQuery, profilePage, updateProfileQuery } = require("../src/app/components/players/playerProfileFilters.ts")

const achievement = (overrides = {}) => ({ id: 1, nombre: "Carrera urbana", categoria: "Reto", kind: "STANDARD", earnedByPlayer: false, progress: null, ...overrides })

test("STANDARD sin progreso se considera NOT_STARTED", () => {
  assert.equal(filterProfileAchievements([achievement()], { q: "", status: "NOT_STARTED", kind: "all", category: "all" }).length, 1)
})

test("LEVELLED puede estar conseguido y seguir IN_PROGRESS", () => {
  const item = achievement({ kind: "LEVELLED", earnedByPlayer: true, progress: { status: "IN_PROGRESS" } })
  assert.equal(filterProfileAchievements([item], { q: "", status: "earned", kind: "all", category: "all" }).length, 1)
  assert.equal(filterProfileAchievements([item], { q: "", status: "IN_PROGRESS", kind: "LEVELLED", category: "all" }).length, 1)
})

test("combina búsqueda, categoría y tipo", () => {
  const items = [achievement({ nombre: "Carrera nocturna" }), achievement({ id: 2, nombre: "Carrera urbana", kind: "PROGRESSIVE" })]
  assert.equal(filterProfileAchievements(items, { q: "noct", status: "all", kind: "STANDARD", category: "Reto" }).length, 1)
})

test("valores desconocidos no vacían artificialmente el catálogo", () => {
  assert.equal(filterProfileAchievements([achievement()], { q: "", status: "UNKNOWN", kind: "UNKNOWN", category: "all" }).length, 1)
})

test("paginación limita la página al último índice", () => {
  assert.deepEqual(pageCount(41, 99), { page: 2, max: 2 })
  assert.deepEqual(pageCount(0, 3), { page: 0, max: 0 })
})

test("query canónica omite defaults y reinicia página al cambiar filtros", () => {
  assert.equal(profileFilterQuery({ q: "  urbano ", status: "all", kind: "all", category: "Reto" }, 0), "q=urbano&category=Reto")
  assert.equal(profileFilterQuery({ q: "urbano", status: "IN_PROGRESS", kind: "STANDARD", category: "Reto" }, 0), "q=urbano&status=IN_PROGRESS&kind=STANDARD&category=Reto")
})

test("un contador histórico no disponible no se presenta como sin empezar", () => {
  const item = achievement({ kind: "PROGRESSIVE", progressAvailable: false, progress: null })
  assert.equal(filterProfileAchievements([item], { status: "NOT_STARTED" }).length, 0)
})

test("la URL usada por la vista conserva temporada y pestaña y reinicia los filtros paginados", () => {
  const query = new URLSearchParams(updateProfileQuery("tab=logros&seasonId=12&page=8&kind=STANDARD", { q: " carrera " }))
  assert.equal(query.get("tab"), "logros")
  assert.equal(query.get("seasonId"), "12")
  assert.equal(query.get("kind"), "STANDARD")
  assert.equal(query.get("q"), "carrera")
  assert.equal(query.has("page"), false)
  assert.equal(new URLSearchParams(updateProfileQuery(query.toString(), { page: "2" })).get("page"), "2")
  assert.equal(new URLSearchParams(updateProfileQuery("tab=actividad&seasonId=12&page=3", { seasonId: "14" })).has("page"), false)
})

test("páginas inválidas o fuera del límite de la API vuelven al inicio", () => {
  for (const raw of ["-1", "1.5", "1e2", "Infinity", "NaN", "107374183", "9007199254740993"]) assert.equal(profilePage(raw), 0)
  assert.equal(profilePage("2"), 2)
  assert.equal(profilePage(null), 0)
})
