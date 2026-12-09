/* eslint-disable @typescript-eslint/no-require-imports -- Loader CJS del runner nativo, sin dependencias nuevas. */
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

// El proyecto ya trae TypeScript; este loader permite probar sus módulos puros sin otro runner.
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)
const { apiFetch, ApiError } = require('../src/lib/api.ts')
const { MediaStore } = require('../src/lib/mediaStore.ts')
const { validateImage, readStoredMedia, mediaStatus, teamAvatarStatus, mediaEndpoint, mediaHref, mediaKey, mediaJobEndpoint } = require('../src/lib/media.ts')
const { avatarHeader, cropGeometry } = require('../src/lib/avatarCrop.ts')
const { sameIdentityUpdate } = require('../src/lib/authEvents.ts')
const { draftFields, prepareAchievementSubmission } = require('../src/app/(workspace)/equipos/[slug]/logros/nuevo/formModel.ts')
const originalFetch = global.fetch
const stores = []
const resource = { kind: 'borradores', id: '11111111-1111-4111-8111-111111111111' }
const state = (overrides = {}) => ({ imageReady: false, imageVersion: null, busy: false, job: null, ...overrides })
const job = (overrides = {}) => ({ id: '22222222-2222-4222-8222-222222222222', status: 'QUEUED', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: null, failureCode: null, cancelRequested: false, ...overrides })
const response = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
function store(manageLogos = false) { const value = new MediaStore('halcones', 7, manageLogos); stores.push(value); value.start(); return value }
beforeEach(() => {
  const memory = {}
  global.localStorage = new Proxy({ getItem: key => memory[key] ?? null, setItem: (key, value) => { memory[key] = value }, removeItem: key => { delete memory[key] } }, { ownKeys: () => Object.keys(memory), getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }) })
})
afterEach(() => { stores.splice(0).forEach(value => value.stop()); global.fetch = originalFetch; delete global.localStorage })

test('expiry removes persisted recovery without canceling or losing the live process', () => {
  const realNow = Date.now, realInterval = global.setInterval
  let now = realNow(), tick
  Date.now = () => now; global.setInterval = callback => { tick = callback; return undefined }
  try {
    const value = store(); value.track(resource)
    value.patch(resource, { state: state({ busy: true, job: job() }), error: 'No consultar durante esta prueba' })
    let calls = 0; global.fetch = async () => { calls++; return response({}) }
    now += 86_400_000; tick()
    assert.equal(localStorage.getItem(value.storageKey), null)
    assert.equal(value.entries[mediaKey(resource)].state.job.status, 'QUEUED')
    assert.equal(value.invalidated, false); assert.equal(calls, 0)
  } finally { Date.now = realNow; global.setInterval = realInterval }
})

test('tracking persists only the latest ten references', () => {
  const value = store()
  for (let id = 1; id <= 12; id++) value.track({ kind: 'logros', id: String(id) })
  const rows = JSON.parse(localStorage.getItem(value.storageKey))
  assert.deepEqual(rows.map(row => row.id), ['3','4','5','6','7','8','9','10','11','12'])
})

