/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { selectedSport } = require("../src/app/components/onboarding/sportSelection.ts")

test("solo admite identificadores de deportes presentes en el catálogo cargado", () => {
  const sports = [{ id: "ultimate", nombre: "Ultimate" }, { id: "futbol", nombre: "Fútbol" }]
  assert.equal(selectedSport("ultimate", sports), "ultimate")
  assert.equal(selectedSport("futbol", sports), "futbol")
  assert.equal(selectedSport("", sports), null)
  assert.equal(selectedSport("3", sports), null)
  assert.equal(selectedSport(3, sports), null)
  assert.equal(selectedSport("ultimate", null), null)
  assert.equal(selectedSport("ultimate", []), null)
})
