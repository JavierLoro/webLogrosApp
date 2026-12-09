/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const Module = require("node:module")
require("react/jsx-runtime")

require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, file)
require.extensions[".tsx"] = require.extensions[".ts"]

test("repetir la persona conserva el recorrido; cambiarla limpia la selección anterior", () => {
  const writes = []
  const values = [[{ id: 17, displayName: "Persona", historical: false, archived: false }], "17", [{ id: 9 }], { version: 2 }, "9", "GRANT", "", "", "", "", "", false, 0]
  let index = 0
  const hooks = { useState(initial) { const slot = index++; return [values[slot] ?? initial, value => writes.push([slot, value])] }, useEffect() {}, useRef(value) { return { current: value } } }
  const aliases = { react: hooks, "next/link": { default: () => null }, "@/lib/api": { apiFetch() {}, ApiError: class extends Error {} }, "@/app/components/team/TeamPrimitives": { TeamSurface: () => null }, "./AchievementProgressDisplay": { AchievementProgressDisplay: () => null } }
  const original = Module._load
  Module._load = function (request, parent, main) { return aliases[request] ?? original.call(this, request, parent, main) }
  let Component
  try { Component = require("../src/app/components/logros/AdminAchievementControls.tsx").AdminAchievementControls } finally { Module._load = original }
  const tree = Component({ achievement: { id: 1, kind: "STANDARD", levels: [] }, slug: "equipo", onUpdate() {} })
  function find(node) {
    if (!node || typeof node !== "object") return null
    if (node.type === "select" && node.props.id === "control-person") return node
    for (const child of [node.props?.children].flat(Infinity)) { const found = find(child); if (found) return found }
    return null
  }
  const select = find(tree)
  assert.ok(select)
  select.props.onChange({ target: { value: "17" } })
  assert.deepEqual(writes, [])
  select.props.onChange({ target: { value: "18" } })
  assert.deepEqual(writes.slice(0, 4), [[1, "18"], [4, ""], [2, null], [3, null]])
})