test('apiFetch preserves multipart, JSON, credentials, explicit headers and 204', async () => {
  const calls = []
  global.fetch = async (_path, request) => { calls.push(request); return response(null, 204) }
  const form = new FormData(); form.append('image', new Blob(['image'], { type: 'image/png' }), 'image.png')
  assert.equal(await apiFetch('/api/image', { method: 'POST', body: form }), undefined)
  assert.equal(calls[0].body, form); assert.equal(calls[0].headers.has('Content-Type'), false); assert.equal(calls[0].credentials, 'include')
  await apiFetch('/api/json', { method: 'POST', body: '{}' }); assert.equal(calls[1].headers.get('Content-Type'), 'application/json')
  await apiFetch('/api/text', { body: 'x', headers: { 'Content-Type': 'text/plain' } }); assert.equal(calls[2].headers.get('Content-Type'), 'text/plain')
})
test('apiFetch retains consistent errors without JSON', async () => {
  global.fetch = async () => new Response('unavailable', { status: 503 })
  await assert.rejects(apiFetch('/api'), error => error instanceof ApiError && error.status === 503)
})
test('draft save permits incomplete fields and never sends admin fields for PROPOSAL', () => {
  const values = { nombre: '', descripcion: '', puntos: '', categoria: '', criterios: [''], kind: 'PROGRESSIVE', targetValue: '', scope: 'SEASONAL', isSecret: true }
  assert.deepEqual(draftFields('PLAYER', values), { nombre: '', descripcion: '', criterios: [''] })
  assert.equal(draftFields('TEAM_ADMIN', values).puntos, undefined)
  assert.equal(draftFields('TEAM_ADMIN', values).targetValue, null)
  assert.equal(prepareAchievementSubmission('PLAYER', values).ok, false)
  assert.throws(() => draftFields('TEAM_ADMIN', { ...values, puntos: '-1' }))
  assert.throws(() => draftFields('TEAM_ADMIN', { ...values, targetValue: '1.5' }))
  const final = prepareAchievementSubmission('TEAM_ADMIN', { ...values, nombre: 'Logro', puntos: '0', kind: 'STANDARD' })
  assert.equal(final.ok, true); assert.deepEqual(final.body.criterios, []); assert.equal('categoria' in final.body, false); assert.equal('descripcion' in final.body, false)
})
test('image input and persisted locators validate boundaries and strip unrelated data', () => {
  assert.equal(validateImage({ type: 'image/png', size: 10_000_000 }), null)
  assert.ok(validateImage({ type: 'image/png', size: 10_000_001 })); assert.ok(validateImage({ type: 'image/svg+xml', size: 1 })); assert.ok(validateImage({ type: 'image/jpeg', size: 0 }))
  const savedAt = Date.now()
  assert.deepEqual(readStoredMedia(JSON.stringify([{ ...resource, savedAt, file: 'never', token: 'never' }]), savedAt), [{ ...resource, savedAt }])
  assert.deepEqual(readStoredMedia(JSON.stringify([{ ...resource, savedAt: savedAt - 86_400_001 }]), savedAt), [])
  assert.deepEqual(readStoredMedia('{'), [])
})
test('lost POST reply recovers server job without claiming failure or sending a second upload', async () => {
  let current = state(); let uploads = 0
  global.fetch = async (_path, request = {}) => {
    if (request.method === 'POST') { uploads++; assert.ok(request.body instanceof FormData); current = state({ busy: true, job: job() }); throw new TypeError('network') }
    return response(current)
  }
  const value = store(); await value.upload(resource, new File(['png'], 'x.png', { type: 'image/png' }))
  assert.equal(uploads, 1); assert.equal(value.entries[`borradores/${resource.id}`].state.busy, true); assert.equal(value.entries[`borradores/${resource.id}`].error, undefined)
  const persisted = JSON.parse(localStorage.getItem(value.storageKey)); assert.deepEqual(Object.keys(persisted[0]).sort(), ['id', 'kind', 'savedAt'])
})
test('rejected upload retains its actionable error and the previous READY image', async () => {
  global.fetch = async (_path, request = {}) => request.method === 'POST' ? response({ error: 'Archivo inválido' }, 415) : response(state({ imageReady: true }))
  const value = store(); await value.upload(resource, new File(['bad'], 'x.png', { type: 'image/png' }))
  assert.equal(value.entries[`borradores/${resource.id}`].state.imageReady, true); assert.equal(value.entries[`borradores/${resource.id}`].error, 'Archivo inválido')
})
test('busy foreign work blocks a new upload even with previous image READY and own terminal job', async () => {
  let uploads = 0
  global.fetch = async (_path, request = {}) => { if (request.method === 'POST') uploads++; return response(state({ imageReady: true, busy: true, job: job({ status: 'SUCCEEDED' }) })) }
  await assert.rejects(store().upload(resource, new File(['png'], 'x.png', { type: 'image/png' })), /en curso/); assert.equal(uploads, 0)
})
test('202 cancellation remains pending until server confirms CANCELED', async () => {
  let current = state({ busy: true, job: job() })
  global.fetch = async (_path, request = {}) => {
    if (request.method === 'POST') { current = state({ busy: true, job: job({ cancelRequested: true }) }); return response({ cancellation: 'requested' }, 202) }
    return response(current)
  }
  const value = store(); await value.cancel(resource)
  assert.equal(value.entries[`borradores/${resource.id}`].state.busy, true)
  assert.equal(mediaStatus(value.entries[`borradores/${resource.id}`].state), 'Cancelando…')
  current = state({ job: job({ status: 'CANCELED', cancelRequested: true }) }); await value.refresh(resource)
  assert.equal(mediaStatus(value.entries[`borradores/${resource.id}`].state), 'Cambio cancelado')
})
test('401 clears all persisted locators and media state', async () => {
  const value = store(); value.track(resource)
  global.fetch = async () => response({ error: 'Sesión caducada' }, 401)
  await value.refresh(resource)
  assert.deepEqual(value.entries, {}); assert.equal(localStorage.getItem(value.storageKey), null)
})
test('rehydration discards another identity and checks server before showing state', async () => {
  localStorage.setItem('lockerboard-media:9:halcones', JSON.stringify([{ ...resource, savedAt: Date.now() }]))
  localStorage.setItem('lockerboard-media:7:halcones', JSON.stringify([{ ...resource, savedAt: Date.now() }]))
  let resolve
  global.fetch = () => new Promise(done => { resolve = done })
  const value = store()
  assert.equal(localStorage.getItem('lockerboard-media:9:halcones'), null)
  assert.equal(value.entries[`borradores/${resource.id}`].state, undefined)
  resolve(response(state({ busy: true, job: job() }))); await value.refresh(resource)
  assert.equal(value.entries[`borradores/${resource.id}`].state.busy, true)
})
test('simultaneous reads are deduplicated and simultaneous uploads reserve once', async () => {
  let uploads = 0
  global.fetch = async (_path, request = {}) => { if (request.method === 'POST') { uploads++; return response({ job: job(), cancellation: 'none' }, 202) } return response(state()) }
  const value = store(); const a = value.refresh(resource); const b = value.refresh(resource); assert.equal(a, b); await a
  const file = new File(['png'], 'x.png', { type: 'image/png' })
  const results = await Promise.allSettled([value.upload(resource, file), value.upload(resource, file)])
  assert.equal(uploads, 1); assert.equal(results.filter(result => result.status === 'rejected').length, 1)
})
test('aborting reception without a job remains uncertain and blocks another change', async () => {
  let started
  const receiving = new Promise(resolve => { started = resolve })
  global.fetch = (_path, request = {}) => {
    if (request.method !== 'POST') return Promise.resolve(response(state()))
    started()
    return new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
  }
  const value = store(); const upload = value.upload(resource, new File(['png'], 'x.png', { type: 'image/png' }))
  await receiving; await value.cancel(resource); await upload
  assert.ok(value.entries[`borradores/${resource.id}`].recoveringUntil > Date.now())
  assert.equal(value.entries[`borradores/${resource.id}`].state.job, null)
  await assert.rejects(value.upload(resource, new File(['png'], 'x.png', { type: 'image/png' })), /en curso/)
})
test('late cancellation refreshes successful server result instead of claiming CANCELED', async () => {
  let current = state({ busy: true, job: job() })
  global.fetch = async (_path, request = {}) => {
    if (request.method === 'POST') { current = state({ imageReady: true, job: job({ status: 'SUCCEEDED' }) }); return response({ cancellation: 'too_late' }, 409) }
    return response(current)
  }
  const value = store(); await value.cancel(resource)
  assert.equal(mediaStatus(value.entries[`borradores/${resource.id}`].state), 'Imagen lista')
  assert.equal(value.entries[`borradores/${resource.id}`].error, undefined)
})
test('cancellation service errors remain visible when no intent reached the server', async () => {
  global.fetch = async (_path, request = {}) => request.method === 'POST' ? response({ error: 'Servicio no disponible' }, 503) : response(state({ busy: true, job: job() }))
  const value = store(); await value.cancel(resource)
  assert.equal(value.entries[`borradores/${resource.id}`].error, 'Servicio no disponible')
  assert.equal(value.entries[`borradores/${resource.id}`].state.job.cancelRequested, false)
})
test('foreign active work does not inherit cancellation from an own terminal job', () => {
  assert.equal(mediaStatus(state({ busy: true, imageReady: true, job: job({ status: 'CANCELED', cancelRequested: true }) })), 'Procesando imagen…')
  assert.equal(mediaStatus(state({ busy: true, job: job({ status: 'PROCESSING', cancelRequested: true }) })), 'Cancelando…')
})
test('resource image version changes independently of the current user job', async () => {
  let current = state({ imageReady: true, imageVersion: '2026-10-28T10:00:00.000Z' })
  global.fetch = async () => response(current)
  const value = store(); await value.refresh(resource)
  const first = value.entries[`borradores/${resource.id}`].state.imageVersion
  current = { ...current, imageVersion: '2026-10-28T11:00:00.000Z' }; await value.refresh(resource)
  assert.notEqual(value.entries[`borradores/${resource.id}`].state.imageVersion, first)
  assert.equal(value.entries[`borradores/${resource.id}`].state.job, null)
})
const logo = { kind: 'logo', id: '42' }
test('logo locators use tenant endpoint and admin overview, never achievement image paths', () => {
  assert.equal(mediaEndpoint('halcones', logo), '/api/equipos/halcones/logo')
  assert.equal(mediaHref('halcones', logo), '/equipos/halcones/admin#team-logo')
  const savedAt = Date.now()
  assert.deepEqual(readStoredMedia(JSON.stringify([{ ...logo, savedAt }])), [{ ...logo, savedAt }])
  assert.deepEqual(readStoredMedia(JSON.stringify([{ kind: 'logo', id: '../secret', savedAt }])), [])
})
test('PLAYER drops old logo locators and never requests administrative state', async () => {
  localStorage.setItem('lockerboard-media:7:halcones', JSON.stringify([{ ...logo, savedAt: Date.now() }]))
  let calls = 0
  global.fetch = async () => { calls++; return response({}, 403) }
  const value = store(); await value.refresh(logo)
  assert.equal(calls, 0); assert.equal(value.invalidated, false)
  assert.equal(localStorage.getItem(value.storageKey), null)
})
test('logo upload reuses multipart and cancellation without exposing storage metadata', async () => {
  let current = state(); const requests = []
  global.fetch = async (path, request = {}) => {
    requests.push([path, request.method ?? 'GET'])
    if (path.endsWith('/cancelar')) { current = state({ busy: true, job: job({ cancelRequested: true }) }); return response({ cancellation: 'requested' }, 202) }
    if (request.method === 'POST') { assert.ok(request.body instanceof FormData); current = state({ busy: true, job: job() }); return response({ job: current.job, cancellation: 'none' }, 202) }
    return response(current)
  }
  const value = store(true); await value.upload(logo, new File(['png'], 'logo.png', { type: 'image/png' })); await value.cancel(logo)
  assert.ok(requests.some(([path, method]) => path === '/api/equipos/halcones/logo' && method === 'POST'))
  assert.ok(requests.some(([path]) => path === '/api/equipos/halcones/logo/estado'))
  assert.equal(mediaStatus(value.entries['logo/42'].state), 'Cancelando…')
  assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem(value.storageKey))[0]).sort(), ['id', 'kind', 'savedAt'])
})
test('logo removal is blocked while busy and refreshes to empty after DELETE 204', async () => {
  let current = state({ imageReady: true, imageVersion: 'v1', busy: true, job: job() }); let deletes = 0
  global.fetch = async (_path, request = {}) => {
    if (request.method === 'DELETE') { deletes++; current = state(); return response(null, 204) }
    return response(current)
  }
  const value = store(true)
  await assert.rejects(value.removeLogo(logo), /Termina o cancela/); assert.equal(deletes, 0)
  current = state({ imageReady: true, imageVersion: 'v1' }); await value.removeLogo(logo)
  assert.equal(deletes, 1); assert.equal(value.entries['logo/42'].state.imageReady, false); assert.equal(value.entries['logo/42'].state.imageVersion, null)
  await assert.rejects(value.removeLogo(resource), /Solo se puede/)
})
test('logo state changes notify existing consumers for both new image and removal', async () => {
  const originalWindow = global.window; const events = []
  global.window = { dispatchEvent: event => events.push(event.detail) }
  try {
    let current = state({ imageReady: true, imageVersion: 'v1' })
    global.fetch = async () => response(current)
    const value = store(true); await value.refresh(logo); await value.refresh(logo)
    current = state(); await value.refresh(logo)
    assert.deepEqual(events, [{ slug: 'halcones', ready: true, version: 'v1' }, { slug: 'halcones', ready: false, version: null }])
  } finally { if (originalWindow === undefined) delete global.window; else global.window = originalWindow }
})

