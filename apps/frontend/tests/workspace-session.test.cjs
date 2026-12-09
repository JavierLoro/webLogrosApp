/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const Module = require("node:module")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, file)
require.extensions[".tsx"] = require.extensions[".ts"]

function loadGate(pathname, sessionPromiseOrFactory) {
  const listeners = new Map(), writes = [], effects = []
  let hookIndex = 0
  const state = []
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) }
  global.document = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), visibilityState: "visible" }
  const hooks = {
    useState(value) { const slot = hookIndex++; if (!(slot in state)) state[slot] = value; return [state[slot], next => { state[slot] = typeof next === "function" ? next(state[slot]) : next; writes.push([slot, state[slot]]) }] },
    useEffect(effect) { effects.push(effect); return undefined },
    useCallback(fn) { return fn },
    useRef(value) { const slot = hookIndex++; if (!(slot in state)) state[slot] = { current: value }; return state[slot] },
    useContext(context) { return context.defaultValue },
    createContext(defaultValue) { return { defaultValue, Provider: props => ({ type: "provider", value: props.value, children: props.children }) } },
  }
  const original = Module._load
  Module._load = function (request, parent, main) {
    if (request === "react") return hooks
    if (request === "react/jsx-runtime") { const render = (type, props) => typeof type === "function" ? type(props) : ({ type, ...props }); return { jsx: render, jsxs: render, Fragment: "fragment" } }
    if (request === "next/navigation") return { usePathname: () => pathname, useRouter: () => ({ replace() {} }) }
    if (request === "@/lib/authSession") return { getAuthSession: () => typeof sessionPromiseOrFactory === "function" ? sessionPromiseOrFactory() : sessionPromiseOrFactory, authDestination: () => "/equipos", clearAuthCache() {}, logoutAuthSession: async () => {} }
    if (request === "@/app/components/media/MediaProvider") return { AccountMediaProvider: ({ children }) => children }
    if (request === "@/app/components/Header") return () => null
    if (request === "@/lib/authEvents") return { startAuthSync() {} }
    if (request === "@/lib/browserStorage") return { clearStoredMedia() {} }
    if (request === "@/lib/api") return { ApiError: class ApiError extends Error {} }
    return original.call(this, request, parent, main)
  }
  delete require.cache[require.resolve("../src/app/components/auth/SessionEligibilityGate.tsx")]
  const gate = require("../src/app/components/auth/SessionEligibilityGate.tsx")
  hookIndex = 0
  const output = gate.SessionEligibilityGate({ children: { type: "child" } })
  const cleanups = effects.map(effect => effect()).filter(Boolean)
  return { output, listeners, writes, effects, cleanup() { cleanups.forEach(cleanup => cleanup()); Module._load = original; global.window = previousWindow; if (previousDocument === undefined) delete global.document; else global.document = previousDocument } }
}

test("workspace mantiene el frame durante una comprobación pendiente", async () => {
  let resolve
  const loaded = loadGate("/equipos/halcones", new Promise(done => { resolve = done }))
  await Promise.resolve()
  assert.equal(loaded.output.type, "provider")
  assert.equal(loaded.output.value.status, "loading")
  assert.equal(loaded.output.type, "provider")
  const children = Array.isArray(loaded.output.children) ? loaded.output.children : [loaded.output.children]
  assert.ok(children.some(child => child?.type === "child"))
  loaded.cleanup(); resolve({ ageCheckRequired: false, identitySetupRequired: false, teams: [] })
})

test("fuera del workspace la comprobación pendiente no monta los hijos", () => {
  const loaded = loadGate("/perfil", new Promise(() => {}))
  assert.equal(loaded.output.type, "main")
  loaded.cleanup()
})

test("auth-change invalida sesión y aumenta revisión", () => {
  const loaded = loadGate("/equipos/halcones", Promise.resolve({ ageCheckRequired: false, identitySetupRequired: false, teams: [] }))
  loaded.listeners.get("auth-change")()
  assert.ok(loaded.writes.some(([slot, value]) => slot === 1 && value === null))
  assert.ok(loaded.writes.some(([slot, value]) => slot === 2 && value === 1))
  loaded.cleanup()
})

test("una respuesta de sesión antigua no restaura la cuenta anterior", async () => {
  const pending = []
  const loaded = loadGate("/equipos/halcones", () => new Promise(resolve => pending.push(resolve)))
  await Promise.resolve()
  loaded.listeners.get("auth-change")()
  assert.equal(pending.length, 2)
  pending[1]({ ageCheckRequired: false, identitySetupRequired: false, teams: [{ slug: "lobos" }] })
  await Promise.resolve()
  pending[0]({ ageCheckRequired: false, identitySetupRequired: false, teams: [{ slug: "halcones" }] })
  await Promise.resolve()
  const sessions = loaded.writes.filter(([slot]) => slot === 1).map(([, value]) => value?.teams?.[0]?.slug ?? null)
  assert.deepEqual(sessions, [null, "lobos"])
  loaded.cleanup()
})
