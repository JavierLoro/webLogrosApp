/* eslint-disable @typescript-eslint/no-require-imports */
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)

class Events { constructor() { this.listeners = new Map() } addEventListener(type, fn) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list) } removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== fn)) } dispatchEvent(event) { for (const fn of this.listeners.get(event.type) ?? []) fn(event); return true } }
class Storage { constructor() { this.data = {} } getItem(key) { return this.data[key] ?? null } setItem(key, value) { this.data[key] = String(value); this[key] = String(value) } removeItem(key) { delete this.data[key]; delete this[key] } key(index) { return Object.keys(this.data)[index] ?? null } get length() { return Object.keys(this.data).length } }
let storage, windowObject, channels
beforeEach(() => { storage = new Storage(); windowObject = new Events(); windowObject.CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail } }; channels = []; global.localStorage = storage; global.window = windowObject; global.BroadcastChannel = class { constructor(name) { this.name = name; this.onmessage = null; this.closed = false; channels.push(this) } postMessage(message) { this.lastMessage = message } close() { this.closed = true } } })
afterEach(() => { delete global.localStorage; delete global.window; delete global.BroadcastChannel })
const { startAuthSync } = require('../src/lib/authEvents.ts')
const { pruneStoredMedia, clearStoredMedia } = require('../src/lib/browserStorage.ts')

test('auth sync clears legacy cache, posts exact session marker and remote events do not echo', () => { storage.setItem('teams', 'old'); storage.setItem('isSuperAdmin', 'true'); const cleanup = startAuthSync(); assert.equal(storage.getItem('teams'), null); assert.equal(storage.getItem('isSuperAdmin'), null); window.dispatchEvent(new window.CustomEvent('auth-change', { detail: { kind: 'session-changed' } })); assert.deepEqual(channels[0].lastMessage, { type: 'session-changed' }); channels[0].onmessage({ data: { type: 'session-changed' } }); assert.equal(channels[0].lastMessage.type, 'session-changed'); cleanup(); assert.equal(channels[0].closed, true) })
test('profile updates do not clear persisted media', () => { storage.setItem('lockerboard-media:7:halcones', JSON.stringify([{ kind: 'logo', id: '1', savedAt: Date.now() }])); const cleanup = startAuthSync(); window.dispatchEvent(new window.CustomEvent('auth-change', { detail: { kind: 'profile-updated', userId: 7 } })); assert.ok(storage.getItem('lockerboard-media:7:halcones')); cleanup() })
test('broadcast construction failure is nonfatal and cleanup remains callable', () => { global.BroadcastChannel = class { constructor() { throw new Error('blocked') } }; const cleanup = startAuthSync(); assert.doesNotThrow(cleanup) })
test('pruning removes malformed, expired, empty and foreign identity rows', () => { const now = Date.now(); storage.setItem('lockerboard-media:7:halcones', JSON.stringify([{ kind: 'logo', id: '1', savedAt: now - 86_400_001 }])); storage.setItem('lockerboard-media:8:halcones', JSON.stringify([{ kind: 'logo', id: '2', savedAt: now }])); storage.setItem('lockerboard-media:7:empty', '[]'); storage.setItem('lockerboard-media:7:bad', '{'); pruneStoredMedia(7); assert.equal(storage.getItem('lockerboard-media:7:halcones'), null); assert.equal(storage.getItem('lockerboard-media:8:halcones'), null); assert.equal(storage.getItem('lockerboard-media:7:empty'), null); assert.equal(storage.getItem('lockerboard-media:7:bad'), null) })
test('clearStoredMedia tolerates blocked storage', () => { global.localStorage = { getItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') } }; assert.doesNotThrow(clearStoredMedia) })
test('session sync removes all media keys without a mounted provider', () => { storage.setItem('lockerboard-media:7:halcones', '[]'); storage.setItem('lockerboard-media:9:otro', '[]'); const cleanup = startAuthSync(); window.dispatchEvent(new window.CustomEvent('auth-change', { detail: { kind: 'session-changed' } })); assert.equal(storage.length, 0); cleanup() })

test('remote invalidation clears references without echo; cleanup detaches listener', () => {
  const cleanup = startAuthSync(); let sends = 0
  channels[0].postMessage = () => { sends++ }
  storage.setItem('lockerboard-media:7:halcones', '[{"kind":"logo","id":"1","savedAt":1}]')
  channels[0].onmessage({ data: { type: 'session-changed' } })
  assert.equal(storage.length, 0); assert.equal(sends, 0)
  window.dispatchEvent(new Event('auth-change')); assert.equal(sends, 1)
  cleanup(); window.dispatchEvent(new Event('auth-change')); assert.equal(sends, 1)
})

test('24 hour boundary is exact and unrelated storage is preserved', () => {
  const realNow = Date.now, now = realNow(); Date.now = () => now
  try {
    storage.setItem('unrelated', 'keep')
    storage.setItem('lockerboard-media:7:a', JSON.stringify([{ kind: 'logo', id: '1', savedAt: now - 86_400_000 }]))
    storage.setItem('lockerboard-media:7:b', JSON.stringify([{ kind: 'logo', id: '2', savedAt: now - 86_400_000 + 1 }]))
    pruneStoredMedia(7)
    assert.equal(storage.getItem('lockerboard-media:7:a'), null)
    assert.equal(JSON.parse(storage.getItem('lockerboard-media:7:b'))[0].id, '2')
    clearStoredMedia(); assert.equal(storage.getItem('unrelated'), 'keep')
  } finally { Date.now = realNow }
})
