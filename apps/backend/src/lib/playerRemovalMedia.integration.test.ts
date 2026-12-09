import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { test } from "node:test"
import cookieParser from "cookie-parser"
import express from "express"
import jwt from "jsonwebtoken"
import sharp from "sharp"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { objectStoreConfigFromEnv } from "../config/objectStoreEnv"
import { errorHandler } from "../middleware/errorHandler"
import { createAvatarRouter } from "../routes/avatars"
import equiposRouter from "../routes/equipos"
import { cleanupMediaAssetCleanup } from "./mediaAssetCleanup"
import { createMediaAbandonedCleanup } from "./mediaAbandonedCleanup"
import { createMediaRuntime, type MediaRuntime } from "./mediaRuntime"
import { ObjectStore } from "./objectStore"
import prisma from "./prisma"

// 📚 S3 real prueba los bytes; una barrera controla la carrera y un fallo puntual comprueba el reintento durable.
test("eliminar con S3 real: limpieza reintentable y publicación tardía", {
  skip: process.env.PLAYER_REMOVAL_MEDIA_TEST !== "1", timeout: 90_000,
}, async t => {
  const database = new URL(DATABASE_URL)
  assert.ok(["127.0.0.1", "weblogros_db"].includes(database.hostname))
  assert.match(database.pathname, /^\/removalqa_joint_[a-z0-9_]+$/)
  const config = objectStoreConfigFromEnv()
  assert.ok(["127.0.0.1", "weblogros_media"].includes(new URL(config.endpoint).hostname))
  assert.equal(new URL(config.endpoint).port, "8333")
  assert.equal(config.bucket, "lockerboard-media-dev")
  const db = prisma
  assert.equal(await db.mediaJob.count({ where: { activeResourceKey: { not: null } } }), 0)
  const before = { users: await db.user.count(), teams: await db.team.count(), jobs: await db.mediaJob.count(), assets: await db.mediaAsset.count() }
  const run = randomUUID()
  const users = await Promise.all(["owner", "player"].map(name => db.user.create({ data: {
    email: `removal-media-${name}-${run}@example.invalid`, password: "no-login-test",
    firstName: "Prueba", firstSurname: name, globalAlias: `${name}-${run}`,
    ageDeclaredAt: new Date(), agePolicyVersion: "16-v1",
  } })))
  const [owner, player] = users
  const userIds = users.map(user => user.id)
  const teams = await Promise.all(["a", "b"].map(name => db.team.create({ data: {
    nombre: `Removal media ${name}`, slug: `removal-media-${name}-${run}`, ownerUserId: owner.id,
  } })))
  const [team, otherTeam] = teams
  const teamIds = teams.map(row => row.id)
  await db.teamMembership.createMany({ data: teams.flatMap(row => [
    { userId: owner.id, teamId: row.id, role: "TEAM_ADMIN" as const },
    { userId: player.id, teamId: row.id, role: "PLAYER" as const },
  ]) })
  const member = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: team.id } } })
  const otherMember = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: otherTeam.id } } })
  const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), "removal-media-test-")))
  const verifier = new ObjectStore(config)
  const keys = new Set<string>(), lateKeys = new Set<string>(), runtimeIds = new Set<string>()
  let runtime: MediaRuntime | null = null
  const currentRuntime = (): MediaRuntime | null => runtime
  let afterPut: (() => Promise<void>) | null = null
  let release: (() => void) | undefined
  const start = async () => {
    const store = new ObjectStore(config)
    runtime = await createMediaRuntime({ db, temporaryRoot: root, pollIntervalMs: 100, allowedOrigins: ["http://localhost:3000"], store: {
      async put(key, bytes, type) {
        keys.add(key)
        await store.put(key, bytes, type)
        if (afterPut && key.startsWith("media/")) { lateKeys.add(key); await afterPut() }
      },
      head: store.head.bind(store), get: store.get.bind(store), delete: store.delete.bind(store), destroy: store.destroy.bind(store),
    } })
    runtimeIds.add(runtime.ownerId)
  }
  const app = express()
  app.use(express.json(), cookieParser())
  app.use(createAvatarRouter({ global: true, db, getRuntime: () => runtime }))
  app.use("/equipos/:slug", createAvatarRouter({ db, getRuntime: () => runtime }), equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const headers = (id: number) => ({ Cookie: `auth_token=${jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: "5m" })}`, Origin: "http://localhost:3000" })
  const png = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#775533" } }).png().toBuffer()
  const path = `/equipos/${team.slug}/jugadores/${player.id}/avatar`
  const wait = async <T>(read: () => Promise<T | null | false>): Promise<T> => {
    for (let attempt = 0; attempt < 500; attempt++) { const value = await read(); if (value) return value; await delay(20) }
    throw new Error("La operación multimedia no terminó en 10s")
  }
  const terminal = (id: string) => wait(async () => {
    const job = await db.mediaJob.findUniqueOrThrow({ where: { id } })
    return ["SUCCEEDED", "FAILED", "CANCELED"].includes(job.status) ? job : null
  })
  const upload = async (target: string) => {
    const data = new FormData(); data.set("image", new Blob([Uint8Array.from(png)], { type: "image/png" }), "synthetic.png")
    const response = await fetch(base + target, { method: "POST", headers: headers(player.id), body: data })
    assert.equal(response.status, 202)
    return (await response.json() as { job: { id: string } }).job.id
  }
  const remove = async (membershipId: number) => {
    const response = await fetch(`${base}/equipos/${team.slug}/admin/jugadores/${player.id}/eliminar`, {
      method: "POST", headers: { ...headers(owner.id), "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true, expectedMembershipId: membershipId }),
    })
    await response.arrayBuffer(); assert.equal(response.status, 200)
  }
  const digest = async (assetId: string) => {
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
    const values = []
    for (const { key } of asset.variants as Array<{ key: string }>) {
      const object = await verifier.get(key); assert.ok(object)
      const chunks = []; for await (const chunk of object.body) chunks.push(Buffer.from(chunk))
      values.push(createHash("sha256").update(Buffer.concat(chunks)).digest("hex"))
    }
    return values
  }
  try {
    await start()
    for (const target of [`/usuarios/${player.id}/avatar`, path, `/equipos/${otherTeam.slug}/jugadores/${player.id}/avatar`]) {
      assert.equal((await terminal(await upload(target))).status, "SUCCEEDED")
    }
    const generalId = (await db.user.findUniqueOrThrow({ where: { id: player.id } })).avatarAssetId!
    const foreignId = (await db.teamMembership.findUniqueOrThrow({ where: { id: otherMember.id } })).avatarAssetId!
    const specificId = (await db.teamMembership.findUniqueOrThrow({ where: { id: member.id } })).avatarAssetId!
    const generalBytes = await digest(generalId), foreignBytes = await digest(foreignId)
    await t.test("el barrido real a 25h retira un temporal huérfano y conserva el avatar archivado", async () => {
      const specificBytes = await digest(specificId)
      const archived = await fetch(`${base}/equipos/${team.slug}/admin/jugadores/${player.id}/archivar`, {
        method: "POST", headers: { ...headers(owner.id), "Content-Type": "application/json" }, body: JSON.stringify({ expectedMembershipId: member.id }),
      })
      await archived.arrayBuffer(); assert.equal(archived.status, 200)
      const previous = await db.mediaRuntimeOwner.create({ data: { hostId: hostname(), processId: process.pid, temporaryRoot: root, closedAt: new Date() } })
      runtimeIds.add(previous.id)
      const orphan = randomUUID(), workspace = join(root, orphan)
      await mkdir(workspace)
      await writeFile(join(workspace, ".receipt-owner.json"), JSON.stringify({ jobId: orphan, runtimeOwnerId: previous.id, receiptToken: randomUUID() }))
      await writeFile(join(workspace, "input.tmp"), "synthetic-owned-orphan")
      // 📚 Solo se adelanta el reloj de la prueba: el borrado y la verificación de referencias son reales.
      const sweep = await createMediaAbandonedCleanup({ now: () => new Date(Date.now() + 25 * 3600_000) })({
        temporaryRoot: root, currentOwnerId: currentRuntime()!.ownerId, getProtectedJobIds: () => [], getActiveReceiptIds: () => [],
      }, db)
      assert.equal(sweep.errors, 0); assert.equal(sweep.cleaned, 1)
      await assert.rejects(stat(workspace), { code: "ENOENT" })
      const archivedMember = await db.teamMembership.findUniqueOrThrow({ where: { id: member.id } })
      assert.ok(archivedMember.archivedAt); assert.equal(archivedMember.avatarAssetId, specificId)
      assert.deepEqual(await digest(specificId), specificBytes); assert.deepEqual(await digest(generalId), generalBytes)
      const reactivated = await fetch(`${base}/equipos/${team.slug}/admin/jugadores/${player.id}/reactivar`, {
        method: "POST", headers: { ...headers(owner.id), "Content-Type": "application/json" }, body: JSON.stringify({ expectedMembershipId: member.id }),
      })
      await reactivated.arrayBuffer(); assert.equal(reactivated.status, 200)
      assert.equal((await db.teamMembership.findUniqueOrThrow({ where: { id: member.id } })).avatarAssetId, specificId)
    })
    // 📚 Sin el barrido automático podemos observar el primer fallo antes del reintento, sin detener S3 ni otros servicios.
    await runtime!.stop(); runtime = null
    await t.test("el fallo remoto deja la baja confirmada y el diario pendiente; el reintento borra solo la específica", async () => {
      await remove(member.id)
      assert.equal(await db.teamMembership.findUnique({ where: { id: member.id } }), null)
      const cleanup = await db.mediaAssetCleanup.findUniqueOrThrow({ where: { assetId: specificId } })
      assert.ok((await digest(specificId)).length > 0)
      let failed = false
      const result = await cleanupMediaAssetCleanup(cleanup.id, {
        head: verifier.head.bind(verifier),
        async delete(key) {
          if (!failed) { failed = true; throw new Error("synthetic-delete-failure") }
          await verifier.delete(key)
        },
      }, db)
      assert.equal(failed, true); assert.equal(result.status, "PENDING")
      const pending = await db.mediaAssetCleanup.findUniqueOrThrow({ where: { id: cleanup.id } })
      assert.equal(pending.lastErrorCode, "OBJECT_CLEANUP_FAILED"); assert.equal(pending.attempts, 1)
      assert.equal(await db.teamMembership.findUnique({ where: { id: member.id } }), null)
      assert.equal((await cleanupMediaAssetCleanup(cleanup.id, verifier, db)).status, "COMPLETE")
      for (const key of cleanup.keys) assert.equal(await verifier.head(key), null)
      assert.deepEqual(await digest(generalId), generalBytes); assert.deepEqual(await digest(foreignId), foreignBytes)
    })
    await t.test("un PUT que termina después de eliminar no publica y sus objetos quedan limpiados", async () => {
      const fresh = await db.teamMembership.create({ data: { teamId: team.id, userId: player.id } })
      assert.notEqual(fresh.id, member.id)
      await start()
      let entered!: () => void
      const reached = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>(resolve => { release = resolve })
      afterPut = async () => { entered(); await gate }
      const jobId = await upload(path)
      await Promise.race([reached, delay(10_000).then(() => { throw new Error("El PUT no alcanzó la barrera") })])
      assert.ok(lateKeys.size > 0)
      for (const key of lateKeys) assert.ok(await verifier.head(key))
      await remove(fresh.id)
      assert.equal(await db.teamMembership.findUnique({ where: { id: fresh.id } }), null)
      release!(); afterPut = null
      assert.equal((await terminal(jobId)).status, "CANCELED")
      await currentRuntime()!.stop(); runtime = null
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { jobId } })
      assert.equal(asset.state, "RETIRED")
      const cleanup = await db.mediaAssetCleanup.findUniqueOrThrow({ where: { assetId: asset.id } })
      assert.equal((await cleanupMediaAssetCleanup(cleanup.id, verifier, db)).status, "COMPLETE")
      for (const key of lateKeys) assert.equal(await verifier.head(key), null)
      assert.equal(await db.teamMembership.findUnique({ where: { id: fresh.id } }), null)
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: player.id } })).avatarAssetId, generalId)
      assert.equal((await db.teamMembership.findUniqueOrThrow({ where: { id: otherMember.id } })).avatarAssetId, foreignId)
      assert.deepEqual(await digest(generalId), generalBytes); assert.deepEqual(await digest(foreignId), foreignBytes)
    })
  } finally {
    release?.(); afterPut = null
    await currentRuntime()?.stop()
    await new Promise<void>(resolve => server.close(() => resolve()))
    for (const asset of await db.mediaAsset.findMany({ where: { job: { ownerId: { in: userIds } } } })) {
      for (const { key } of asset.variants as Array<{ key: string }>) keys.add(key)
    }
    for (const key of keys) { await verifier.delete(key); assert.equal(await verifier.head(key), null) }
    await db.user.updateMany({ where: { id: { in: userIds } }, data: { avatarAssetId: null } })
    await db.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.mediaAssetCleanup.deleteMany({ where: { asset: { job: { ownerId: { in: userIds } } } } })
    await db.mediaAsset.deleteMany({ where: { job: { ownerId: { in: userIds } } } })
    await db.mediaJob.deleteMany({ where: { ownerId: { in: userIds } } })
    await db.mediaOrphanCleanup.deleteMany({ where: { temporaryRoot: root } })
    await db.mediaRuntimeOwner.deleteMany({ where: { id: { in: [...runtimeIds] } } })
    await db.team.deleteMany({ where: { id: { in: teamIds } } })
    await db.user.deleteMany({ where: { id: { in: userIds } } })
    assert.ok(root.startsWith(join(await realpath(tmpdir()), "removal-media-test-")))
    await rm(root, { recursive: true })
    assert.deepEqual({ users: await db.user.count(), teams: await db.team.count(), jobs: await db.mediaJob.count(), assets: await db.mediaAsset.count() }, before)
    verifier.destroy(); await db.$disconnect()
  }
})
