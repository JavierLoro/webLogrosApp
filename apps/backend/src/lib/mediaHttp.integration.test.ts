import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { createServer, request, type Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { setTimeout as delay } from "node:timers/promises"
import { test } from "node:test"
import { Prisma, PrismaClient } from "@prisma/client"
import { PrismaPg } from "@prisma/adapter-pg"
import cookieParser from "cookie-parser"
import express from "express"
import jwt from "jsonwebtoken"
import sharp from "sharp"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { objectStoreConfigFromEnv } from "../config/objectStoreEnv"
import { errorHandler } from "../middleware/errorHandler"
import { resolveTeam } from "../middleware/resolveTeam"
import { createMediaRouter } from "../routes/media"
import { createCommunityMediaRouter } from "../routes/communityMedia"
import { createCommunityDetailRouter, createCommunityRouter } from "../routes/community"
import { createCommunityModerationRouter } from "../routes/communityModeration"
import { createPropuestasRouter } from "../routes/propuestas"
import { submitDraft } from "./achievementDrafts"
import { communityContentHash } from "./communityContent"
import { lockCommunityLineage } from "./communityMedia"
import equiposRouter from "../routes/equipos"
import { createMediaRuntime, type MediaRuntime } from "./mediaRuntime"
import { ObjectStore } from "./objectStore"
import prisma from "./prisma"
import { imageReferenceCount, imageTargetKey, parseImageTarget } from "./mediaTargets"

// 📚 HTTP real permite comprobar que destruir el stream de procesamiento no corta
// 📚 el JSON de error y que las cookies/permisos preceden a cualquier respuesta 304.
test("API media conectada con runtime, permisos y caché privada", {
  skip: process.env.MEDIA_HTTP_TEST !== "1", timeout: 180_000,
}, async (t) => {
  const url = new URL(DATABASE_URL)
  // 📚 La QA conjunta usa otra base vacía dentro de Docker; ninguna alternativa admite la base principal.
  assert.ok(
    (url.hostname === "127.0.0.1" && url.port === "55437" && url.pathname === "/weblogros_ui") ||
    (url.hostname === "127.0.0.1" && url.port === "5432" && /^\/communityqa_[a-f0-9]+$/.test(url.pathname)) ||
    (["127.0.0.1", "weblogros_db"].includes(url.hostname) && /^\/removalqa_joint_[a-z0-9_]+$/.test(url.pathname)),
    "base aislada de QA obligatoria",
  )
  const config = objectStoreConfigFromEnv()
  assert.ok(["127.0.0.1", "weblogros_media"].includes(new URL(config.endpoint).hostname))
  assert.equal(new URL(config.endpoint).port, "8333")
  assert.equal(config.bucket, "lockerboard-media-dev")
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) })
  const counts = async () => ({ users: await db.user.count(), teams: await db.team.count(), members: await db.teamMembership.count(),
    achievements: await db.logro.count(), jobs: await db.mediaJob.count(), assets: await db.mediaAsset.count(), cleanup: await db.mediaAssetCleanup.count() })
  const before = await counts()
  assert.equal(await db.mediaJob.count({ where: { status: { in: ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"] } } }), 0)
  const run = randomUUID()
  const fixture = await db.$transaction(async (tx) => {
    const admin = await tx.user.create({ data: { email: `media-http-${run}@example.invalid`, password: "no-login-test", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
    const player = await tx.user.create({ data: { email: `media-http-player-${run}@example.invalid`, password: "no-login-test", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
    const outsider = await tx.user.create({ data: { email: `media-http-other-${run}@example.invalid`, password: "no-login-test", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
    const noTeam = await tx.user.create({ data: { email: `media-http-no-team-${run}@example.invalid`, password: "no-login-test", isSuperAdmin: true, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
    const team = await tx.team.create({ data: { nombre: "HTTP Media Probe", slug: `media-http-${run}`, ownerUserId: admin.id } })
    const otherTeam = await tx.team.create({ data: { nombre: "Other HTTP Probe", slug: `media-http-other-${run}`, ownerUserId: outsider.id } })
    await tx.teamMembership.createMany({ data: [
      { userId: admin.id, teamId: team.id, role: "TEAM_ADMIN" }, { userId: player.id, teamId: team.id, role: "PLAYER" },
      { userId: outsider.id, teamId: otherTeam.id, role: "TEAM_ADMIN" },
    ] })
    const logro = await tx.logro.create({ data: { nombre: "HTTP achievement", puntos: 10, teamId: team.id } })
    const secret = await tx.logro.create({ data: { nombre: "HTTP secret", puntos: 10, teamId: team.id, isSecret: true } })
    return { admin, player, outsider, noTeam, team, otherTeam, logro, secret }
  })
  const keys = new Set<string>()
  const store = new ObjectStore(config)
  const verifier = new ObjectStore(config)
  let destroyed = 0
  let failReadBeforeFirstByte = false
  let beforePut: (() => Promise<void>) | null = null
  const tempBase = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(join(tempBase, "media-http-test-")))
  let runtime: MediaRuntime | null = null
  let server: Server | undefined
  let origin = ""
  const cookieFor = (userId: number) => `auth_token=${jwt.sign({ userId }, JWT_SECRET, { expiresIn: "5m" })}`
  const cookie = cookieFor(fixture.admin.id)
  const api = () => `${origin}/equipos/${fixture.team.slug}`
  const imageUrl = (id = fixture.logro.id) => `${api()}/logros/${id}/imagen`
  const png = await sharp({ create: { width: 1400, height: 900, channels: 4, background: "#11447780" } }).png().toBuffer()
  const form = (bytes: Buffer = png, field = "image") => {
    const data = new FormData()
    data.set(field, new Blob([Uint8Array.from(bytes)], { type: "image/png" }), "image.png")
    return data
  }
  const upload = (id = fixture.logro.id, options: { cookie?: string; origin?: string; bytes?: Buffer; field?: string } = {}) => fetch(imageUrl(id), {
    method: "POST", headers: { Cookie: options.cookie ?? cookie, Origin: options.origin ?? "http://localhost:3000" },
    body: form(options.bytes, options.field),
  })
  const waitForTerminal = async (id: string) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const response = await fetch(`${api()}/media/trabajos/${id}`, { headers: { Cookie: cookie } })
      assert.equal(response.status, 200)
      const job = await response.json() as { id: string; status: string }
      if (["SUCCEEDED", "FAILED", "CANCELED"].includes(job.status)) return job
      await delay(20)
    }
    throw new Error("El runtime no terminó el trabajo HTTP en 5s")
  }
  let firstJobId = ""
  let firstEtag = ""
  try {
    runtime = await createMediaRuntime({ temporaryRoot: root, db, pollIntervalMs: 100,
      allowedOrigins: ["http://localhost:3000"], store: {
        async put(key, bytes, type) { keys.add(key); await beforePut?.(); await store.put(key, bytes, type) },
        async get(key) {
          const object = await store.get(key)
          if (!object || !failReadBeforeFirstByte) return object
          object.body.destroy()
          return { ...object, body: Readable.from((async function* () {
            throw new Error("injected-read-error-before-first-byte")
            yield Buffer.alloc(0)
          })()) }
        },
        head: store.head.bind(store), delete: store.delete.bind(store),
        destroy() { destroyed++; store.destroy() },
      } })
    const app = express()
    app.use(express.json())
    app.use(cookieParser())
    app.use(createCommunityMediaRouter({ db, getRuntime: () => runtime }))
    app.use(createCommunityModerationRouter({ db, getRuntime: () => runtime }))
    app.use(createCommunityDetailRouter({ db }))
    app.use("/equipos/:slug/comunidad", createCommunityRouter({ db, getRuntime: () => runtime }))
    app.use("/equipos/:slug", createMediaRouter({ db, getRuntime: () => runtime }), resolveTeam)
    app.use("/equipos/:slug", createPropuestasRouter({ getRuntime: () => runtime }))
    app.use("/equipos/:slug", equiposRouter)
    app.use(errorHandler)
    server = createServer(app)
    await new Promise<void>((resolveListening) => server!.listen(0, "127.0.0.1", resolveListening))
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    origin = `http://127.0.0.1:${address.port}`
    await t.test("POST 202 dispara la cola sin tick manual y el DTO no filtra rutas", async () => {
      const response = await upload()
      assert.equal(response.status, 202)
      assert.match(response.headers.get("cache-control") ?? "", /no-store/)
      const result = await response.json() as { job: { id: string; status: string } }
      firstJobId = result.job.id
      const text = JSON.stringify(result)
      assert.equal(text.includes(root), false)
      assert.equal(text.includes("resourceKey"), false)
      assert.equal(text.includes("executionToken"), false)
      assert.equal((await waitForTerminal(firstJobId)).status, "SUCCEEDED")
    })
    await t.test("miembro lee variante privada y revalida por ETag", async () => {
      const response = await fetch(`${imageUrl()}?size=320`, { headers: { Cookie: cookieFor(fixture.player.id) } })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get("content-type"), "image/png")
      assert.match(response.headers.get("cache-control") ?? "", /private/)
      assert.match(response.headers.get("cache-control") ?? "", /no-cache/)
      assert.match(response.headers.get("vary") ?? "", /Cookie/i)
      firstEtag = response.headers.get("etag")!
      assert.ok(firstEtag)
      const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata()
      assert.equal(metadata.width, 320)
      assert.equal(metadata.exif, undefined)
      const cached = await fetch(`${imageUrl()}?size=320`, { headers: { Cookie: cookie, "If-None-Match": firstEtag } })
      assert.equal(cached.status, 304)
      assert.equal((await cached.arrayBuffer()).byteLength, 0)
    })
    await t.test("sin sesión, caducada o fuera del equipo no devuelve 304", async () => {
      for (const [credential, expected] of [
        ["", 401], [`auth_token=${jwt.sign({ userId: fixture.admin.id }, JWT_SECRET, { expiresIn: -1 })}`, 401],
        [cookieFor(fixture.outsider.id), 403],
      ] as const) {
        const response = await fetch(`${imageUrl()}?size=320`, { headers: { Cookie: credential, "If-None-Match": firstEtag } })
        assert.equal(response.status, expected)
        assert.match(response.headers.get("cache-control") ?? "", /no-store/)
        assert.ok((await response.json() as { error: string }).error)
      }
    })
    await t.test("fallo de lectura previo al primer byte devuelve JSON 503 sin cabeceras de imagen", async () => {
      failReadBeforeFirstByte = true
      try {
        const response = await fetch(imageUrl(), { headers: { Cookie: cookie } })
        assert.equal(response.status, 503)
        assert.match(response.headers.get("content-type") ?? "", /application\/json/)
        assert.match(response.headers.get("cache-control") ?? "", /no-store/)
        assert.ok((await response.json() as { error: string }).error)
      } finally { failReadBeforeFirstByte = false }
    })
    await t.test("POST rechaza PLAYER/origen ajeno sin reservar trabajos", async () => {
      const count = await db.mediaJob.count()
      for (const opts of [{ cookie: cookieFor(fixture.player.id) }, { origin: "https://untrusted.invalid" }]) {
        const response = await upload(fixture.logro.id, opts)
        assert.equal(response.status, 403)
        assert.ok((await response.json() as { error: string }).error)
      }
      assert.equal(await db.mediaJob.count(), count)
    })
    await t.test("estado scoped: propietario, equipo y UUID", async () => {
      const other = await fetch(`${api()}/media/trabajos/${firstJobId}`, { headers: { Cookie: cookieFor(fixture.player.id) } })
      assert.equal(other.status, 404)
      await other.arrayBuffer()
      const wrongTeam = await fetch(`${origin}/equipos/${fixture.otherTeam.slug}/media/trabajos/${firstJobId}`, { headers: { Cookie: cookieFor(fixture.outsider.id) } })
      assert.equal(wrongTeam.status, 404)
      await wrongTeam.arrayBuffer()
      const invalid = await fetch(`${api()}/media/trabajos/invalid`, { headers: { Cookie: cookie } })
      assert.equal(invalid.status, 400)
      await invalid.arrayBuffer()
    })
    await t.test("multipart incorrecto y tamaño excesivo devuelven JSON sin cortar la respuesta", async () => {
      for (const [opts, expected] of [
        [{ field: "foreign" }, 400], [{ bytes: Buffer.concat([png, Buffer.alloc(10_000_001 - png.length)]) }, 413],
      ] as const) {
        const response = await upload(fixture.logro.id, opts)
        assert.equal(response.status, expected)
        assert.ok((await response.json() as { error: string }).error)
      }
    })
    await t.test("reemplazo cambia ETag y elimina la versión vieja sin invalidar la nueva", async () => {
      const response = await upload()
      assert.equal(response.status, 202)
      const result = await response.json() as { job: { id: string } }
      assert.equal((await waitForTerminal(result.job.id)).status, "SUCCEEDED")
      const fresh = await fetch(`${imageUrl()}?size=320`, { headers: { Cookie: cookie, "If-None-Match": firstEtag } })
      assert.equal(fresh.status, 200)
      assert.notEqual(fresh.headers.get("etag"), firstEtag)
      await fresh.arrayBuffer()
    })
    await t.test("secreto no descubierto oculta la imagen al PLAYER", async () => {
      const response = await upload(fixture.secret.id)
      assert.equal(response.status, 202)
      const result = await response.json() as { job: { id: string } }
      assert.equal((await waitForTerminal(result.job.id)).status, "SUCCEEDED")
      const hidden = await fetch(imageUrl(fixture.secret.id), { headers: { Cookie: cookieFor(fixture.player.id) } })
      assert.equal(hidden.status, 404)
      await hidden.arrayBuffer()
      await db.userLogro.create({ data: { userId: fixture.player.id, logroId: fixture.secret.id, awardedPoints: fixture.secret.puntos } })
      const revealed = await fetch(imageUrl(fixture.secret.id), { headers: { Cookie: cookieFor(fixture.player.id) } })
      assert.equal(revealed.status, 200)
      await revealed.arrayBuffer()
    })
    await t.test("desconexión durante body termina recepción sin publicar", async () => {
      const logro = await db.logro.create({ data: { nombre: "Disconnected HTTP", puntos: 1, teamId: fixture.team.id } })
      const boundary = "unfinished-real-http-upload"
      const target = `${api()}/logros/${logro.id}/imagen`
      const req = request(target, { method: "POST", headers: {
        Cookie: cookie, Origin: "http://localhost:3000", "Content-Type": `multipart/form-data; boundary=${boundary}`,
      } })
      req.on("error", () => {})
      req.write(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="x.png"\r\nContent-Type: image/png\r\n\r\n`)
      req.write(png.subarray(0, 30))
      let jobId: string | undefined
      try {
        for (let attempt = 0; attempt < 100; attempt++) {
          const job = await db.mediaJob.findFirst({ where: { ownerId: fixture.admin.id, resourceKey: `team:${fixture.team.id}:achievement:${logro.id}:image` } })
          if (job?.receiptToken) { jobId = job.id; break }
          await delay(10)
        }
        assert.ok(jobId)
      } finally { req.destroy() }
      const job = await waitForTerminal(jobId!)
      assert.ok(job.status === "CANCELED" || job.status === "FAILED")
      assert.equal((await db.logro.findUniqueOrThrow({ where: { id: logro.id } })).imageAssetId, null)
    })
    await t.test("desconexión mientras se espera el lease no reserva ni retiene la recepción", async () => {
      const initialJobs = await db.mediaJob.count()
      const acquire = runtime!.acquireReceipt.bind(runtime)
      let entered!: () => void
      let release!: () => void
      let released!: () => void
      const waiting = new Promise<void>((resolveWaiting) => { entered = resolveWaiting })
      const gate = new Promise<void>((resolveGate) => { release = resolveGate })
      const finished = new Promise<void>((resolveFinished) => { released = resolveFinished })
      runtime!.acquireReceipt = async () => {
        const lease = await acquire()
        entered()
        await gate
        return { ...lease, release() { lease.release(); released() } }
      }
      const req = request(imageUrl(), { method: "POST", headers: {
        Cookie: cookie, Origin: "http://localhost:3000", "Content-Type": "multipart/form-data; boundary=early-abort",
      } })
      req.on("error", () => {})
      let timer: NodeJS.Timeout | undefined
      try {
        req.write("--early-abort\r\n")
        await waiting
        req.destroy()
        await delay(20)
        release()
        await Promise.race([finished, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("el lease desconectado no se liberó")), 2000)
        })])
        assert.equal(await db.mediaJob.count(), initialJobs)
      } finally {
        if (timer) clearTimeout(timer)
        release()
        req.destroy()
        runtime!.acquireReceipt = acquire
      }
    })
    // 📚 Estos casos recorren HTTP → cola real → Sharp → S3 → FK; no sustituyen la autorización ni publicación por mocks.
    await t.test("logos: permisos contextuales, lectura con sesión y estado sin claves", async () => {
      const logo = `${api()}/logo`
      const headers = { Cookie: cookie, Origin: "http://localhost:3000" }
      const initialJobs = await db.mediaJob.count()
      for (const credential of [cookieFor(fixture.player.id), cookieFor(fixture.outsider.id), cookieFor(fixture.noTeam.id)]) {
        for (const method of ["POST", "DELETE"]) {
          const response = await fetch(logo, { method, headers: { ...headers, Cookie: credential }, ...(method === "POST" ? { body: form() } : {}) })
          assert.equal(response.status, 403)
          await response.arrayBuffer()
        }
        const state = await fetch(`${logo}/estado`, { headers: { Cookie: credential } })
        assert.equal(state.status, 403)
        await state.arrayBuffer()
      }
      assert.equal(await db.mediaJob.count(), initialJobs)
      const badOrigin = await fetch(logo, { method: "POST", headers: { ...headers, Origin: "https://untrusted.invalid" }, body: form() })
      assert.equal(badOrigin.status, 403)
      await badOrigin.arrayBuffer()
      const uploadLogo = await fetch(logo, { method: "POST", headers, body: form() })
      assert.equal(uploadLogo.status, 202)
      const { job } = await uploadLogo.json() as { job: { id: string } }
      assert.equal((await waitForTerminal(job.id)).status, "SUCCEEDED")
      const persisted = await db.team.findUniqueOrThrow({ where: { id: fixture.team.id }, include: { logoAsset: true } })
      assert.ok(persisted.logoAssetId)
      assert.equal(await imageReferenceCount(db, persisted.logoAssetId), 1)
      // 📚 La FK rechaza otro tenant aunque se intente escribir al margen de Express.
      await assert.rejects(db.team.update({ where: { id: fixture.otherTeam.id }, data: { logoAssetId: persisted.logoAssetId } }))
      const resourceKey = imageTargetKey({ kind: "logo", id: fixture.team.id, teamId: fixture.team.id })
      assert.deepEqual(parseImageTarget(resourceKey), { kind: "logo", id: fixture.team.id, teamId: fixture.team.id })
      assert.equal(parseImageTarget(`team:${fixture.team.id}:logo:${fixture.otherTeam.id}:image`), null)
      for (const credential of [cookie, cookieFor(fixture.player.id), cookieFor(fixture.outsider.id), cookieFor(fixture.noTeam.id)]) {
        for (const size of [128, 512]) {
          const image = await fetch(`${logo}?size=${size}`, { headers: { Cookie: credential } })
          assert.equal(image.status, 200)
          assert.match(image.headers.get("cache-control")!, /private, no-cache/)
          const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata()
          assert.equal(metadata.width, size)
          assert.equal(metadata.height, Math.round(900 * size / 1400))
          assert.equal(metadata.hasAlpha, true)
          const cached = await fetch(`${logo}?size=${size}`, { headers: { Cookie: credential, "If-None-Match": image.headers.get("etag")! } })
          assert.equal(cached.status, 304)
        }
      }
      const anonymous = await fetch(logo, { headers: { "If-None-Match": "*" } })
      assert.equal(anonymous.status, 401)
      assert.match(anonymous.headers.get("cache-control")!, /no-store/)
      await anonymous.arrayBuffer()
      const invalidSize = await fetch(`${logo}?size=320`, { headers })
      assert.equal(invalidSize.status, 400)
      await invalidSize.arrayBuffer()
      const stateResponse = await fetch(`${logo}/estado`, { headers })
      const state = await stateResponse.json() as Record<string, any>
      assert.deepEqual(Object.keys(state).sort(), ["busy", "imageReady", "imageVersion", "job"])
      assert.equal(state.imageReady, true)
      assert.equal(state.busy, false)
      assert.equal(state.job.id, job.id)
      assert.equal(state.imageVersion, persisted.logoAsset!.createdAt.toISOString())
      assert.equal(JSON.stringify(state).includes("media/teams"), false)
      assert.equal(JSON.stringify(state).includes(persisted.logoAssetId), false)
    })
    await t.test("logos: fallo y cancelación conservan la imagen; busy ajeno no revela su trabajo", async () => {
      const logo = `${api()}/logo`
      const headers = { Cookie: cookie, Origin: "http://localhost:3000" }
      const old = (await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId
      const invalid = await fetch(logo, { method: "POST", headers, body: form(png.subarray(0, 16)) })
      assert.equal(invalid.status, 202)
      assert.equal((await waitForTerminal((await invalid.json() as { job: { id: string } }).job.id)).status, "FAILED")
      assert.equal((await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId, old)
      let entered!: () => void
      let release!: () => void
      const enteredPut = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>(resolve => { release = resolve })
      beforePut = async () => { entered(); await gate }
      await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.player.id, teamId: fixture.team.id } }, data: { role: "TEAM_ADMIN" } })
      try {
        const pending = await fetch(logo, { method: "POST", headers, body: form() })
        assert.equal(pending.status, 202)
        const jobId = (await pending.json() as { job: { id: string } }).job.id
        await Promise.race([enteredPut, delay(10_000).then(() => { throw new Error("Logo no alcanzó publicación") })])
        const ownState = await (await fetch(`${logo}/estado`, { headers })).json() as Record<string, any>
        assert.equal(ownState.busy, true)
        assert.equal(ownState.imageReady, true)
        assert.equal(ownState.job.id, jobId)
        const otherState = await (await fetch(`${logo}/estado`, { headers: { Cookie: cookieFor(fixture.player.id) } })).json() as Record<string, any>
        assert.equal(otherState.busy, true)
        assert.equal(otherState.job, null)
        const conflict = await fetch(logo, { method: "DELETE", headers })
        assert.equal(conflict.status, 409)
        await conflict.arrayBuffer()
        const image = await fetch(logo, { headers })
        assert.equal(image.status, 200)
        await image.arrayBuffer()
        const deniedCancel = await fetch(`${api()}/media/trabajos/${jobId}/cancelar`, { method: "POST", headers: { ...headers, Cookie: cookieFor(fixture.player.id) } })
        assert.equal(deniedCancel.status, 404)
        await deniedCancel.arrayBuffer()
        const cancellation = await fetch(`${api()}/media/trabajos/${jobId}/cancelar`, { method: "POST", headers })
        assert.equal(cancellation.status, 202)
        await cancellation.arrayBuffer()
        release()
        assert.equal((await waitForTerminal(jobId)).status, "CANCELED")
        assert.equal((await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId, old)
      } finally {
        release()
        beforePut = null
        await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.player.id, teamId: fixture.team.id } }, data: { role: "PLAYER" } })
      }
    })
    await t.test("archivo y reingreso durante PUT no resucitan la publicación cancelada", async () => {
      const headers = { Cookie: cookie, Origin: "http://localhost:3000" }
      const oldAsset = (await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId
      await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.player.id, teamId: fixture.team.id } }, data: { role: "TEAM_ADMIN" } })
      // 📚 La carrera retira a otro administrador: el actor debe ser titular y el objetivo no puede serlo.
      await db.team.update({ where: { id: fixture.team.id }, data: { ownerUserId: fixture.player.id } })
      let entered!: () => void
      let release!: () => void
      const enteredPut = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>(resolve => { release = resolve })
      beforePut = async () => { entered(); await gate }
      try {
        const upload = await fetch(`${api()}/logo`, { method: "POST", headers, body: form() })
        assert.equal(upload.status, 202)
        const jobId = (await upload.json() as { job: { id: string } }).job.id
        await Promise.race([enteredPut, delay(10_000).then(() => { throw new Error("Logo no alcanzó PUT") })])
        const managementHeaders = { Cookie: cookieFor(fixture.player.id) }
        const archive = await fetch(`${api()}/admin/jugadores/${fixture.admin.id}/archivar`, { method: "POST", headers: managementHeaders })
        assert.equal(archive.status, 200)
        await archive.arrayBuffer()
        assert.ok((await db.mediaJob.findUniqueOrThrow({ where: { id: jobId } })).cancelRequestedAt)
        const denied = await fetch(`${api()}/logo/estado`, { headers })
        assert.equal(denied.status, 403)
        await denied.arrayBuffer()
        const restore = await fetch(`${api()}/admin/jugadores/${fixture.admin.id}/reactivar`, { method: "POST", headers: managementHeaders })
        assert.equal(restore.status, 200)
        await restore.arrayBuffer()
        release()
        assert.equal((await waitForTerminal(jobId)).status, "CANCELED")
        assert.equal((await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId, oldAsset)
      } finally {
        release()
        beforePut = null
        await db.teamMembership.updateMany({ where: { teamId: fixture.team.id, userId: fixture.admin.id }, data: { archivedAt: null } })
        await db.team.update({ where: { id: fixture.team.id }, data: { ownerUserId: fixture.admin.id } })
        await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.player.id, teamId: fixture.team.id } }, data: { role: "PLAYER" } })
      }
    })
    await t.test("corpus logos: vertical, cuadrado, panorámico y pequeño conservan geometría y alpha", async () => {
      const headers = { Cookie: cookie, Origin: "http://localhost:3000" }
      // 📚 Arte sintético propio: fondo transparente y rectángulo rojo interior permiten detectar fondos añadidos y recortes.
      for (const [width, height] of [[400, 800], [512, 512], [2048, 128], [64, 32]]) {
        const mark = await sharp({ create: { width: Math.max(1, Math.floor(width / 2)), height: Math.max(1, Math.floor(height / 2)), channels: 4, background: "#ff0000ff" } }).png().toBuffer()
        const source = await sharp({ create: { width, height, channels: 4, background: "#00000000" } }).composite([{ input: mark, gravity: "centre" }]).png().toBuffer()
        const response = await fetch(`${api()}/logo`, { method: "POST", headers, body: form(source) })
        assert.equal(response.status, 202)
        assert.equal((await waitForTerminal((await response.json() as { job: { id: string } }).job.id)).status, "SUCCEEDED")
        for (const size of [128, 512]) {
          const image = await fetch(`${api()}/logo?size=${size}`, { headers })
          assert.equal(image.status, 200)
          const bytes = Buffer.from(await image.arrayBuffer())
          const metadata = await sharp(bytes).metadata()
          const scale = Math.min(1, size / Math.max(width, height))
          assert.equal(metadata.width, Math.round(width * scale))
          assert.equal(metadata.height, Math.round(height * scale))
          assert.equal(metadata.hasAlpha, true)
          const pixel = await sharp(bytes).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()
          assert.equal(pixel[3], 0)
        }
      }
    })
    await t.test("logos: reemplazo JPEG pequeño sin ampliar, limpieza anterior y retirada idempotente", async () => {
      const logo = `${api()}/logo`
      const headers = { Cookie: cookie, Origin: "http://localhost:3000" }
      const old = await db.team.findUniqueOrThrow({ where: { id: fixture.team.id }, include: { logoAsset: true } })
      const oldKeys = (old.logoAsset!.variants as Array<{ key: string }>).map(v => v.key)
      const jpeg = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#224466" } }).jpeg().toBuffer()
      const replacement = await fetch(logo, { method: "POST", headers, body: form(jpeg) })
      assert.equal(replacement.status, 202)
      assert.equal((await waitForTerminal((await replacement.json() as { job: { id: string } }).job.id)).status, "SUCCEEDED")
      const current = await db.team.findUniqueOrThrow({ where: { id: fixture.team.id }, include: { logoAsset: true } })
      assert.notEqual(current.logoAssetId, old.logoAssetId)
      assert.equal((current.logoAsset!.variants as unknown[]).length, 1)
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await db.mediaAssetCleanup.findUnique({ where: { assetId: old.logoAssetId! } }))?.status === "COMPLETE") break
        await delay(20)
      }
      for (const key of oldKeys) assert.equal(await verifier.head(key), null)
      const image = await fetch(`${logo}?size=512`, { headers })
      assert.equal(image.headers.get("content-type"), "image/jpeg")
      const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata()
      assert.equal(metadata.width, 64)
      assert.equal(metadata.height, 32)
      for (let repeat = 0; repeat < 2; repeat++) assert.equal((await fetch(logo, { method: "DELETE", headers })).status, 204)
      assert.equal((await db.team.findUniqueOrThrow({ where: { id: fixture.team.id } })).logoAssetId, null)
      for (const { key } of current.logoAsset!.variants as Array<{ key: string }>) assert.equal(await verifier.head(key), null)
      const missing = await fetch(logo, { headers })
      assert.equal(missing.status, 404)
      await missing.arrayBuffer()
    })
    await t.test("Comunidad conserva bytes compartidos, autoriza antes de 304 y respeta moderación", async () => {
      const source = await db.logro.findUniqueOrThrow({ where: { id: fixture.logro.id }, include: { imageAsset: true } })
      const assetId = source.imageAssetId!
      const keys = (source.imageAsset!.variants as Array<{ key: string }>).map(v => v.key)
      const publication = await db.communityPublication.create({ data: { logroId: source.id } })
      const version = await db.communityVersion.create({ data: { publicationId: publication.id, version: 1, definition: {}, imageAssetId: assetId } })
      const copy = await db.logro.create({ data: { teamId: fixture.otherTeam.id, nombre: "Copia", puntos: 10, sharedImageAssetId: assetId } })
      const adoption = await db.communityAdoption.create({ data: { publicationId: publication.id, teamId: fixture.otherTeam.id } })
      const link = await db.communityAdoptionCopy.create({ data: { adoptionId: adoption.id, versionId: version.id, logroId: copy.id } })
      const variation = await db.achievementDraft.create({ data: { teamId: fixture.otherTeam.id, userId: fixture.outsider.id, purpose: "DIRECT", originVersionId: version.id } })
      const global = `${origin}/comunidad/versiones/${version.id}/imagen?size=320`
      const local = `${origin}/equipos/${fixture.otherTeam.slug}/logros/${copy.id}/imagen?size=320`
      const draft = `${origin}/equipos/${fixture.otherTeam.slug}/borradores/${variation.id}/imagen?size=320`
      const draftState = `${origin}/equipos/${fixture.otherTeam.slug}/borradores/${variation.id}/imagen/estado`
      const localState = `${origin}/equipos/${fixture.otherTeam.slug}/logros/${copy.id}/imagen/estado`
      try {
        const image = await fetch(global, { headers: { Cookie: cookie } })
        assert.equal(image.status, 200)
        const etag = image.headers.get("etag")!
        assert.ok((await image.arrayBuffer()).byteLength)
        assert.equal((await fetch(global, { headers: { "If-None-Match": etag } })).status, 401)
        await db.user.update({ where: { id: fixture.noTeam.id }, data: { ageDeclaredAt: null } })
        try {
          assert.equal((await fetch(global, { headers: { Cookie: cookieFor(fixture.noTeam.id), "If-None-Match": etag } })).status, 403)
        } finally {
          await db.user.update({ where: { id: fixture.noTeam.id }, data: { ageDeclaredAt: new Date() } })
        }
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 304)
        assert.equal((await fetch(draft, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 304)
        const inheritedState = await fetch(draftState, { headers: { Cookie: cookieFor(fixture.outsider.id) } })
        const inheritedMetadata = await inheritedState.json() as { imageReady: boolean; imageVersion: string | null }
        assert.equal(inheritedMetadata.imageReady, true)
        assert.ok(inheritedMetadata.imageVersion)
        assert.equal((await fetch(draft, { headers: { Cookie: cookie, "If-None-Match": etag } })).status, 403)
        assert.equal((await fetch(local, { headers: { Cookie: cookie, "If-None-Match": etag } })).status, 403)
        await db.communityAdoption.update({ where: { id: adoption.id }, data: { teamId: fixture.team.id } })
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 404)
        await db.communityAdoption.update({ where: { id: adoption.id }, data: { teamId: fixture.otherTeam.id } })
        await db.logro.update({ where: { id: copy.id }, data: { isSecret: true } })
        await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.outsider.id, teamId: fixture.otherTeam.id } }, data: { role: "PLAYER" } })
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 404)
        await db.teamMembership.update({ where: { userId_teamId: { userId: fixture.outsider.id, teamId: fixture.otherTeam.id } }, data: { role: "TEAM_ADMIN" } })
        await db.logro.update({ where: { id: copy.id }, data: { isSecret: false } })
        const replacement = await upload()
        assert.equal(replacement.status, 202)
        assert.equal((await waitForTerminal((await replacement.json() as { job: { id: string } }).job.id)).status, "SUCCEEDED")
        assert.equal((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).state, "READY")
        for (const key of keys) assert.ok(await verifier.head(key))
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).status, 200)
        await db.communityContentBlock.create({ data: { versionId: version.id, field: "IMAGEN", assetId, actorId: fixture.admin.id } })
        assert.equal((await fetch(global, { headers: { Cookie: cookie, "If-None-Match": etag } })).status, 404)
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 404)
        assert.equal((await fetch(draft, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": etag } })).status, 404)
        const blockedState = await fetch(draftState, { headers: { Cookie: cookieFor(fixture.outsider.id) } })
        assert.deepEqual(((await blockedState.json()) as { imageReady: boolean; imageVersion: string | null }).imageReady, false)
        const reviewImage = `${origin}/comunidad/admin/versiones/${version.id}/imagen?size=320`
        assert.equal((await fetch(reviewImage, { headers: { Cookie: cookie, "If-None-Match": etag } })).status, 403)
        assert.equal((await fetch(reviewImage, { headers: { Cookie: cookieFor(fixture.noTeam.id), "If-None-Match": etag } })).status, 304)
        const own = await fetch(local, { method: "POST", headers: { Cookie: cookieFor(fixture.outsider.id), Origin: "http://localhost:3000" }, body: form() })
        assert.equal(own.status, 202)
        const ownJob = (await own.json() as { job: { id: string } }).job.id
        for (let attempt = 0; attempt < 250; attempt++) {
          const job = await db.mediaJob.findUniqueOrThrow({ where: { id: ownJob } })
          if (job.status === "SUCCEEDED") break
          assert.ok(!["FAILED", "CANCELED"].includes(job.status))
          await delay(20)
        }
        assert.equal((await db.mediaJob.findUniqueOrThrow({ where: { id: ownJob } })).status, "SUCCEEDED")
        assert.equal((await fetch(local, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).status, 200)
        assert.equal(((await (await fetch(localState, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).json()) as { imageReady: boolean }).imageReady, true)
        assert.equal((await db.logro.findUniqueOrThrow({ where: { id: copy.id } })).sharedImageAssetId, null)
      } finally {
        await db.communityContentBlock.deleteMany({ where: { versionId: version.id } })
        await db.achievementDraft.delete({ where: { id: variation.id } })
        await db.communityAdoptionCopy.delete({ where: { id: link.id } })
        await db.communityAdoption.delete({ where: { id: adoption.id } })
        await db.logro.update({ where: { id: copy.id }, data: { imageAssetId: null } })
        await db.logro.delete({ where: { id: copy.id } })
        await db.communityVersion.delete({ where: { id: version.id } })
        await db.communityPublication.delete({ where: { id: publication.id } })
      }
    })
    await t.test("firma propia, secreto explícito, fallo de imagen y retirada voluntaria", async () => {
      const base = `${api()}/comunidad`
      const other = `${origin}/equipos/${fixture.otherTeam.slug}/comunidad`
      const classification = { isGeneral: true, sportIds: [], categoryIds: ["equipo"] }
      const headers = (userId: number) => ({ Cookie: cookieFor(userId), Origin: "http://localhost:3000", "Content-Type": "application/json" })
      const post = (path: string, userId: number, value: object) => fetch(path, { method: "POST", headers: headers(userId), body: JSON.stringify(value) })
      const patch = (path: string, userId: number, value: object) => fetch(path, { method: "PATCH", headers: headers(userId), body: JSON.stringify(value) })
      const asset = (await db.logro.findUniqueOrThrow({ where: { id: fixture.logro.id }, include: { imageAsset: true } })).imageAsset!
      const variant = (asset.variants as Array<{ key: string }>)[0]
      const object = await verifier.get(variant.key)
      assert.ok(object)
      const chunks: Buffer[] = []
      for await (const chunk of object.body) chunks.push(Buffer.from(chunk))
      const saved = Buffer.concat(chunks)
      let publicationId = 0, copyId = 0
      try {
        await db.logro.update({ where: { id: fixture.logro.id }, data: { isSecret: true } })
        const before = await db.userLogro.count({ where: { logroId: fixture.logro.id } })
        assert.equal(before, 0)
        await verifier.delete(variant.key)
        const initial = { expectedVersion: null, classification, confirmSecret: true }
        assert.equal((await post(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, initial)).status, 409)
        assert.equal(await db.communityPublication.count({ where: { logroId: fixture.logro.id } }), 0)
        await verifier.put(variant.key, saved, object.contentType!)
        const response = await post(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, initial)
        assert.equal(response.status, 200)
        const published = await response.json() as { publicationId: number; versionId: number }
        publicationId = published.publicationId
        const communityDetail = `${origin}/comunidad/${publicationId}`
        const anonymous = await fetch(communityDetail, { headers: { Cookie: cookieFor(fixture.player.id) } })
        const anonymousDto = await anonymous.json() as { signature: string | null; definition: { nombre: string; isSecret: boolean } }
        assert.equal(anonymous.status, 200)
        assert.equal(anonymousDto.signature, null)
        assert.equal(anonymousDto.definition.nombre, fixture.logro.nombre)
        assert.equal(anonymousDto.definition.isSecret, true)
        assert.equal(await db.userLogro.count({ where: { logroId: fixture.logro.id } }), before)
        const privateDetail = await fetch(`${api()}/logros/${fixture.logro.id}`, { headers: { Cookie: cookieFor(fixture.player.id) } })
        assert.equal(((await privateDetail.json()) as { isHidden: boolean }).isHidden, true)
        const signature = `${base}/logros/${fixture.logro.id}/firma`
        assert.equal((await patch(signature, fixture.admin.id, { enabled: true })).status, 404)
        await db.user.update({ where: { id: fixture.player.id }, data: { globalAlias: `autor-${run}` } })
        await db.logro.update({ where: { id: fixture.logro.id }, data: { authorUserId: fixture.player.id } })
        assert.equal((await patch(signature, fixture.admin.id, { enabled: true })).status, 404)
        assert.equal((await patch(signature, fixture.player.id, { enabled: true })).status, 204)
        const signed = await fetch(communityDetail, { headers: { Cookie: cookieFor(fixture.player.id) } })
        assert.equal(((await signed.json()) as { signature: string }).signature, `autor-${run}`)
        assert.equal((await patch(signature, fixture.player.id, { enabled: false })).status, 204)
        await verifier.delete(variant.key)
        assert.equal((await post(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, { ...initial, expectedVersion: 1 })).status, 409)
        assert.equal((await post(`${other}/versiones/${published.versionId}/variacion`, fixture.outsider.id, {})).status, 409)
        assert.equal(await db.communityVersion.count({ where: { publicationId } }), 1)
        await verifier.put(variant.key, saved, object.contentType!)
        const adoption = await post(`${other}/versiones/${published.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: published.versionId })
        assert.equal(adoption.status, 200)
        copyId = ((await adoption.json()) as { logroId: number }).logroId
        assert.equal((await post(`${base}/logros/${fixture.logro.id}/retirar-publicacion`, fixture.admin.id, {})).status, 204)
        assert.equal((await post(`${other}/versiones/${published.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: published.versionId })).status, 409)
        assert.equal((await fetch(`${origin}/equipos/${fixture.otherTeam.slug}/logros/${copyId}/imagen`, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).status, 200)
      } finally {
        await verifier.put(variant.key, saved, object.contentType!)
        await db.communityAdoptionCopy.deleteMany({ where: { adoption: { publicationId } } })
        if (copyId) await db.logro.delete({ where: { id: copyId } })
        await db.communityAdoption.deleteMany({ where: { publicationId } })
        await db.communityVersionCategory.deleteMany({ where: { version: { publicationId } } })
        await db.communityVersionSport.deleteMany({ where: { version: { publicationId } } })
        await db.communityVersion.deleteMany({ where: { publicationId } })
        if (publicationId) await db.communityPublication.delete({ where: { id: publicationId } })
        await db.logro.update({ where: { id: fixture.logro.id }, data: { isSecret: false, authorUserId: null } })
      }
    })
    await t.test("Comunidad publica, incorpora y revisa propuestas sin duplicar ni aceptar versiones obsoletas", async () => {
      const base = `${api()}/comunidad`
      const other = `${origin}/equipos/${fixture.otherTeam.slug}/comunidad`
      const call = (url: string, user: number, data: unknown) => fetch(url, { method: "POST", headers: { Cookie: cookieFor(user), Origin: "http://localhost:3000", "Content-Type": "application/json" }, body: JSON.stringify(data) })
      const classification = { isGeneral: true, sportIds: [], categoryIds: ["equipo"] }
      const request = { expectedVersion: null, classification, confirmSecret: false }
      let publicationId = 0
      let raceTeamId = 0
      try {
        const offer = `${base}/logros/${fixture.logro.id}/publicacion`
        const beforeOffer = await fetch(offer, { headers: { Cookie: cookieFor(fixture.player.id) } })
        assert.equal(beforeOffer.status, 200)
        assert.equal((await beforeOffer.json() as { publication: unknown }).publication, null)
        assert.equal((await fetch(offer, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).status, 403)
        assert.equal((await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.player.id, request)).status, 403)
        await db.logro.update({ where: { id: fixture.logro.id }, data: { isSecret: true } })
        assert.equal((await fetch(offer, { headers: { Cookie: cookieFor(fixture.player.id) } })).status, 404)
        assert.equal((await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.player.id, request)).status, 403)
        assert.equal((await call(`${base}/propuestas`, fixture.player.id, { kind: "PUBLISH", logroId: fixture.logro.id, expectedVersion: null, classification })).status, 404)
        assert.equal((await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, request)).status, 400)
        await db.logro.update({ where: { id: fixture.logro.id }, data: { isSecret: false } })
        const published = await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, request)
        assert.equal(published.status, 200)
        const first = await published.json() as { publicationId: number; versionId: number; version: number }
        publicationId = first.publicationId
        const afterOffer = await fetch(offer, { headers: { Cookie: cookieFor(fixture.admin.id) } })
        assert.equal((await afterOffer.json() as { publication: { version: number } }).publication.version, 1)
        const replay = await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, request)
        assert.deepEqual(await replay.json(), first)
        const directResponse = await call(`${base}/versiones/${first.versionId}/variacion`, fixture.admin.id, {})
        assert.equal(directResponse.status, 201)
        const direct = await directResponse.json() as { id: string; version: number; fields: Record<string, unknown> }
        const frozen = await db.communityVersion.findUniqueOrThrow({ where: { id: first.versionId } })
        const blocked = await db.communityContentBlock.create({ data: { versionId: first.versionId, field: "NOMBRE", contentHash: communityContentHash("NOMBRE", frozen.definition), actorId: fixture.admin.id } })
        await assert.rejects(submitDraft(fixture.admin.id, fixture.team.id, direct.id, direct.version, "DIRECT", runtime!.store, db), (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 409)
        await db.achievementDraft.update({ where: { id: direct.id }, data: { fields: { ...direct.fields, nombre: "Título corregido" } as Prisma.InputJsonValue, version: { increment: 1 } } })
        const corrected = await submitDraft(fixture.admin.id, fixture.team.id, direct.id, direct.version + 1, "DIRECT", runtime!.store, db)
        assert.equal(corrected.nombre, "Título corregido")
        await db.communityContentBlock.delete({ where: { id: blocked.id } })
        const own = await call(`${base}/versiones/${first.versionId}/incorporar`, fixture.admin.id, { expectedVersionId: first.versionId })
        assert.deepEqual(await own.json(), { logroId: fixture.logro.id, existing: true })
        const adoptProposal = await call(`${base}/propuestas`, fixture.player.id, { kind: "ADOPT", versionId: first.versionId })
        assert.equal(adoptProposal.status, 201)
        const adoptId = (await adoptProposal.json() as { id: number }).id
        const proposalList = await fetch(`${base}/propuestas`, { headers: { Cookie: cookieFor(fixture.player.id) } })
        const list = await proposalList.json() as Array<{ id: number; available: boolean; source: { versionId: number }; definition: { nombre: string } }>
        const pinned = list.find(item => item.id === adoptId)!
        assert.equal(pinned.available, true)
        assert.equal(pinned.source.versionId, first.versionId)
        assert.ok(pinned.definition.nombre)
        assert.equal((await fetch(`${base}/propuestas`, { headers: { Cookie: cookieFor(fixture.outsider.id) } })).status, 403)
        const adoptRetry = await call(`${base}/propuestas`, fixture.player.id, { kind: "ADOPT", versionId: first.versionId })
        assert.equal((await adoptRetry.json() as { id: number }).id, adoptId)
        const approved = await call(`${base}/propuestas/${adoptId}/aprobar`, fixture.admin.id, { confirmSecret: false })
        assert.equal(approved.status, 200)
        assert.equal((await approved.json() as { logroId: number }).logroId, fixture.logro.id)
        const variation = await call(`${base}/versiones/${first.versionId}/variacion`, fixture.player.id, {})
        assert.equal(variation.status, 201)
        const draft = await variation.json() as { id: string; purpose: string; fields: Record<string, unknown> }
        assert.equal(draft.purpose, "PROPOSAL")
        assert.equal("puntos" in draft.fields, false)
        assert.equal((await db.achievementDraft.findUniqueOrThrow({ where: { id: draft.id } })).originVersionId, first.versionId)
        const concurrent = await Promise.all([0, 1].map(() => call(`${other}/versiones/${first.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: first.versionId })))
        assert.ok(concurrent.every(response => response.status === 200))
        const [copied, duplicate] = await Promise.all(concurrent.map(response => response.json() as Promise<{ logroId: number; existing: boolean }>))
        assert.equal(copied.logroId, duplicate.logroId)
        assert.deepEqual([copied.existing, duplicate.existing].sort(), [false, true])
        const again = await call(`${other}/versiones/${first.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: first.versionId })
        assert.deepEqual(await again.json(), { logroId: copied.logroId, existing: true })
        const award = await db.userLogro.create({ data: { logroId: copied.logroId, userId: fixture.outsider.id, awardedPoints: 10 } })
        const retired = await call(`${origin}/equipos/${fixture.otherTeam.slug}/logros/${copied.logroId}/retirar`, fixture.outsider.id, {})
        assert.equal(retired.status, 200)
        const rejoined = await call(`${other}/versiones/${first.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: first.versionId })
        assert.equal(rejoined.status, 200)
        const freshCopy = await rejoined.json() as { logroId: number; existing: boolean }
        assert.equal(freshCopy.existing, false)
        assert.notEqual(freshCopy.logroId, copied.logroId)
        assert.equal((await db.userLogro.findUniqueOrThrow({ where: { id: award.id } })).awardedPoints, 10)
        assert.equal(await db.userLogro.count({ where: { logroId: freshCopy.logroId } }), 0)
        assert.equal(await db.achievementProgress.count({ where: { logroId: freshCopy.logroId } }), 0)
        assert.equal(await db.communityAdoption.count({ where: { publicationId, teamId: fixture.otherTeam.id } }), 1)
        const proposal = await call(`${base}/propuestas`, fixture.player.id, { kind: "PUBLISH", logroId: fixture.logro.id, expectedVersion: 1, classification })
        assert.equal(proposal.status, 201)
        const proposed = await proposal.json() as { id: number }
        const publishImage = `${base}/propuestas/${proposed.id}/imagen?size=320`
        const publishPreview = await fetch(publishImage, { headers: { Cookie: cookie } })
        assert.equal(publishPreview.status, 200)
        const previewEtag = publishPreview.headers.get("etag")!
        await publishPreview.arrayBuffer()
        assert.equal((await fetch(publishImage, { headers: { Cookie: cookieFor(fixture.outsider.id), "If-None-Match": previewEtag } })).status, 403)
        await db.logro.update({ where: { id: fixture.logro.id }, data: { nombre: "Modificado después de proponer" } })
        assert.equal((await fetch(publishImage, { headers: { Cookie: cookie, "If-None-Match": previewEtag } })).status, 404)
        assert.equal((await call(`${base}/propuestas/${proposed.id}/aprobar`, fixture.admin.id, { confirmSecret: false })).status, 409)
        const update = await call(`${base}/logros/${fixture.logro.id}/publicacion`, fixture.admin.id, { ...request, expectedVersion: 1 })
        assert.equal(update.status, 200)
        const current = await update.json() as { versionId: number }
        const staleList = await fetch(`${base}/propuestas`, { headers: { Cookie: cookieFor(fixture.player.id) } })
        const stale = (await staleList.json() as Array<{ id: number; available: boolean; definition: unknown }>).find(item => item.id === proposed.id)!
        assert.equal(stale.available, false)
        assert.equal(stale.definition, null)
        assert.equal((await call(`${other}/versiones/${first.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: first.versionId })).status, 409)
        assert.equal((await db.logro.findUniqueOrThrow({ where: { id: copied.logroId } })).nombre === "Modificado después de proponer", false)
        const raceTeam = await db.team.create({ data: { nombre: "Carrera Comunidad", slug: `community-race-${run}`, miembros: { create: { userId: fixture.outsider.id, role: "TEAM_ADMIN" } } } })
        raceTeamId = raceTeam.id
        let acquired!: () => void, release!: () => void
        const locked = new Promise<void>(resolve => { acquired = resolve })
        const resume = new Promise<void>(resolve => { release = resolve })
        const moderation = db.$transaction(async tx => {
          await lockCommunityLineage(tx, current.versionId)
          acquired()
          await resume
          await tx.communityPublication.update({ where: { id: publicationId }, data: { status: "MODERATED" } })
        }, { timeout: 30000 })
        await locked
        const racingAdoption = call(`${origin}/equipos/${raceTeam.slug}/comunidad/versiones/${current.versionId}/incorporar`, fixture.outsider.id, { expectedVersionId: current.versionId })
        release()
        await moderation
        assert.equal((await racingAdoption).status, 409)
        assert.equal(await db.communityAdoption.count({ where: { publicationId, teamId: raceTeam.id } }), 0)
        const original = await db.communityVersion.findUniqueOrThrow({ where: { id: first.versionId } })
        await db.communityContentBlock.create({ data: { versionId: first.versionId, field: "NOMBRE", contentHash: communityContentHash("NOMBRE", original.definition), actorId: fixture.noTeam.id } })
        await db.communityPublication.update({ where: { id: publicationId }, data: { status: "MODERATED" } })
        await db.logro.update({ where: { id: fixture.logro.id }, data: { isSecret: true } })
        const rehabilitation = `${api()}/logros/${fixture.logro.id}/rehabilitacion`
        assert.equal((await call(rehabilitation, fixture.admin.id, { expectedVersion: 2, classification, confirmSecret: false })).status, 400)
        const submitted = await call(rehabilitation, fixture.admin.id, { expectedVersion: 2, classification, confirmSecret: true })
        assert.equal(submitted.status, 201)
        const pending = await submitted.json() as { versionId: number; version: number }
        assert.equal(pending.version, 3)
        const pendingVersion = await db.communityVersion.findUniqueOrThrow({ where: { id: pending.versionId } })
        assert.equal((pendingVersion.definition as { nombre: string }).nombre, "Modificado después de proponer")
        assert.equal((await fetch(`${origin}/comunidad/versiones/${pending.versionId}/imagen`, { headers: { Cookie: cookie } })).status, 404)
        const review = await fetch(`${origin}/comunidad/admin/versiones/${pending.versionId}/imagen`, { headers: { Cookie: cookieFor(fixture.noTeam.id) } })
        assert.equal(review.status, 200)
        const reviewEtag = review.headers.get("etag")!
        await review.arrayBuffer()
        assert.equal((await fetch(`${origin}/comunidad/admin/versiones/${pending.versionId}/imagen`, { headers: { Cookie: cookieFor(fixture.noTeam.id), "If-None-Match": reviewEtag } })).status, 304)
      } finally {
        await db.communityContentBlock.deleteMany({ where: { version: { publicationId } } })
        await db.communityReview.deleteMany({ where: { publicationId } })
        await db.achievementDraft.deleteMany({ where: { originVersion: { publicationId } } })
        await db.communityProposal.deleteMany({ where: { teamId: fixture.team.id } })
        if (publicationId) {
          await db.communityAdoptionCopy.deleteMany({ where: { adoption: { publicationId } } })
          await db.userLogro.deleteMany({ where: { logro: { originVersion: { publicationId } } } })
          await db.logro.deleteMany({ where: { teamId: fixture.team.id, originVersion: { publicationId } } })
          await db.logro.deleteMany({ where: { teamId: fixture.otherTeam.id, originVersion: { publicationId } } })
          await db.communityAdoption.deleteMany({ where: { publicationId } })
          await db.communityVersionSport.deleteMany({ where: { version: { publicationId } } })
          await db.communityVersionCategory.deleteMany({ where: { version: { publicationId } } })
          await db.communityVersion.deleteMany({ where: { publicationId } })
          await db.communityPublication.delete({ where: { id: publicationId } })
        }
        if (raceTeamId) {
          await db.teamMembership.deleteMany({ where: { teamId: raceTeamId } })
          await db.team.delete({ where: { id: raceTeamId } })
        }
      }
    })
    await t.test("variación PLAYER conserva cuatro niveles propuestos hasta revisión administrativa", async () => {
      const sourceAsset = (await db.logro.findUniqueOrThrow({ where: { id: fixture.logro.id } })).imageAssetId!
      const levels = [
        { level: "BRONZE", targetValue: 1, totalPoints: 10 }, { level: "SILVER", targetValue: 3, totalPoints: 20 },
        { level: "GOLD", targetValue: 5, totalPoints: 30 }, { level: "PLATINUM", targetValue: 8, totalPoints: 40 },
      ] as const
      const configuration = { puntos: 40, scope: "SEASONAL", kind: "LEVELLED", targetValue: null, levels }
      const source = await db.logro.create({ data: { teamId: fixture.team.id, nombre: "Fuente multinivel", puntos: 40 } })
      const publication = await db.communityPublication.create({ data: { logroId: source.id } })
      const version = await db.communityVersion.create({ data: { publicationId: publication.id, version: 1, imageAssetId: sourceAsset, definition: { nombre: "Fuente multinivel", descripcion: "Definición original", criterios: ["Cumplir la meta"], isSecret: false, ...configuration } } })
      let draftId = "", proposalId = 0, resultId = 0
      const headers = (userId: number) => ({ Cookie: cookieFor(userId), Origin: "http://localhost:3000", "Content-Type": "application/json" })
      try {
        const variation = await fetch(`${api()}/comunidad/versiones/${version.id}/variacion`, { method: "POST", headers: headers(fixture.player.id), body: "{}" })
        assert.equal(variation.status, 201)
        const draft = await variation.json() as { id: string; version: number; purpose: string; fields: Record<string, unknown>; sourceConfiguration: unknown }
        draftId = draft.id
        assert.equal(draft.purpose, "PROPOSAL")
        assert.deepEqual(draft.sourceConfiguration, configuration)
        assert.equal("puntos" in draft.fields, false)
        const submitted = await fetch(`${api()}/propuestas`, { method: "POST", headers: headers(fixture.player.id), body: JSON.stringify({ borradorId: draft.id, version: draft.version }) })
        assert.equal(submitted.status, 201)
        const proposal = await submitted.json() as { id: number; sourceConfiguration: unknown }
        proposalId = proposal.id
        assert.deepEqual(proposal.sourceConfiguration, configuration)
        const accepted = await fetch(`${api()}/admin/propuestas/${proposal.id}/aceptar`, { method: "POST", headers: headers(fixture.admin.id), body: JSON.stringify({ ...configuration, isSecret: false }) })
        assert.equal(accepted.status, 200)
        const result = await accepted.json() as { logro: { id: number } }
        resultId = result.logro.id
        const resultLevels = await db.achievementLevel.findMany({ where: { logroId: resultId } })
        assert.deepEqual(levels.map(level => resultLevels.find(row => row.level === level.level) && ({ level: level.level, targetValue: resultLevels.find(row => row.level === level.level)!.targetValue, totalPoints: resultLevels.find(row => row.level === level.level)!.totalPoints })), levels)
        assert.equal(await db.userLogro.count({ where: { logroId: resultId } }), 0)
        assert.equal(await db.achievementProgress.count({ where: { logroId: resultId } }), 0)
      } finally {
        if (draftId) await db.achievementDraft.delete({ where: { id: draftId } })
        if (proposalId) await db.propuestaLogro.delete({ where: { id: proposalId } })
        if (resultId) { await db.achievementLevel.deleteMany({ where: { logroId: resultId } }); await db.logro.delete({ where: { id: resultId } }) }
        await db.communityVersion.delete({ where: { id: version.id } })
        await db.communityPublication.delete({ where: { id: publication.id } })
        await db.logro.delete({ where: { id: source.id } })
      }
    })
    await t.test("stop espera leases y cierra una sola vez el almacén", async () => {
      const lease = await runtime!.acquireReceipt()
      let finishHttp!: () => void
      const httpClosed = new Promise<void>((resolveClosed) => { finishHttp = resolveClosed })
      const stopping = runtime!.stop(() => httpClosed)
      assert.equal(lease.signal.aborted, true)
      assert.equal(runtime!.accepting(), false)
      lease.release()
      await delay(20)
      assert.equal(destroyed, 0, "S3 sigue abierto mientras termina el cierre HTTP")
      finishHttp()
      await stopping
      await runtime!.stop()
      assert.equal(destroyed, 1)
      const response = await upload()
      assert.equal(response.status, 503)
      await response.arrayBuffer()
    })
  } finally {
    await runtime?.stop()
    if (server) await new Promise<void>((resolveClosed) => server!.close(() => resolveClosed()))
    for (const key of keys) { await verifier.delete(key); assert.equal(await verifier.head(key), null) }
    await db.userLogro.deleteMany({ where: { logro: { teamId: fixture.team.id } } })
    await db.logro.deleteMany({ where: { teamId: fixture.team.id } })
    await db.team.updateMany({ where: { id: { in: [fixture.team.id, fixture.otherTeam.id] } }, data: { logoAssetId: null } })
    await db.mediaAssetCleanup.deleteMany({ where: { asset: { teamId: { in: [fixture.team.id, fixture.otherTeam.id] } } } })
    await db.mediaAsset.deleteMany({ where: { teamId: { in: [fixture.team.id, fixture.otherTeam.id] } } })
    await db.mediaJob.deleteMany({ where: { ownerId: { in: [fixture.admin.id, fixture.outsider.id] } } })
    if (runtime) await db.mediaRuntimeOwner.deleteMany({ where: { id: runtime.ownerId } })
    await db.teamMembership.deleteMany({ where: { teamId: { in: [fixture.team.id, fixture.otherTeam.id] } } })
    await db.team.deleteMany({ where: { id: { in: [fixture.team.id, fixture.otherTeam.id] } } })
    await db.user.deleteMany({ where: { id: { in: [fixture.admin.id, fixture.player.id, fixture.outsider.id, fixture.noTeam.id] } } })
    assert.equal(dirname(root), tempBase)
    assert.ok(root.startsWith(join(tempBase, "media-http-test-")))
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true })
    assert.deepEqual(await counts(), before)
    verifier.destroy()
    store.destroy()
    await Promise.all([db.$disconnect(), prisma.$disconnect()])
  }
})
