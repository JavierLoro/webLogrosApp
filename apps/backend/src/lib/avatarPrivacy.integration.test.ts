import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import sharp from "sharp"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import { createAvatarRouter } from "../routes/avatars"
import prisma from "./prisma"
import { imageTargetKey, type ImageTarget } from "./mediaTargets"
import type { MediaRuntimePort } from "./mediaRuntime"

// 📚 PostgreSQL y HTTP reales prueban permisos y caché; el almacén en memoria evita tocar S3 o repetir cargas.
test("privacidad de avatares: equipo común, respaldo contextual y pérdida de permiso", {
  skip: process.env.AVATAR_PRIVACY_TEST !== "1", timeout: 60_000,
}, async t => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/identityqa_avatar_[a-z0-9_]+$/, "base vacía QA obligatoria")
  const run = randomUUID()
  const userIds: number[] = [], teamIds: number[] = [], assetIds: string[] = [], jobIds: string[] = []
  const objects = new Map<string, Buffer>()
  let storeReads = 0
  const runtime: MediaRuntimePort = {
    ownerId: randomUUID(), temporaryRoot: "/unused-avatar-privacy", allowedOrigins: [],
    accepting: () => true, wake() {},
    async acquireReceipt() { throw new Error("La prueba no admite uploads") },
    store: {
      async put() { throw new Error("La prueba no escribe objetos") },
      async delete() { throw new Error("La prueba no elimina objetos") },
      async head(key) { storeReads++; const body = objects.get(key); return body ? { contentType: "image/png", contentLength: body.length } : null },
      async get(key) { storeReads++; const body = objects.get(key); return body ? { contentType: "image/png", contentLength: body.length, body: Readable.from([body]) } : null },
    },
  }
  const app = express()
  app.use(cookieParser())
  app.use(createAvatarRouter({ global: true, getRuntime: () => runtime }))
  app.use("/equipos/:slug", createAvatarRouter({ getRuntime: () => runtime }))
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const call = async (path: string, actor?: number, etag?: string, method = "GET") => {
    const response = await fetch(base + path, { method, headers: {
      ...(actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET, { expiresIn: "5m" })}` } : {}),
      ...(etag ? { "If-None-Match": etag } : {}),
    } })
    return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) }
  }
  const makeAsset = async (target: ImageTarget, ownerId: number, color: string) => {
    const variants = []
    for (const size of [96, 256]) {
      const bytes = await sharp({ create: { width: size, height: size, channels: 4, background: color } }).png().toBuffer()
      const key = `avatar-privacy-${run}/${randomUUID()}/${size}.png`
      objects.set(key, bytes)
      variants.push({ key, filename: `image-${size}x${size}.png`, size: bytes.length, width: size, height: size, format: "png", sha256: createHash("sha256").update(bytes).digest("hex") })
    }
    const job = await prisma.mediaJob.create({ data: { ownerId, teamId: target.teamId, resourceKey: imageTargetKey(target), status: "SUCCEEDED", completedAt: new Date(), imageKind: "avatar" } })
    jobIds.push(job.id)
    const asset = await prisma.mediaAsset.create({ data: { jobId: job.id, teamId: target.teamId, globalOwnerId: target.kind === "userAvatar" ? ownerId : null, state: "READY", variants } })
    assetIds.push(asset.id)
    return { asset, variants }
  }
  try {
    const users = []
    for (const label of ["owner", "peer", "admin", "foreign", "no-team", "platform", "archived"]) {
      const user = await prisma.user.create({ data: { email: `avatar-privacy-${run}-${label}@example.invalid`, password: "no-login-test", isSuperAdmin: label === "platform", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
      users.push(user); userIds.push(user.id)
    }
    const [owner, peer, admin, foreign, noTeam, platform, archived] = users
    const teamA = await prisma.team.create({ data: { slug: `avatar-privacy-${run}-a`, nombre: "Avatar A" } }); teamIds.push(teamA.id)
    const teamB = await prisma.team.create({ data: { slug: `avatar-privacy-${run}-b`, nombre: "Avatar B" } }); teamIds.push(teamB.id)
    await prisma.teamMembership.createMany({ data: [
      { userId: owner.id, teamId: teamA.id }, { userId: peer.id, teamId: teamA.id },
      { userId: admin.id, teamId: teamA.id, role: "TEAM_ADMIN" },
      { userId: archived.id, teamId: teamA.id, archivedAt: new Date() },
      { userId: owner.id, teamId: teamB.id }, { userId: foreign.id, teamId: teamB.id, role: "TEAM_ADMIN" },
    ] })
    const membership = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: owner.id, teamId: teamA.id } } })
    const general = await makeAsset({ kind: "userAvatar", teamId: null, id: owner.id }, owner.id, "#ed0014")
    const specific = await makeAsset({ kind: "memberAvatar", teamId: teamA.id, id: membership.id }, owner.id, "#006688")
    await prisma.user.update({ where: { id: owner.id }, data: { avatarAssetId: general.asset.id } })
    await prisma.teamMembership.update({ where: { id: membership.id }, data: { avatarAssetId: specific.asset.id } })
    const global = `/usuarios/${owner.id}/avatar`
    const scoped = `/equipos/${teamA.slug}/jugadores/${owner.id}/avatar`
    const otherScoped = `/equipos/${teamB.slug}/jugadores/${owner.id}/avatar`
    const fallback = scoped + "?fallback=general"

    await t.test("global: propietario, miembros activos y variantes 96/256; sin acceso ajeno", async () => {
      for (const actor of [owner.id, peer.id, admin.id, foreign.id]) assert.equal((await call(global, actor)).status, 200)
      for (const actor of [noTeam.id, platform.id, archived.id, undefined]) {
        const before = storeReads
        const result = await call(global, actor, "*")
        assert.equal(result.status, actor ? 403 : 401)
        assert.equal(result.headers.get("cache-control"), "no-store")
        assert.ok(!result.headers.get("etag")?.includes(general.asset.id), "el ETag automático del error JSON no identifica la imagen")
        assert.equal(storeReads, before, "sin lectura de objeto antes del permiso")
        assert.equal((await call(global, actor, "*", "HEAD")).status, actor ? 403 : 401)
      }
      for (const size of [96, 256]) {
        const result = await call(global + `?size=${size}`, peer.id)
        assert.equal(result.status, 200)
        assert.equal(result.headers.get("vary"), "Cookie")
        assert.equal(result.headers.get("cache-control"), "private, no-cache")
        assert.equal((await sharp(result.body).metadata()).width, size)
        assert.equal((await call(global + `?size=${size}`, peer.id, result.headers.get("etag")!)).status, 304)
      }
    })

    await t.test("respaldo tenant prioriza específica y no permite saltar de equipo", async () => {
      const first = await call(fallback, peer.id)
      assert.equal(first.status, 200)
      assert.equal(createHash("sha256").update(first.body).digest("hex"), specific.variants[1].sha256)
      // 📚 Compartir B permite ver la general, pero no autoriza la URL o foto específica de A.
      assert.equal((await call(global, foreign.id)).status, 200)
      assert.equal((await call(fallback, foreign.id, first.headers.get("etag")!)).status, 403)
      assert.equal((await call(fallback, platform.id)).status, 403)
      await prisma.teamMembership.update({ where: { id: membership.id }, data: { avatarAssetId: null } })
      assert.equal((await call(scoped, peer.id)).status, 404, "el contrato sin fallback sigue siendo específico")
      const inherited = await call(fallback, peer.id)
      assert.equal(inherited.status, 200)
      assert.equal(createHash("sha256").update(inherited.body).digest("hex"), general.variants[1].sha256)
      assert.equal((await call(otherScoped + "?fallback=general", foreign.id)).status, 200)
      assert.equal((await call(fallback + "&size=96", peer.id)).status, 200)
      await prisma.user.update({ where: { id: owner.id }, data: { avatarAssetId: null } })
      assert.equal((await call(fallback, peer.id)).status, 404, "sin ambas fotos el cliente utiliza iniciales")
      await prisma.user.update({ where: { id: owner.id }, data: { avatarAssetId: general.asset.id } })
    })

    await t.test("parámetros y gestión: ningún administrador modifica o consulta estado ajeno", async () => {
      for (const query of ["fallback=otro", "fallback=", "fallback=general&fallback=general", "size=512"]) assert.equal((await call(scoped + "?" + query, admin.id)).status, 400)
      assert.equal((await call(global + "?fallback=general", owner.id)).status, 400)
      for (const actor of [peer.id, admin.id, foreign.id, noTeam.id, platform.id]) {
        for (const method of ["POST", "DELETE"]) assert.equal((await call(global, actor, undefined, method)).status, 403)
        assert.equal((await call(global + "/estado", actor)).status, 403)
      }
      for (const method of ["POST", "DELETE"]) assert.equal((await call(scoped, admin.id, undefined, method)).status, 403)
      const state = await call(global + "/estado", owner.id)
      assert.equal(state.status, 200)
      assert.equal(JSON.parse(state.body.toString()).imageReady, true)
    })

    await t.test("perder membresía revoca GET y HEAD antes de un posible 304", async () => {
      const prior = await call(global, peer.id)
      await prisma.teamMembership.update({ where: { userId_teamId: { userId: peer.id, teamId: teamA.id } }, data: { archivedAt: new Date() } })
      const before = storeReads
      const denied = await call(global, peer.id, prior.headers.get("etag")!)
      assert.equal(denied.status, 403)
      assert.equal(denied.headers.get("cache-control"), "no-store")
      assert.notEqual(denied.headers.get("etag"), prior.headers.get("etag"), "ningún ETag de imagen en el error")
      assert.equal((await call(global, peer.id, prior.headers.get("etag")!, "HEAD")).status, 403)
      assert.equal((await call(fallback, peer.id, prior.headers.get("etag")!)).status, 403)
      assert.equal(storeReads, before)
    })

    await t.test("archivado conserva lectura histórica contextual y reingreso sin cambiar assets", async () => {
      await prisma.teamMembership.updateMany({ where: { userId: owner.id }, data: { archivedAt: new Date() } })
      assert.equal((await call(global, owner.id)).status, 200, "el titular conserva su foto incluso sin equipos activos")
      assert.equal((await call(global, admin.id, "*")).status, 403)
      assert.equal((await call(global, foreign.id, "*")).status, 403)
      assert.equal((await call(fallback, admin.id)).status, 200, "historial autorizado conserva su respaldo anterior")
      assert.equal((await call(fallback, owner.id)).status, 403, "archivar no devuelve acceso al equipo")
      await prisma.teamMembership.update({ where: { id: membership.id }, data: { archivedAt: null, avatarAssetId: specific.asset.id } })
      assert.equal((await call(global, admin.id)).status, 200)
      const restored = await call(fallback, admin.id)
      assert.equal(createHash("sha256").update(restored.body).digest("hex"), specific.variants[1].sha256)
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).avatarAssetId, general.asset.id)
      assert.equal((await prisma.teamMembership.findUniqueOrThrow({ where: { id: membership.id } })).avatarAssetId, specific.asset.id)
      assert.equal(await prisma.mediaAsset.count({ where: { id: { in: assetIds } } }), 2)
      assert.equal(await prisma.mediaJob.count({ where: { id: { in: jobIds }, status: "SUCCEEDED" } }), 2)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    // 📚 Solo IDs sintéticos de la base con prefijo obligatorio; se desvinculan assets antes de limpiar por FK.
    await prisma.user.updateMany({ where: { id: { in: userIds } }, data: { avatarAssetId: null } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.mediaAsset.deleteMany({ where: { id: { in: assetIds } } })
    await prisma.mediaJob.deleteMany({ where: { id: { in: jobIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  }
})
