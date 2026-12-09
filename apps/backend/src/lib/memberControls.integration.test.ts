import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import equiposRouter from "../routes/equipos"
import prisma from "./prisma"

// 📚 Esta prueba cruza HTTP, autorización contextual y PostgreSQL: el filtro de tenant
// 📚 no se considera cubierto solo porque una función aislada devuelva la forma esperada.
test("controles de miembros: estados, privacidad y guard de ficha", {
  skip: process.env.MEMBER_CONTROLS_TEST !== "1", timeout: 90_000,
}, async t => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/removalqa_[a-z0-9_]+$/, "base aislada obligatoria")
  const run = randomUUID(), userIds: number[] = [], teamIds: number[] = []
  const app = express(); app.use(express.json(), cookieParser()); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const call = async (path: string, actor?: number, method = "GET", body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET, { expiresIn: "5m" })}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  try {
    const users = await Promise.all(["owner", "admin", "player", "outsider", "super"].map(name => prisma.user.create({ data: { email: `member-controls-${run}-${name}@example.invalid`, password: "test", firstName: "Nombre", firstSurname: "Prueba", globalAlias: name, isSuperAdmin: name === "super", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
    userIds.push(...users.map(user => user.id)); const [owner, admin, player, outsider, superUser] = users
    const team = await prisma.team.create({ data: { slug: `removalqa-${run}`, nombre: "Controles", ownerUserId: owner.id } }); teamIds.push(team.id)
    await prisma.teamMembership.createMany({ data: [{ teamId: team.id, userId: owner.id, role: "TEAM_ADMIN" }, { teamId: team.id, userId: admin.id, role: "TEAM_ADMIN" }, { teamId: team.id, userId: player.id, role: "PLAYER" }] })
    const playerMembership = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: team.id } } })
    const legacy = await prisma.team.create({ data: { slug: `removalqa-legacy-${run}`, nombre: "Legado", ownerUserId: null } }); teamIds.push(legacy.id)
    await prisma.teamMembership.createMany({ data: [{ teamId: legacy.id, userId: admin.id, role: "TEAM_ADMIN" }, { teamId: legacy.id, userId: player.id, role: "TEAM_ADMIN" }, { teamId: legacy.id, userId: outsider.id, role: "PLAYER" }] })
    const path = `/equipos/${team.slug}`

    await t.test("lista por estado es cerrada y no expone correo", async () => {
      const active = await call(path + "/admin/miembros", owner.id), archived = await call(path + "/admin/miembros?estado=archived", owner.id), all = await call(path + "/admin/miembros?estado=all", owner.id)
      assert.equal(active.status, 200); assert.equal(active.body.length, 3); assert.equal(all.body.length, 3)
      assert.equal(archived.status, 200); assert.equal(archived.body.length, 0)
      assert.ok(active.body.every((row: { membershipId: number; archivedAt: null; email?: string }) => row.membershipId && row.archivedAt === null && !row.email))
      for (const query of ["?estado=bad", "?estado[]=active", "?estado=active&estado=all", "?extra=x"]) assert.equal((await call(path + "/admin/miembros" + query, owner.id)).status, 400)
      assert.equal((await call(path + "/admin/miembros", player.id)).status, 403)
      assert.equal((await call(`/equipos/${team.slug}/admin/miembros`, outsider.id)).status, 403)
      assert.equal((await call(path + "/admin/miembros", superUser.id)).status, 403)
      assert.equal((await call(path + "/admin/miembros")).status, 401)
    })

    await t.test("guard stale, compatibilidad bodyless y roles", async () => {
      assert.equal((await call(path + `/admin/jugadores/${player.id}/archivar`, owner.id, "POST", { expectedMembershipId: playerMembership.id + 1 })).status, 409)
      assert.equal((await prisma.teamMembership.findUniqueOrThrow({ where: { id: playerMembership.id } })).archivedAt, null)
      assert.equal((await call(path + `/admin/jugadores/${player.id}/archivar`, admin.id, "POST")).status, 200)
      const archived = await prisma.teamMembership.findUniqueOrThrow({ where: { id: playerMembership.id } }); assert.ok(archived.archivedAt)
      assert.equal((await call(path + `/admin/jugadores/${player.id}/reactivar`, owner.id, "POST", { expectedMembershipId: playerMembership.id })).status, 200)
      const restored = await prisma.teamMembership.findUniqueOrThrow({ where: { id: playerMembership.id } }); assert.equal(restored.role, "PLAYER"); assert.equal(restored.archivedAt, null)
      assert.equal((await call(path + `/admin/jugadores/${admin.id}/archivar`, admin.id, "POST")).status, 403)
      for (const body of [{ expectedMembershipId: "1" }, { expectedMembershipId: false }, { expectedMembershipId: playerMembership.id, extra: true }]) {
        assert.equal((await call(path + `/admin/jugadores/${player.id}/archivar`, owner.id, "POST", body)).status, 400)
        assert.equal((await call(path + `/admin/jugadores/${player.id}/reactivar`, owner.id, "POST", body)).status, 400)
      }
    })

    await t.test("archivado visible, propietario administra roles y legado falla cerrado", async () => {
      assert.equal((await call(path + `/admin/jugadores/${admin.id}/archivar`, owner.id, "POST", { expectedMembershipId: (await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: admin.id, teamId: team.id } } })).id })).status, 200)
      const archivedAdmin = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: admin.id, teamId: team.id } } })
      const archivedRows = await call(path + "/admin/miembros?estado=archived", owner.id)
      assert.equal(archivedRows.status, 200); assert.ok(archivedRows.body.some((row: { membershipId: number; archivedAt: string | null; id: number }) => row.membershipId === archivedAdmin.id && row.archivedAt && row.id === admin.id))
      assert.equal((await call(path + "/admin/miembros", admin.id)).status, 403)
      assert.equal((await call(path + `/admin/jugadores/${admin.id}/reactivar`, owner.id, "POST", { expectedMembershipId: archivedAdmin.id })).status, 200)
      assert.equal((await prisma.teamMembership.findUniqueOrThrow({ where: { id: archivedAdmin.id } })).role, "TEAM_ADMIN")
      const stalePlayer = await prisma.teamMembership.findUniqueOrThrow({ where: { id: playerMembership.id } })
      await prisma.teamMembership.update({ where: { id: stalePlayer.id }, data: { archivedAt: new Date() } })
      await prisma.teamMembership.delete({ where: { id: stalePlayer.id } })
      const replacement = await prisma.teamMembership.create({ data: { teamId: team.id, userId: player.id, role: "PLAYER" } })
      assert.notEqual(replacement.id, stalePlayer.id)
      assert.equal((await call(path + `/admin/jugadores/${player.id}/reactivar`, owner.id, "POST", { expectedMembershipId: stalePlayer.id })).status, 409)
      assert.equal((await prisma.teamMembership.findUniqueOrThrow({ where: { id: replacement.id } })).archivedAt, null)
      const legacyPath = `/equipos/${legacy.slug}`
      assert.equal((await call(legacyPath + `/admin/jugadores/${player.id}/archivar`, admin.id, "POST")).status, 409)
      assert.equal((await call(legacyPath + `/admin/jugadores/${player.id}/reactivar`, admin.id, "POST")).status, 409)
      assert.equal((await call(legacyPath + `/admin/jugadores/${outsider.id}/archivar`, admin.id, "POST")).status, 200)
      assert.equal((await call(legacyPath + `/admin/jugadores/${outsider.id}/reactivar`, admin.id, "POST")).status, 200)
      assert.equal((await call(`/equipos/${legacy.slug}/admin/jugadores/${player.id}/archivar`, outsider.id, "POST")).status, 403)
    })
  } finally {
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } }); await prisma.team.deleteMany({ where: { id: { in: teamIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } }); await new Promise<void>(resolve => server.close(() => resolve())); await prisma.$disconnect()
  }
})
