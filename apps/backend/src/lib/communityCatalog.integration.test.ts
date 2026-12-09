import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import teamsRouter from "../routes/teams"
import equiposRouter from "../routes/equipos"
import prisma from "./prisma"

// 📚 HTTP y FK reales comprueban permisos y legado en una base expresamente aislada.
test("catálogos y deporte contextual", { skip: process.env.COMMUNITY_CATALOG_TEST !== "1", timeout: 90_000 }, async () => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/communityqa_[a-z0-9_]+$/, "base aislada obligatoria")
  const run = randomUUID(), userIds: number[] = [], teamIds: number[] = []
  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/equipos", teamsRouter)
  app.use("/equipos/:slug", equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const call = async (path: string, userId?: number, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: {
      "Content-Type": "application/json", ...(userId ? { Cookie: `auth_token=${jwt.sign({ userId }, JWT_SECRET)}` } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json() as any }
  }
  try {
    const makeUser = async (name: string, eligible = true, isSuperAdmin = false) => {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "test", firstName: "Prueba", firstSurname: "Prueba", globalAlias: name, isSuperAdmin, ...(eligible ? { ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } : {}) } })
      userIds.push(user.id); return user
    }
    const admin = await makeUser("admin"), player = await makeUser("player"), platform = await makeUser("platform", true, true), pending = await makeUser("pending", false)
    const team = await prisma.team.create({ data: { slug: `community-${run}`, nombre: "Legado", miembros: { create: [{ userId: admin.id, role: "TEAM_ADMIN" }, { userId: player.id, role: "PLAYER" }] } } })
    teamIds.push(team.id)
    assert.equal((await call("/equipos/catalogos")).status, 401)
    assert.equal((await call("/equipos/catalogos", pending.id)).status, 403)
    const catalogs = await call("/equipos/catalogos", player.id)
    assert.equal(catalogs.status, 200)
    assert.ok(catalogs.body.deportes.length && catalogs.body.categorias.length)
    const deporte = catalogs.body.deportes[0]
    assert.equal((await call(`/equipos/${team.slug}/contexto`, player.id)).body.team.deporte, null)
    assert.equal((await call(`/equipos/${team.slug}/admin/deporte`, player.id, "PATCH", { deporteId: deporte.id })).status, 403)
    assert.equal((await call(`/equipos/${team.slug}/admin/deporte`, platform.id, "PATCH", { deporteId: deporte.id })).status, 403)
    assert.equal((await call(`/equipos/${team.slug}/admin/deporte`, admin.id, "PATCH", { deporteId: "inventado" })).status, 400)
    assert.equal((await call(`/equipos/${team.slug}/admin/deporte`, admin.id, "PATCH", { deporteId: deporte.id })).status, 200)
    assert.deepEqual((await call(`/equipos/${team.slug}/contexto`, player.id)).body.team.deporte, deporte)
    assert.deepEqual((await call("/equipos/mis-equipos", player.id)).body[0].deporte, deporte)
    const request = { teamName: `Solicitud ${run}`, officialEmail: "test@example.invalid", message: "Prueba", deporteId: deporte.id }
    assert.equal((await call("/equipos/solicitudes", player.id, "POST", { ...request, deporteId: "inventado" })).status, 400)
    assert.equal((await call("/equipos/solicitudes", player.id, "POST", { ...request, deporteId: undefined })).status, 400)
    const created = await call("/equipos/solicitudes", player.id, "POST", request)
    assert.equal(created.status, 201)
    const accepted = await call(`/equipos/solicitudes/${created.body.id}/aceptar`, platform.id, "POST")
    assert.equal(accepted.status, 201); teamIds.push(accepted.body.id)
    assert.deepEqual(accepted.body.deporte, deporte)
    const legacyRequest = await prisma.teamRequest.create({ data: { userId: admin.id, teamName: `Antiguo ${run}`, officialEmail: "test@example.invalid" } })
    const acceptedLegacy = await call(`/equipos/solicitudes/${legacyRequest.id}/aceptar`, platform.id, "POST")
    assert.equal(acceptedLegacy.status, 201); teamIds.push(acceptedLegacy.body.id)
    assert.equal(acceptedLegacy.body.deporte, null)
    await assert.rejects(prisma.team.update({ where: { id: team.id }, data: { deporteId: "inventado" } }))
  } finally {
    await prisma.teamRequest.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
