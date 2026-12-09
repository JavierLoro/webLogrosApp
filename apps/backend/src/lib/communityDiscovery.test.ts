import { strict as assert } from "node:assert"
import { test } from "node:test"
import { discoveryQuery } from "./communityDiscovery"

test("los filtros limitan entradas y rechazan combinaciones ambiguas", () => {
  assert.equal(discoveryQuery.safeParse({}).success, true)
  for (const input of [{ limit: "0" }, { limit: "51" }, { offset: "1.5" }, { sport: ["general", "futbol"] }, { category: ["a", "a"] }, { category: ["a", "b", "c", "d", "e", "f"] }, { kind: "OTHER" }, { kind: ["STANDARD", "LEVELLED"] }, { q: " " }, { extra: "x" }]) {
    assert.equal(discoveryQuery.safeParse(input).success, false)
  }
  assert.equal(discoveryQuery.safeParse({ sport: ["futbol", "baloncesto"], category: ["a", "b"], order: "popular" }).success, true)
  for (const kind of ["STANDARD", "PROGRESSIVE", "LEVELLED"]) assert.equal(discoveryQuery.safeParse({ kind }).success, true)
})

test("el filtro permite combinar las nuevas categorías sin saltarse el límite de cinco", () => {
  assert.equal(discoveryQuery.safeParse({
    category: ["comunidad", "crecimiento-equipo", "participacion", "competicion", "constancia"],
  }).success, true)
  assert.equal(discoveryQuery.safeParse({
    category: ["comunidad", "crecimiento-equipo", "participacion", "competicion", "constancia", "tecnica"],
  }).success, false)
})
