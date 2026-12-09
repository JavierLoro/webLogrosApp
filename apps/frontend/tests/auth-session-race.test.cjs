/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const Module = require("node:module")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)

test("una respuesta antigua no restaura la cuenta anterior tras un cambio de sesión", async () => {
  const listeners = new Map(), pending = [], writes = []
  let index = 0, cleanup
  const previousWindow = global.window
  global.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) }
  const hooks = { useState(value) { const slot = index++; return [value, next => writes.push([slot, next])] }, useEffect(effect) { cleanup = effect() } }
  const original = Module._load
  Module._load = function (request, parent, main) {
    if (request === "react") return hooks
    if (request === "@/lib/authSession") return { getAuthSession: () => new Promise(resolve => pending.push(resolve)) }
    return original.call(this, request, parent, main)
  }
  try {
    const { useAuthSession } = require("../src/hooks/useAuthSession.ts")
    useAuthSession()
    listeners.get("auth-change")()
    assert.equal(pending.length, 2)
    pending[1]({ teams: [{ role: "PLAYER" }] })
    await new Promise(resolve => setImmediate(resolve))
    pending[0]({ teams: [{ role: "TEAM_ADMIN" }] })
    await new Promise(resolve => setImmediate(resolve))
    const sessions = writes.filter(([slot, value]) => slot === 0 && value !== null).map(([, value]) => value.teams[0].role)
    assert.deepEqual(sessions, ["PLAYER"])
    assert.ok(writes.some(([slot, value]) => slot === 1 && value === true))
  } finally { Module._load = original; cleanup?.(); global.window = previousWindow }
})
