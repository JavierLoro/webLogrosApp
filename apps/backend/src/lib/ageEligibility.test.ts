import assert from "node:assert/strict"
import { assertEligibleBirthDate } from "./ageEligibility"

const at = new Date("2026-03-01T00:00:00.000Z")
assert.doesNotThrow(() => assertEligibleBirthDate("2010-03-01", at))
assert.throws(() => assertEligibleBirthDate("2010-03-02", at), /16 años/)
assert.doesNotThrow(() => assertEligibleBirthDate("2008-02-29", new Date("2024-02-29T00:00:00Z")))
assert.throws(() => assertEligibleBirthDate("2012-02-29", new Date("2026-02-28T00:00:00Z")), /16 años/)
assert.throws(() => assertEligibleBirthDate("2084-02-29", new Date("2100-02-28T00:00:00Z")), /16 años/)
assert.doesNotThrow(() => assertEligibleBirthDate("2084-02-29", new Date("2100-03-01T00:00:00Z")))
assert.doesNotThrow(() => assertEligibleBirthDate("2010-02-28", new Date("2026-03-01T00:00:00Z")))
assert.throws(() => assertEligibleBirthDate("2010-02-30", at), /no es válida/)
assert.throws(() => assertEligibleBirthDate("2027-01-01", at), /no es válida/)