test('avatar locators preserve real scope, owner and no private payload', () => {
  const general = { kind: 'avatar', id: '7' }; const team = { kind: 'teamAvatar', id: '7', slug: 'halcones' }
  assert.equal(mediaEndpoint('', general), '/api/usuarios/7/avatar')
  assert.equal(mediaEndpoint('', team), '/api/equipos/halcones/jugadores/7/avatar')
  assert.notEqual(mediaKey(team), mediaKey({ ...team, slug: 'lobos' }))
  assert.equal(mediaJobEndpoint('', general, 'job'), '/api/media/trabajos/job')
  assert.equal(mediaJobEndpoint('', team, 'job'), '/api/equipos/halcones/media/trabajos/job')
  const savedAt = Date.now()
  assert.deepEqual(readStoredMedia(JSON.stringify([{ ...team, savedAt, name: 'private', token: 'private' }])), [{ ...team, savedAt }])
  assert.deepEqual(readStoredMedia(JSON.stringify([{ ...team, slug: '../invalid', savedAt }])), [])
  assert.equal(mediaHref('', general), '/perfil#foto-general')
})
test('avatar global upload survives tenant 403 and can rehydrate from its own locator', async () => {
  const general = { kind: 'avatar', id: '7' }
  let current = state()
  global.fetch = async (path, request = {}) => {
    if (path.startsWith('/api/equipos/')) return response({}, 403)
    if (request.method === 'POST') { current = state({ busy: true, job: job() }); return response({ job: current.job, cancellation: 'none' }, 202) }
    return response(current)
  }
  const account = new MediaStore('', 7); stores.push(account); account.start()
  await account.upload(general, new File(['png'], 'avatar.png', { type: 'image/png' }))
  const tenant = store(); await tenant.refresh(resource)
  assert.equal(tenant.invalidated, true); assert.equal(account.invalidated, false)
  assert.equal(JSON.parse(localStorage.getItem(account.storageKey))[0].kind, 'avatar')
  account.stop()
  const recovered = new MediaStore('', 7); stores.push(recovered); recovered.start(); await recovered.refresh(general)
  assert.equal(recovered.entries['avatar/7'].state.busy, true)
})
test('team-avatar access loss clears only that resource and recovery checks permissions again', async () => {
  const general = { kind: 'avatar', id: '7' }; const team = { kind: 'teamAvatar', id: '7', slug: 'halcones' }
  let allowed = false
  global.fetch = async path => path.includes('/equipos/') && !allowed ? response({}, 403) : response(state({ imageReady: true, imageVersion: 'v1' }))
  const account = new MediaStore('', 7); stores.push(account); account.start(); account.track(general); account.track(team)
  await account.refresh(general); await account.refresh(team)
  assert.equal(account.invalidated, false); assert.equal(account.entries[mediaKey(team)].state, undefined)
  assert.deepEqual(JSON.parse(localStorage.getItem(account.storageKey)).map(row => row.kind), ['avatar'])
  allowed = true; await account.refresh(team)
  assert.equal(account.entries[mediaKey(team)].state.imageReady, true)
})
test('avatar own identity filter and same-user metadata updates retain safe distinction', async () => {
  localStorage.setItem('lockerboard-media:7:', JSON.stringify([{ kind: 'avatar', id: '8', savedAt: Date.now() }]))
  let calls = 0; global.fetch = async () => { calls++; return response(state()) }
  const account = new MediaStore('', 7); stores.push(account); account.start(); await account.refresh({ kind: 'avatar', id: '8' })
  assert.equal(calls, 0)
  assert.equal(sameIdentityUpdate(new CustomEvent('auth-change', { detail: { kind: 'profile-updated', userId: 7 } }), 7), true)
  assert.equal(sameIdentityUpdate(new CustomEvent('auth-change', { detail: { kind: 'profile-updated', userId: 8 } }), 7), false)
  assert.equal(sameIdentityUpdate(new Event('auth-change'), 7), false)
})
test('avatar cancel and removal use global jobs, preserve busy guard and notify real scope', async () => {
  const general = { kind: 'avatar', id: '7' }; const paths = []; let current = state({ busy: true, job: job() })
  global.fetch = async (path, request = {}) => {
    paths.push([path, request.method])
    if (path.endsWith('/cancelar')) { current = state({ busy: true, job: job({ cancelRequested: true }) }); return response({}, 202) }
    if (request.method === 'DELETE') { current = state(); return response(null, 204) }
    return response(current)
  }
  const account = new MediaStore('', 7); stores.push(account); account.start()
  await assert.rejects(account.removeImage(general), /Termina o cancela/)
  await account.cancel(general)
  assert.ok(paths.some(([path]) => path === `/api/media/trabajos/${job().id}/cancelar`))
  current = state({ imageReady: true, imageVersion: 'v1' }); await account.removeImage(general)
  assert.equal(account.entries['avatar/7'].state.imageReady, false)
  assert.ok(paths.some(([path, method]) => path === '/api/usuarios/7/avatar' && method === 'DELETE'))
})

