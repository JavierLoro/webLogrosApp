import assert from "node:assert/strict"
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("node:fs/promises") as typeof import("node:fs/promises")
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Readable } from "node:stream"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import sharp from "sharp"
import { test } from "node:test"
import prisma from "./prisma"
import { createMediaRuntime } from "./mediaRuntime"
import { createMediaRouter } from "../routes/media"
import { resolveTeam } from "../middleware/resolveTeam"
import { errorHandler } from "../middleware/errorHandler"

test("marker vacío no bloquea otra subida HTTP y ambas terminan", { skip: process.env.RUN_MEDIA_MARKER_RACE !== "1" }, async () => {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/weblogros_diagnostics_ct112")
  const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "media-marker-race-"))
  const objects = new Map<string, { bytes: Buffer; contentType: string }>()
  const store = {
    async put(key: string, body: Uint8Array, contentType: string) { objects.set(key, { bytes: Buffer.from(body), contentType }) },
    async head(key: string) { const value = objects.get(key); return value ? { contentLength: value.bytes.length, contentType: value.contentType, etag: "race" } : null },
    async get(key: string) { const value = objects.get(key); return value ? { body: Readable.from([value.bytes]), contentLength: value.bytes.length, contentType: value.contentType } : null },
    async delete(key: string) { objects.delete(key) }, destroy() {},
  }
  const runtime = await createMediaRuntime({ temporaryRoot: root, store, db: prisma, allowedOrigins: ["http://localhost:3000"], pollIntervalMs: 60_000 })
  const user = await prisma.user.create({ data: { email: `marker-${randomUUID()}@example.invalid`, password: "diagnostic", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
  const team = await prisma.team.create({ data: { slug: `marker-${randomUUID()}`, nombre: "Marker race", miembros: { create: { userId: user.id, role: "TEAM_ADMIN" } } } })
  const achievements = await Promise.all([0, 1].map(index => prisma.logro.create({ data: { teamId: team.id, nombre: `Marker ${index}`, puntos: 1 } })))
  const app = express(); app.use(cookieParser()); app.use("/equipos/:slug", resolveTeam, createMediaRouter({ db: prisma, getRuntime: () => runtime })); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const cookie = `auth_token=${jwt.sign({ userId: user.id }, process.env.JWT_SECRET!, { expiresIn: "5m" })}`
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: "#11559980" } }).png().toBuffer()
  const upload = async (index: number) => { const form = new FormData(); form.set("image", new Blob([png], { type: "image/png" }), "race.png"); const response = await fetch(`http://127.0.0.1:${address.port}/equipos/${team.slug}/logros/${achievements[index].id}/imagen`, { method: "POST", headers: { Cookie: cookie, Origin: "http://localhost:3000" }, body: form, signal: AbortSignal.timeout(10_000) }); return { status: response.status, body: await response.json() as Record<string, unknown> } }
  const originalWrite = fs.writeFile
  let release!: () => void; let announce!: (path: string) => void
  const gate = new Promise<void>(resolve => { release = resolve }); const opened = new Promise<string>(resolve => { announce = resolve })
  let held = true; let first: Promise<{ status: number; body: Record<string, unknown> }> | undefined
  try {
    // 📚 Interceptamos solo el marker para forzar la intercalación open→write.
    fs.writeFile = (async (path: string | Buffer | URL, data: string | Uint8Array, options?: any) => {
      if (held && String(path).endsWith("/.receipt-owner.json")) { held = false; const file = await fs.open(path, options?.flag, options?.mode); try { announce(String(path)); await gate; await file.writeFile(data); if (options?.flush) await file.sync() } finally { await file.close() }; return }
      return originalWrite(path as any, data as any, options)
    }) as typeof fs.writeFile
    first = upload(0)
    let timer: NodeJS.Timeout | undefined
    const marker = await Promise.race([opened, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Marker barrier not reached")), 5_000) })]).finally(() => timer && clearTimeout(timer))
    assert.equal((await fs.stat(marker)).size, 0)
    // La segunda petición debe completar mientras el primer marker sigue vacío;
    // el código antiguo respondía 503 antes de que pudiéramos liberar la barrera.
    const secondResult = await upload(1)
    assert.equal((await fs.stat(marker)).size, 0)
    release()
    const firstResult = await first
    assert.equal(firstResult.status, 202); assert.equal(secondResult.status, 202)
    for (let i = 0; i < 200; i++) { const jobs = await prisma.mediaJob.count({ where: { teamId: team.id, status: "SUCCEEDED" } }); if (jobs === 2) break; await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(i < 199, "Las dos imágenes deben terminar") }
  } finally {
    release(); fs.writeFile = originalWrite
    if (first) await first.catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve())); await runtime.stop()
    await prisma.logro.updateMany({ where: { teamId: team.id }, data: { imageAssetId: null } })
    await prisma.mediaAssetCleanup.deleteMany({ where: { asset: { teamId: team.id } } })
    await prisma.mediaAsset.deleteMany({ where: { teamId: team.id } })
    await prisma.mediaJob.deleteMany({ where: { teamId: team.id } })
    await prisma.logro.deleteMany({ where: { teamId: team.id } })
    await prisma.team.delete({ where: { id: team.id } })
    await prisma.user.delete({ where: { id: user.id } })
    await prisma.mediaOrphanCleanup.deleteMany({ where: { runtimeOwnerId: runtime.ownerId } })
    await prisma.mediaRuntimeOwner.delete({ where: { id: runtime.ownerId } })
    await prisma.$disconnect()
    await fs.rm(root, { recursive: true, force: true })
  }
})
