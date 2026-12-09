import assert from "node:assert/strict"
import { test } from "node:test"
import { activeLevelGrants, additionalLevelPoints, effectiveRouteCredit } from "./levelPoints"

test("crédito legado y correcciones solo afectan al recorrido indicado", () => {
  assert.equal(additionalLevelPoints(200, effectiveRouteCredit(100, [])), 100)
  assert.equal(additionalLevelPoints(100, effectiveRouteCredit(0, [50])), 50)
  assert.equal(additionalLevelPoints(50, effectiveRouteCredit(100, [])), 0)
  assert.equal(effectiveRouteCredit(100, [-100, 150]), 150)
  assert.throws(() => effectiveRouteCredit(0, [-1]), RangeError)
  assert.throws(() => additionalLevelPoints(1, -1), RangeError)
})

test("revocar niveles conserva solo concesiones reales inferiores", () => {
  const grants = [{ action: "GRANT", level: "BRONZE" as const, pointsDelta: 50 }, { action: "GRANT", level: "SILVER" as const, pointsDelta: 50 }, { action: "GRANT", level: "GOLD" as const, pointsDelta: 100 }]
  assert.deepEqual(activeLevelGrants([...grants, { action: "REVOKE", level: "GOLD", pointsDelta: -100 }]).map(grant => grant.level), ["BRONZE", "SILVER"])
  assert.deepEqual(activeLevelGrants([{ action: "GRANT", level: "GOLD", pointsDelta: 200 }, { action: "REVOKE", level: "GOLD", pointsDelta: -200 }]), [])
})
