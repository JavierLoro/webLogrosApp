import assert from "node:assert/strict"
import { fork, ChildProcess } from "node:child_process"
import { randomUUID, createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import sharp from "sharp"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { objectStoreConfigFromEnv } from "../config/objectStoreEnv"
import { errorHandler } from "../middleware/errorHandler"
import { createAvatarRouter } from "../routes/avatars"
import { createMediaRouter } from "../routes/media"
import equiposRouter from "../routes/equipos"
import { createMediaRuntime, MediaRuntime } from "./mediaRuntime"
import { ObjectStore } from "./objectStore"
import { imageReferenceCount } from "./mediaTargets"
import { cleanupMediaAssetCleanup } from "./mediaAssetCleanup"
import prisma from "./prisma"

// 📚 HTTP, PostgreSQL, Sharp y S3 reales comprueban ámbitos, retención y caída de un proceso; solo los gates controlan el momento de la carrera.
test("avatares globales y de membresía: aislamiento, conservación y recuperación", { skip: process.env.MEDIA_AVATAR_TEST !== "1", timeout: 180_000 }, async t => {
  const database = new URL(DATABASE_URL)
  // 📚 Admitimos la QA conjunta en Docker sin permitir ejecutar fixtures sobre la base principal.
  assert.ok(
    (database.hostname === "127.0.0.1" && database.port === "55437" && database.pathname === "/weblogros_ui") ||
    (["127.0.0.1", "weblogros_db"].includes(database.hostname) && /^\/removalqa_joint_[a-z0-9_]+$/.test(database.pathname)),
    "base aislada de QA obligatoria",
  )
  const config = objectStoreConfigFromEnv()
  assert.ok(["127.0.0.1", "weblogros_media"].includes(new URL(config.endpoint).hostname))
  assert.equal(new URL(config.endpoint).port, "8333"); assert.equal(config.bucket, "lockerboard-media-dev")
  const db = prisma
  const counts = async () => ({ users: await db.user.count(), teams: await db.team.count(), members: await db.teamMembership.count(), jobs: await db.mediaJob.count(), assets: await db.mediaAsset.count(), cleanups: await db.mediaAssetCleanup.count(), owners: await db.mediaRuntimeOwner.count() })
  const before = await counts()
  assert.equal(await db.mediaJob.count({ where: { activeResourceKey: { not: null } } }), 0)
  const run = randomUUID()
  const users = await Promise.all(["owner", "admin", "other", "no-team"].map(name => db.user.create({ data: { email: `avatar-${name}-${run}@example.invalid`, password: "no-login-test", isSuperAdmin: name === "other", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
  const [owner, admin, other, noTeam] = users
  const teams = await Promise.all(["a", "b"].map(name => db.team.create({ data: { nombre: `Avatar ${name}`, slug: `avatar-${name}-${run}` } })))
  const [team, teamB] = teams
  const userIds = users.map(u => u.id), teamIds = teams.map(x => x.id)
  await db.teamMembership.createMany({ data: [{ userId: owner.id, teamId: team.id }, { userId: admin.id, teamId: team.id, role: "TEAM_ADMIN" }, { userId: owner.id, teamId: teamB.id }, { userId: other.id, teamId: teamB.id, role: "TEAM_ADMIN" }] })
  const membership = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: owner.id, teamId: team.id } } })
  const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), "media-avatar-test-")))
  const verifier = new ObjectStore(config)
  const keys = new Set<string>()
  const runtimeOwners = new Set<string>()
  let runtime: MediaRuntime | null = null
  const getRuntime = (): MediaRuntime | null => runtime
  let beforePut: (() => Promise<void>) | null = null
  let child: ChildProcess | undefined
  const start = async () => {
    const store = new ObjectStore(config)
    runtime = await createMediaRuntime({ db, temporaryRoot: root, pollIntervalMs: 100, allowedOrigins: ["http://localhost:3000"], store: {
      async put(key, bytes, type) { keys.add(key); await beforePut?.(); await store.put(key, bytes, type) },
      head: store.head.bind(store), get: store.get.bind(store), delete: store.delete.bind(store), destroy: store.destroy.bind(store),
    } })
    runtimeOwners.add(runtime.ownerId)
  }
  const app = express()
  app.use(express.json(), cookieParser())
  app.use(createAvatarRouter({ global: true, db, getRuntime: () => runtime }))
  app.use("/equipos/:slug", createAvatarRouter({ db, getRuntime: () => runtime }), createMediaRouter({ db, getRuntime: () => runtime }), equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const globalPath = `/usuarios/${owner.id}/avatar`
  const tenantBase = `/equipos/${team.slug}`
  const memberPath = `${tenantBase}/jugadores/${owner.id}/avatar`
  const headers = (id = owner.id) => ({ Cookie: `auth_token=${jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: "5m" })}`, Origin: "http://localhost:3000" })
  const form = (bytes: Buffer) => { const data = new FormData(); data.set("image", new Blob([Uint8Array.from(bytes)], { type: "image/png" }), "avatar.png"); return data }
  const upload = (path: string, bytes: Buffer, id = owner.id) => fetch(`${base}${path}`, { method: "POST", headers: headers(id), body: form(bytes) })
  const wait = async <T>(read: () => Promise<T | false | null | undefined>): Promise<T> => {
    for (let attempt = 0; attempt < 500; attempt++) { const value = await read(); if (value) return value; await delay(20) }
    throw new Error("La operación avatar no terminó en 10s")
  }
  const terminal = (id: string) => wait(async () => { const job = await db.mediaJob.findUniqueOrThrow({ where: { id } }); return ["SUCCEEDED", "FAILED", "CANCELED", "INTERRUPTED"].includes(job.status) ? job : null })
  const publish = async (path: string, bytes: Buffer, id = owner.id) => { const response = await upload(path, bytes, id); assert.equal(response.status, 202); const { job } = await response.json() as { job: { id: string } }; assert.equal((await terminal(job.id)).status, "SUCCEEDED"); return job.id }
  const status = async (path: string, id = owner.id, method = "GET") => { const response = await fetch(`${base}${path}`, { method, headers: headers(id) }); await response.arrayBuffer(); return response.status }
  const png = await sharp({ create: { width: 600, height: 600, channels: 4, background: "#77553380" } }).png().toBuffer()
  let globalJob = "", memberJob = ""
  try {
    await start()
    await t.test("avatar global sin equipo, permisos de dueño y variantes privadas 256/96", async () => {
      const noTeamJob = await publish(`/usuarios/${noTeam.id}/avatar`, png, noTeam.id)
      assert.equal((await db.mediaJob.findUniqueOrThrow({ where: { id: noTeamJob } })).teamId, null)
      globalJob = await publish(globalPath, png)
      for (const id of [admin.id, other.id, noTeam.id]) {
        assert.equal(await status(globalPath, id), id === noTeam.id ? 403 : 200)
        const response = await upload(globalPath, png, id); assert.equal(response.status, 403); await response.arrayBuffer()
        assert.equal(await status(globalPath, id, "DELETE"), 403)
        assert.equal(await status(`${globalPath}/estado`, id), 403)
        assert.equal(await status(`/media/trabajos/${globalJob}`, id), 404)
        assert.equal(await status(`/media/trabajos/${globalJob}/cancelar`, id, "POST"), 404)
      }
      assert.equal(await status(globalPath, 2147483647), 401)
      const anon = await fetch(`${base}${globalPath}`, { headers: { "If-None-Match": "*" } }); assert.equal(anon.status, 401); await anon.arrayBuffer()
      for (const size of [96, 256]) {
        const image = await fetch(`${base}${globalPath}?size=${size}`, { headers: headers(admin.id) })
        assert.equal(image.status, 200)
        assert.equal(image.headers.get("cache-control"), "private, no-cache")
        assert.equal(image.headers.get("vary"), "Cookie")
        const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata()
        assert.equal(metadata.width, size); assert.equal(metadata.height, size); assert.equal(metadata.hasAlpha, true)
        const cached = await fetch(`${base}${globalPath}?size=${size}`, { headers: { ...headers(admin.id), "If-None-Match": image.headers.get("etag")! } })
        assert.equal(cached.status, 304)
      }
      assert.equal(await status(`${globalPath}?size=512`), 400)
      const state = await (await fetch(`${base}${globalPath}/estado`, { headers: headers() })).json() as any
      assert.equal(state.job.id, globalJob); assert.equal(state.imageReady, true); assert.equal(state.busy, false)
      assert.equal(JSON.stringify(state).includes("media/users/"), false)
      const assetId = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId!
      assert.equal(JSON.stringify(state).includes(assetId), false)
      await assert.rejects(db.user.update({ where: { id: other.id }, data: { avatarAssetId: assetId } }))
      await assert.rejects(db.teamMembership.update({ where: { id: membership.id }, data: { avatarAssetId: assetId } }))
    })
    await t.test("específico: propietario PLAYER, lectura contextual y aislamiento de jobs", async () => {
      memberJob = await publish(memberPath, png)
      assert.equal(await status(memberPath, admin.id), 200)
      for (const id of [other.id, noTeam.id]) assert.equal(await status(memberPath, id), 403)
      const response = await upload(memberPath, png, admin.id); assert.equal(response.status, 403); await response.arrayBuffer()
      assert.equal(await status(memberPath, admin.id, "DELETE"), 403)
      assert.equal(await status(`/media/trabajos/${memberJob}`), 404)
      assert.equal(await status(`${tenantBase}/media/trabajos/${globalJob}`), 404)
      assert.equal(await status(`/media/trabajos/${memberJob}/cancelar`, owner.id, "POST"), 404)
      const assetId = (await db.teamMembership.findUniqueOrThrow({ where: { id: membership.id } })).avatarAssetId!
      const otherMember = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: owner.id, teamId: teamB.id } } })
      await assert.rejects(db.teamMembership.update({ where: { id: otherMember.id }, data: { avatarAssetId: assetId } }))
      await assert.rejects(db.user.update({ where: { id: owner.id }, data: { avatarAssetId: assetId } }))
    })
    await t.test("archivo y reingreso conservan exactamente membresía, asset y bytes", async () => {
      const old = await db.teamMembership.findUniqueOrThrow({ where: { id: membership.id } })
      const digest = async () => createHash("sha256").update(Buffer.from(await (await fetch(`${base}${memberPath}`, { headers: headers(admin.id) })).arrayBuffer())).digest("hex")
      const hash = await digest()
      assert.equal(await status(`${tenantBase}/salir`, owner.id, "POST"), 200)
      assert.equal(await status(memberPath), 403)
      assert.equal(await status(memberPath, admin.id), 200)
      assert.equal(await status(globalPath), 200)
      assert.equal(await imageReferenceCount(db, old.avatarAssetId!), 1)
      assert.equal(await digest(), hash)
      assert.equal(await status(`${tenantBase}/admin/jugadores/${owner.id}/reactivar`, admin.id, "POST"), 200)
      assert.deepEqual(await db.teamMembership.findUnique({ where: { id: membership.id } }), old)
      assert.equal(await digest(), hash)
      const general = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId
      assert.equal(await status(memberPath, owner.id, "DELETE"), 204)
      assert.equal(await status(memberPath), 404)
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId, general)
      assert.equal(await status(globalPath), 200)
    })
    await t.test("backend rechaza imagen no cuadrada y conserva anterior", async () => {
      const old = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId
      const landscape = await sharp({ create: { width: 300, height: 200, channels: 3, background: "red" } }).jpeg().toBuffer()
      const response = await upload(globalPath, landscape); assert.equal(response.status, 202)
      const result = await terminal((await response.json() as { job: { id: string } }).job.id)
      assert.equal(result.status, "FAILED"); assert.equal(result.failureCode, "AVATAR_CROP_REQUIRED")
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId, old)
    })
    await t.test("cancelar publicación global mantiene anterior y bloquear retirada evita reapariciones", async () => {
      const old = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId
      let entered!: () => void, release!: () => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>(resolve => { release = resolve })
      beforePut = async () => { entered(); await gate }
      try {
        const response = await upload(globalPath, png); assert.equal(response.status, 202)
        const jobId = (await response.json() as { job: { id: string } }).job.id
        await Promise.race([started, delay(10_000).then(() => { throw new Error("PUT no empezó") })])
        assert.equal(await status(globalPath, owner.id, "DELETE"), 409)
        assert.equal(await status(`/media/trabajos/${jobId}/cancelar`, owner.id, "POST"), 202)
        release()
        assert.equal((await terminal(jobId)).status, "CANCELED")
        assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId, old)
      } finally { release(); beforePut = null }
    })
    await t.test("reemplazo pequeño no amplía, limpia anterior y retirada conserva específico", async () => {
      await publish(memberPath, png)
      const old = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId!
      const tiny = await sharp({ create: { width: 48, height: 48, channels: 3, background: "green" } }).jpeg().toBuffer()
      await publish(globalPath, tiny)
      const assetId = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId!
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
      assert.equal((asset.variants as unknown[]).length, 1)
      const image = await fetch(`${base}${globalPath}?size=256`, { headers: headers() })
      const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata()
      assert.equal(metadata.width, 48); assert.equal(metadata.height, 48)
      await wait(async () => (await db.mediaAssetCleanup.findUnique({ where: { assetId: old } }))?.status === "COMPLETE")
      for (const { key } of (await db.mediaAsset.findUniqueOrThrow({ where: { id: old } })).variants as Array<{ key: string }>) assert.equal(await verifier.head(key), null)
      assert.equal(await status(globalPath, owner.id, "DELETE"), 204)
      assert.equal(await status(globalPath, owner.id, "DELETE"), 204)
      assert.equal(await status(memberPath), 200)
    })
    await t.test("caída real durante publicación global recupera STAGING sin perder el avatar vigente", async () => {
      await publish(globalPath, png)
      const old = (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId
      await runtime!.stop(); runtime = null
      child = fork(join(__dirname, "../experiments/mediaRecoveryCrashProbe.js"), [], { env: { ...process.env, MEDIA_RECOVERY_CRASH_PROBE: "1" }, stdio: ["ignore", "ignore", "ignore", "ipc"] })
      const reached = new Promise<void>((resolve, reject) => {
        child!.on("message", (message: { stage?: string; runtimeOwnerId?: string }) => {
          if (message.runtimeOwnerId) runtimeOwners.add(message.runtimeOwnerId)
          if (message.stage === "publishing") resolve()
          if (message.stage === "failed") reject(new Error("Falló el actor de caída"))
        })
        child!.once("error", reject)
      })
      child.send({ stage: "publishing", temporaryRoot: root, ownerId: owner.id, userAvatar: true })
      await Promise.race([reached, delay(15_000).then(() => { throw new Error("El actor no alcanzó STAGING") })])
      const job = await db.mediaJob.findFirstOrThrow({ where: { ownerId: owner.id, teamId: null, status: "PUBLISHING" }, include: { asset: true } })
      assert.equal(job.asset!.state, "STAGING")
      for (const { key } of job.asset!.variants as Array<{ key: string }>) keys.add(key)
      const exited = once(child, "exit"); child.kill("SIGKILL"); await exited; child = undefined
      await start()
      assert.equal((await terminal(job.id)).status, "INTERRUPTED")
      const cleanup = await wait(() => db.mediaAssetCleanup.findUnique({ where: { assetId: job.asset!.id } }))
      await cleanupMediaAssetCleanup(cleanup.id, verifier, db)
      assert.equal((await db.mediaAssetCleanup.findUniqueOrThrow({ where: { id: cleanup.id } })).status, "COMPLETE")
      for (const { key } of job.asset!.variants as Array<{ key: string }>) assert.equal(await verifier.head(key), null)
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId, old)
      assert.equal(await status(globalPath), 200)
    })
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const exited = once(child, "exit"); child.kill("SIGKILL"); await exited }
    await getRuntime()?.stop()
    await new Promise<void>(resolve => server.close(() => resolve()))
    for (const asset of await db.mediaAsset.findMany({ where: { job: { ownerId: { in: userIds } } } })) for (const { key } of asset.variants as Array<{ key: string }>) keys.add(key)
    for (const key of keys) { await verifier.delete(key); assert.equal(await verifier.head(key), null) }
    await db.user.updateMany({ where: { id: { in: userIds } }, data: { avatarAssetId: null } })
    await db.teamMembership.updateMany({ where: { userId: { in: userIds } }, data: { avatarAssetId: null } })
    await db.mediaAssetCleanup.deleteMany({ where: { asset: { job: { ownerId: { in: userIds } } } } })
    await db.mediaAsset.deleteMany({ where: { job: { ownerId: { in: userIds } } } })
    await db.mediaJob.deleteMany({ where: { ownerId: { in: userIds } } })
    await db.mediaRuntimeOwner.deleteMany({ where: { id: { in: [...runtimeOwners] } } })
    await db.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.team.deleteMany({ where: { id: { in: teamIds } } })
    await db.user.deleteMany({ where: { id: { in: userIds } } })
    assert.equal(await realpath(root), root)
    assert.ok(root.startsWith(join(await realpath(tmpdir()), "media-avatar-test-")))
    await rm(root, { recursive: true })
    assert.deepEqual(await counts(), before)
    verifier.destroy()
    await db.$disconnect()
  }
})
