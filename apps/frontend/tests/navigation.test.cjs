/* eslint-disable @typescript-eslint/no-require-imports -- runner CJS nativo sin dependencias nuevas. */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, f)
const { navigationActive, closeNavigationOnEscape } = require('../src/app/components/team/navigation.ts')

test('active routes respect exact matching and path boundaries', () => {
  assert.equal(navigationActive('/equipo', '/equipo', true), true)
  assert.equal(navigationActive('/equipo/logros', '/equipo', true), false)
  assert.equal(navigationActive('/equipo/logros/42', '/equipo/logros'), true)
  assert.equal(navigationActive('/equipo/logros-extra', '/equipo/logros'), false)
})

test('Escape closes only an open, unhandled disclosure and returns focus', () => {
  let closed = 0, focused = 0, prevented = 0, stopped = 0
  const event = { key: 'Escape', defaultPrevented: false, preventDefault: () => prevented++, stopPropagation: () => stopped++ }
  const trigger = { current: { focus: () => focused++ } }
  const close = () => closed++
  closeNavigationOnEscape(event, false, close, trigger)
  closeNavigationOnEscape({ ...event, defaultPrevented: true }, true, close, trigger)
  closeNavigationOnEscape({ ...event, key: 'Enter' }, true, close, trigger)
  assert.deepEqual([closed, focused, prevented, stopped], [0, 0, 0, 0])
  closeNavigationOnEscape(event, true, close, trigger)
  assert.deepEqual([closed, focused, prevented, stopped], [1, 1, 1, 1])
  closeNavigationOnEscape(event, true, close, { current: null })
  assert.deepEqual([closed, focused], [2, 1])
})
