/* eslint-disable @typescript-eslint/no-require-imports -- Runner nativo con el TypeScript ya instalado. */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)
const { isOldEnough } = require('../src/lib/ageEligibility.ts')
const { apiFetch, ApiError } = require('../src/lib/api.ts')

test('cumpleaños exacto, víspera y límites de calendario UTC', () => {
  const now = new Date('2026-03-01T00:00:00Z')
  assert.ok(isOldEnough('2010-03-01', now), 'exacto')
  assert.ok(!isOldEnough('2010-03-02', now), 'víspera')
  for (const value of ['', 'not-a-date', '2010-02-30', '2027-01-01', '2010-13-01']) assert.ok(!isOldEnough(value, now), 'inválida o futura')
})
test('29 febrero: años bisiestos y siglo no bisiesto', () => {
  assert.ok(!isOldEnough('2008-02-29', new Date('2024-02-28T23:59:59Z')), 'víspera bisiesto')
  assert.ok(isOldEnough('2008-02-29', new Date('2024-02-29T00:00:00Z')), 'cumpleaños bisiesto')
  assert.ok(!isOldEnough('2084-02-29', new Date('2100-02-28T23:59:59Z')), 'víspera siglo')
  assert.ok(isOldEnough('2084-02-29', new Date('2100-03-01T00:00:00Z')), 'cumpleaños siglo')
})
test('AGE_CHECK_REQUIRED elimina permisos cacheados y avisa incluso sin storage', async () => {
  const oldFetch = global.fetch
  const oldWindow = global.window
  const oldStorage = global.localStorage
  const events = []
  const removed = []
  global.window = { dispatchEvent: event => events.push(event.type) }
  global.localStorage = { removeItem: key => removed.push(key) }
  global.fetch = async () => new Response(JSON.stringify({ error: 'Completa la comprobación', code: 'AGE_CHECK_REQUIRED' }), { status: 403 })
  try {
    const rejected = error => error instanceof ApiError && error.status === 403 && error.code === 'AGE_CHECK_REQUIRED'
    await assert.rejects(apiFetch('/api/private'), rejected)
    assert.deepEqual(removed, ['teams', 'isSuperAdmin'])
    assert.deepEqual(events, ['auth-change'])
    global.localStorage = { removeItem: () => { throw Error('blocked') } }
    await assert.rejects(apiFetch('/api/private'), rejected)
    assert.equal(events.length, 2)
  } finally { global.fetch = oldFetch; global.window = oldWindow; global.localStorage = oldStorage }
})