function pngChunk(type, data = Buffer.alloc(0)) {
  const chunk = Buffer.alloc(data.length + 12); chunk.writeUInt32BE(data.length); chunk.write(type, 4); data.copy(chunk, 8); return chunk
}
function pngHeader(width = 800, height = 600, extra = []) {
  const data = Buffer.alloc(13); data.writeUInt32BE(width); data.writeUInt32BE(height, 4)
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', data), ...extra, pngChunk('IEND')])
}
test('avatar headers reject APNG, oversized, malformed and unsupported input before decode', () => {
  assert.deepEqual(avatarHeader(pngHeader()), { width: 800, height: 600, type: 'image/png' })
  assert.throws(() => avatarHeader(pngHeader(800, 600, [pngChunk('acTL', Buffer.alloc(8))])), /animados/)
  assert.throws(() => avatarHeader(pngHeader(6000, 5000)), /24 megapíxeles/)
  assert.throws(() => avatarHeader(pngHeader(0, 600)))
  assert.throws(() => avatarHeader(pngHeader(800, 600, [pngChunk('IHDR', Buffer.alloc(13))])), /válido/)
  assert.throws(() => avatarHeader(pngHeader(800, 600, [pngChunk('IHDR')])), /válido/)
  assert.throws(() => avatarHeader(pngHeader().subarray(0, 30)))
  assert.throws(() => avatarHeader(Buffer.from('<svg/>')))
  assert.throws(() => avatarHeader(Buffer.from('RIFF0000WEBP')))
  const jpeg = Buffer.from([255,216,255,192,0,8,8,2,88,3,32,1,255,218])
  assert.deepEqual(avatarHeader(jpeg), { width: 800, height: 600, type: 'image/jpeg' })
  jpeg.writeUInt16BE(6000, 7); jpeg.writeUInt16BE(5000, 9)
  assert.throws(() => avatarHeader(jpeg), /24 megapíxeles/)
})
test('crop geometry bounds pan and zoom without upscaling the source', () => {
  assert.deepEqual(cropGeometry(800, 600, 1, .5, .5), { sx: 100, sy: 0, side: 600, output: 256 })
  assert.deepEqual(cropGeometry(800, 600, 2, 1, 1), { sx: 500, sy: 300, side: 300, output: 256 })
  assert.deepEqual(cropGeometry(20, 10, 2, -5, 9), { sx: 0, sy: 5, side: 5, output: 5 })
  assert.deepEqual(cropGeometry(1, 1, 8, .5, .5), { sx: 0, sy: 0, side: 1, output: 1 })
  assert.equal(mediaStatus(state({ busy: true, job: job() })), 'Esperando para procesar')
  assert.equal(mediaStatus(state({ busy: true, job: job({ status: 'PUBLISHING' }) })), 'Guardando imagen')
})

