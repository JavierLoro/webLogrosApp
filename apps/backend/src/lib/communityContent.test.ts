import { strict as assert } from "node:assert"
import { test } from "node:test"
import { communityContentHash } from "./communityContent"

test("la huella conserva el valor exacto y el orden de criterios", () => {
  const a = { nombre: "Constancia", descripcion: "Detalle", criterios: ["A", "B"] }
  assert.equal(communityContentHash("NOMBRE", a), communityContentHash("NOMBRE", { ...a }))
  assert.notEqual(communityContentHash("NOMBRE", a), communityContentHash("NOMBRE", { ...a, nombre: "constancia" }))
  assert.notEqual(communityContentHash("CRITERIOS", a), communityContentHash("CRITERIOS", { ...a, criterios: ["B", "A"] }))
})
