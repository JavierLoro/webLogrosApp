import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyUploadError, drainPromises, safeErrorClass } from "./observability"

test("clasifica errores públicos sin conservar mensajes arbitrarios", () => {
  assert.deepEqual(classifyUploadError(503, { error: "La cola de imágenes está completa", cause: "secret" }), { status: 503, category: "capacity_rejected" })
  assert.deepEqual(classifyUploadError(401, { error: "jwt=super-secret" }), { status: 401, category: "http_401" })
  assert.equal(classifyUploadError(202, { job: { id: "any" } }), undefined)
  assert.deepEqual(classifyUploadError(503, { error: "El directorio temporal contiene archivos desconocidos o inválidos" }), { status: 503, category: "temporary_scan_rejected" })
  assert.equal(safeErrorClass(Object.assign(new Error("secret-message"), { name: "TimeoutError" })), "TimeoutError")
  assert.equal(safeErrorClass(Object.assign(new Error("secret-message"), { name: "secretError" })), "unknown")
})

test("drena operaciones añadidas durante la espera y conserva un rechazo sin motivo", async () => {
  const pending = new Set<Promise<void>>()
  let lateFinished = false
  const add = (promise: Promise<void>) => {
    pending.add(promise)
    void promise.then(() => pending.delete(promise), () => pending.delete(promise))
  }
  add(new Promise((_, reject) => setTimeout(() => {
    add(new Promise(resolve => setTimeout(() => { lateFinished = true; resolve() }, 20)))
    reject(undefined)
  }, 5)))
  await assert.rejects(drainPromises(pending), /PENDING_OPERATION_FAILED/)
  assert.equal(lateFinished, true)
  assert.equal(pending.size, 0)
})

test("drena todas las operaciones aunque una falle primero", async () => {
  const pending = new Set<Promise<string>>()
  let finished = 0
  const add = (promise: Promise<string>) => { pending.add(promise); void promise.then(() => { finished++; pending.delete(promise) }, () => { finished++; pending.delete(promise) }) }
  add(Promise.reject(new Error("FIRST")))
  add(new Promise((resolve) => setTimeout(() => resolve("late"), 10)))
  await assert.rejects(drainPromises(pending), /FIRST/)
  assert.equal(finished, 2)
  assert.equal(pending.size, 0)
})