test('team avatar fallback status follows shared general state without hiding own work or errors', async () => {
  const general = { kind: 'avatar', id: '7' }
  const team = { kind: 'teamAvatar', id: '7', slug: 'halcones' }
  let generalState = state({ imageReady: true, imageVersion: 'v1' })
  global.fetch = async (path, request = {}) => {
    if (request.method === 'DELETE') { generalState = state(); return response(null, 204) }
    return response(path.startsWith('/api/usuarios/') ? generalState : state())
  }
  const account = new MediaStore('', 7); stores.push(account); account.start()
  await account.refresh(team)
  const status = () => teamAvatarStatus(account.entries[mediaKey(team)].state, false, account.entries[mediaKey(general)]?.state)
  assert.equal(status(), 'Comprobando imagen…')
  await account.refresh(general)
  assert.equal(status(), 'Usando foto general')
  const ready = generalState
  assert.equal(teamAvatarStatus(state({ busy: true, job: job() }), false, ready), 'Esperando para procesar')
  assert.equal(teamAvatarStatus(state(), true, ready), 'Recibiendo imagen…')
  assert.equal(teamAvatarStatus(state({ job: job({ status: 'FAILED' }) }), false, ready), 'No se pudo procesar la imagen')
  assert.equal(teamAvatarStatus(ready, false, ready), 'Imagen lista')
  await account.removeImage(general)
  assert.equal(status(), 'Sin imagen')
})
