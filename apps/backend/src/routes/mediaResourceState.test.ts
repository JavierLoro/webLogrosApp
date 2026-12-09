import assert from "node:assert/strict"
import test from "node:test"
import { presentMediaResourceJob } from "./media"
import { createMediaRouter } from "./media"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import type { PrismaClient } from "@prisma/client"
import type { AddressInfo } from "node:net"
import { JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import prisma from "../lib/prisma"
import { AGE_POLICY_VERSION } from "../lib/ageEligibility"

test("estado multimedia no expone campos internos y conserva cancelación pendiente", () => {
  const now = new Date("2026-10-28T10:00:00.000Z")
  const view = presentMediaResourceJob({
    id: "job-own",
    status: "PROCESSING",
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    failureCode: null,
    cancelRequestedAt: now,
  })
  assert.deepEqual(view, {
    id: "job-own",
    status: "PROCESSING",
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    failureCode: null,
    cancelRequested: true,
  })
  assert.equal("resourceKey" in (view ?? {}), false)
  assert.equal("assetId" in (view ?? {}), false)
})

test("recurso sin trabajo devuelve null para que busy no revele trabajos ajenos", () => {
  assert.equal(presentMediaResourceJob(null), null)
})

// 📚 HTTP real y DB en memoria comprueban filtros de identidad/tenant sin tocar filas ni arrancar el runtime de imágenes.
test("estado privado por recurso aplica autorización, recuperación y caché sin mutaciones", async t => {
  // 📚 Esta prueba aísla el estado multimedia; la barrera real de edad tiene su propia suite HTTP.
  const findUser = prisma.user.findUnique
  prisma.user.findUnique = (async () => ({ ageDeclaredAt: new Date(), agePolicyVersion: AGE_POLICY_VERSION })) as unknown as typeof findUser
  t.after(() => { prisma.user.findUnique = findUser })
  type Row = Record<string, any>
  const ready = { id: "private-asset", state: "READY", createdAt: new Date("2026-10-28T10:00:00.000Z"), variants: [{ key: "private-key" }] }
  const draftId = "11111111-1111-4111-8111-111111111111"
  const foreignDraft = "22222222-2222-4222-8222-222222222222"
  const now = new Date()
  const jobs: Row[] = []
  let revealed = false
  const matches = (row: Row, where: Row): boolean => Object.entries(where).every(([key, value]) => {
    if (value && typeof value === "object") {
      if ("not" in value) return row[key] !== value.not
      if ("in" in value) return value.in.includes(row[key])
    }
    return row[key] === value
  })
  const reader = (rows: Row[]) => ({ async findFirst({ where }: { where: Row }) {
    return rows.filter(row => matches(row, where)).sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))[0] ?? null
  } })
  const achievement = { id: 10, teamId: 1, isSecret: false, imageAsset: ready }
  const secret = { id: 11, teamId: 1, isSecret: true, imageAsset: ready }
  const db = {
    async $transaction(callback: (tx: unknown) => Promise<unknown>, options: Row) {
      assert.equal(options.isolationLevel, "RepeatableRead")
      return callback(this)
    },
    async $executeRaw(sql: TemplateStringsArray) { assert.equal(sql.join(""), "SET TRANSACTION READ ONLY"); return 0 },
    teamMembership: { async findUnique({ where }: { where: Row }) {
      const { userId, teamId } = where.userId_teamId
      return teamId === 1 && [1, 2, 3].includes(userId) ? { role: userId === 1 ? "TEAM_ADMIN" : "PLAYER", archivedAt: null } : null
    } },
    logro: reader([achievement, secret, { id: 12, teamId: 1, isSecret: false, imageAsset: null }, { id: 20, teamId: 2, isSecret: false, imageAsset: ready }]),
    achievementDraft: reader([
      { id: draftId, teamId: 1, userId: 2, status: "DRAFT", imageAsset: ready },
      { id: foreignDraft, teamId: 1, userId: 3, status: "DRAFT", imageAsset: ready },
    ]),
    propuestaLogro: reader([
      { id: 30, teamId: 1, userId: 2, status: "PENDING", imageAsset: null, logro: null },
      { id: 31, teamId: 1, userId: 2, status: "REJECTED", imageAsset: ready, logro: null },
      { id: 32, teamId: 1, userId: 2, status: "ACCEPTED", imageAsset: null, logro: achievement },
      { id: 33, teamId: 1, userId: 2, status: "ACCEPTED", imageAsset: null, logro: secret },
      { id: 34, teamId: 1, userId: 3, status: "PENDING", imageAsset: ready, logro: null },
    ]),
    mediaJob: reader(jobs),
    userLogro: { async count() { return revealed ? 1 : 0 } },
  } as unknown as PrismaClient
  const app = express()
  app.use(cookieParser())
  app.use("/equipos/:slug", (req, _res, next) => {
    // 📚 El legado conserva null hasta que el equipo elija su deporte explícitamente.
    req.team = { id: req.params.slug === "uno" ? 1 : 2, slug: "fixture", nombre: "Fixture", deporteId: null, logoAssetId: null, identityDisplayMode: "ALIAS", ownerUserId: null }
    next()
  }, createMediaRouter({ db, getRuntime() { throw new Error("El estado no debe iniciar ni consultar runtime") } }))
  app.use(errorHandler)
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>(resolve => server.once("listening", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const read = async (suffix: string, userId: number | null = 2, slug = "uno") => {
    const response = await fetch(`${base}/equipos/${slug}${suffix}/imagen/estado`, {
      headers: userId === null ? {} : { Cookie: `auth_token=${jwt.sign({ userId }, JWT_SECRET, { expiresIn: "1m" })}` },
    })
    const body = await response.json() as any
    assert.equal(response.headers.get("cache-control"), "no-store")
    if (response.ok) assert.equal(response.headers.get("vary"), "Cookie")
    assert.ok(!JSON.stringify(body).includes("private-"))
    return { status: response.status, body }
  }
  try {
    await t.test("sin sesión o membresía no revela recursos", async () => {
      assert.equal((await read("/logros/10", null)).status, 401)
      assert.equal((await read("/logros/20", 2, "otro")).status, 403)
      assert.equal((await read("/logros/20")).status, 404)
    })
    await t.test("recurso ausente no equivale a imagen ausente", async () => {
      assert.equal((await read("/logros/99")).status, 404)
      assert.deepEqual((await read("/logros/12")).body, { imageReady: false, imageVersion: null, busy: false, job: null })
      assert.equal((await read("/logros/no-id")).status, 400)
    })
    await t.test("secreto solo después de revelado o para admin", async () => {
      assert.equal((await read("/logros/11")).status, 404)
      assert.equal((await read("/logros/11", 1)).body.imageReady, true)
      revealed = true
      assert.equal((await read("/logros/11")).body.imageReady, true)
      revealed = false
    })
    await t.test("borrador solo de su autor aunque el otro sea administrador", async () => {
      assert.equal((await read(`/borradores/${draftId}`)).body.imageReady, true)
      assert.equal((await read(`/borradores/${foreignDraft}`)).status, 404)
      assert.equal((await read(`/borradores/${draftId}`, 1)).status, 404)
    })
    await t.test("propuestas conservan permisos y resuelven imagen vigente al aceptar", async () => {
      assert.equal((await read("/propuestas/30")).body.imageReady, false)
      assert.equal((await read("/propuestas/31")).body.imageReady, true)
      assert.equal((await read("/propuestas/32")).body.imageReady, true)
      assert.equal((await read("/propuestas/33")).status, 404)
      assert.equal((await read("/propuestas/34")).status, 404)
      assert.equal((await read("/propuestas/34", 1)).body.imageReady, true)
    })
    await t.test("trabajo propio activo recupera ID y cancelación solicitada", async () => {
      jobs.push({ id: "own-job", ownerId: 2, teamId: 1, resourceKey: "team:1:achievement:10:image", status: "PROCESSING", createdAt: now, updatedAt: now, completedAt: null, failureCode: null, cancelRequestedAt: now, token: "private-token" })
      const { body } = await read("/logros/10")
      assert.equal(body.busy, true)
      assert.equal(body.job.id, "own-job")
      assert.equal(body.job.cancelRequested, true)
      assert.deepEqual(Object.keys(body.job).sort(), ["id", "status", "createdAt", "updatedAt", "completedAt", "failureCode", "cancelRequested"].sort())
      jobs.length = 0
    })
    await t.test("trabajo ajeno solo busy; nunca ID, fallo o metadatos", async () => {
      jobs.push({ id: "private-foreign-job", ownerId: 3, teamId: 1, resourceKey: "team:1:achievement:10:image", status: "PROCESSING", createdAt: now })
      assert.deepEqual((await read("/logros/10")).body, { imageReady: true, imageVersion: ready.createdAt.toISOString(), busy: true, job: null })
      jobs.length = 0
    })
    await t.test("sustituir el asset cambia la versión y conserva el trabajo propio", async () => {
      jobs.push({ id: "own-job-2", ownerId: 2, teamId: 1, resourceKey: "team:1:achievement:10:image", status: "SUCCEEDED", createdAt: now, updatedAt: now, completedAt: now, failureCode: null, cancelRequestedAt: null })
      const before = (await read("/logros/10")).body
      ready.createdAt = new Date("2026-10-28T11:00:00.000Z")
      const after = (await read("/logros/10")).body
      assert.notEqual(before.imageVersion, after.imageVersion)
      assert.equal(after.job.id, "own-job-2")
      jobs.length = 0
    })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
