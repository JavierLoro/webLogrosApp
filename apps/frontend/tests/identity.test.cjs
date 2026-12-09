/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")

// Carga la función real desde el módulo fuente, quitando solo la sintaxis TS/imports.
const source = fs.readFileSync(new URL("../src/lib/authSession.ts", `file://${__dirname}/`), "utf8")
const match = source.match(/export function authDestination\(session: LoginResponse\): string \{([\s\S]*?)\n\}/)
assert.ok(match, "authDestination debe existir en authSession.ts")
const authDestination = vm.runInNewContext(`(function authDestination(session) {${match[1]}\n})`)

test("prioriza el control de edad sobre identidad y equipos", () => {
  assert.equal(authDestination({ ageCheckRequired: true, identitySetupRequired: true, teams: [{ slug: "halcones" }] }), "/age-check")
})

test("prioriza completar identidad antes del destino de equipos", () => {
  assert.equal(authDestination({ ageCheckRequired: false, identitySetupRequired: true, teams: [{ slug: "halcones" }] }), "/perfil")
})

test("un equipo dirige al tenant y cero o varios al selector", () => {
  assert.equal(authDestination({ ageCheckRequired: false, identitySetupRequired: false, teams: [{ slug: "halcones" }] }), "/equipos/halcones")
  assert.equal(authDestination({ ageCheckRequired: false, identitySetupRequired: false, teams: [] }), "/equipos")
  assert.equal(authDestination({ ageCheckRequired: false, identitySetupRequired: false, teams: [{ slug: "halcones" }, { slug: "lobos" }] }), "/equipos")
})

test("flags ausentes cierran el acceso hasta completar ambos controles", () => {
  assert.equal(authDestination({ teams: [{ slug: "halcones" }] }), "/age-check")
  assert.equal(authDestination({ ageCheckRequired: false, teams: [{ slug: "halcones" }] }), "/perfil")
})
