/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const ts = require("typescript")

const source = ts.transpileModule(fs.readFileSync(require.resolve("../src/instrumentation-client.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const detail = { devtools: { trackGroup: "Server Components \u269b" } }

function load(env) {
  const calls = [], result = { entryType: "measure" }
  const performance = {
    measure(...args) {
      assert.equal(this, performance)
      if (args[1]?.end < 0) throw new TypeError("negative time stamp")
      calls.push(args)
      return result
    },
  }
  const original = performance.measure
  vm.runInNewContext(source, { process: { env: { NODE_ENV: env } }, performance })
  return { performance, original, calls, result }
}

test("dev: omite solo tiempos negativos de React Server Components", () => {
  const { performance, calls, result } = load("development")
  for (const end of [-Infinity, -10]) {
    assert.equal(performance.measure("\u200bParallelRouteDefault", { start: 0, end, detail }), undefined)
  }
  assert.equal(calls.length, 0)
  const valid = { start: 0, end: 10, detail }
  assert.equal(performance.measure("\u200bPage", valid), result)
  assert.equal(calls[0][1], valid)
  assert.equal(performance.measure("named-marks", "start", "end"), result)
  assert.deepEqual(calls[1], ["named-marks", "start", "end"])
  assert.equal(performance.measure("default-options"), result)
})

test("dev: mantiene visibles los errores de mediciones ajenas", () => {
  const { performance } = load("development")
  assert.throws(() => performance.measure("app", { start: 0, end: -1, detail }), /negative time stamp/)
  assert.throws(() => performance.measure("\u200bPage", { start: 0, end: -1 }), /negative time stamp/)
})

test("producción: conserva la API original sin parche", () => {
  const { performance, original } = load("production")
  assert.equal(performance.measure, original)
  assert.throws(() => performance.measure("\u200bParallelRouteDefault", { start: 0, end: -1, detail }), /negative time stamp/)
})
