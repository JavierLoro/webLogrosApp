import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import notificationsRouter from "../routes/notifications"
import prisma from "./prisma"

// 📚 La BD efímera permite verificar borrado, permisos y persistencia sin tocar recibos reales.
test("Limpiar solo vacía recibos propios del ámbito hasta el corte y conserva las fuentes", { skip: process.env.NOTIFICATION_CLEARING_TEST !== "1" }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1"); assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/)
  process.env.MEDIA_ALLOWED_ORIGINS = "http://localhost:3000"
  const app = express(); app.use(express.json(), cookieParser()); app.use("/notificaciones", notificationsRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  try {
    const run = randomUUID(), now = new Date()
    const [admin, other, player] = await Promise.all(["admin", "other", "player"].map(name => prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", ageDeclaredAt: now, agePolicyVersion: "16-v1" } })))
    const team = await prisma.team.create({ data: { nombre: "QA", slug: `clear-${run}`, miembros: { create: [{ userId: admin.id, role: "TEAM_ADMIN" }, { userId: other.id, role: "TEAM_ADMIN" }, { userId: player.id }] } } })
    const member = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: admin.id, teamId: team.id } } })
    const otherMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: other.id, teamId: team.id } } })
    const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Premio", puntos: 1 } })
    const claim = await prisma.solicitudLogro.create({ data: { userId: player.id, logroId: logro.id } })
    const personal = await prisma.playerNotification.create({ data: { membershipId: member.id, kind: "CLAIM_ACCEPTED", sourceId: claim.id } })
    const management = await prisma.playerNotification.create({ data: { membershipId: member.id, kind: "ADMIN_CLAIM_CREATED", sourceId: claim.id } })
    const foreign = await prisma.playerNotification.create({ data: { membershipId: otherMember.id, kind: "ADMIN_CLAIM_CREATED", sourceId: claim.id } })
    const late = await prisma.playerNotification.create({ data: { membershipId: member.id, kind: "ADMIN_PROPOSAL_CREATED", sourceId: 123 } })
    const call = async (body: unknown, actor: number | null = admin.id, origin = "http://localhost:3000", query = "") => fetch(`http://127.0.0.1:${address.port}/notificaciones/limpiar${query}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...(actor === null ? {} : { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` }) }, body: JSON.stringify(body) })
    const cut = { throughId: management.id, scope: "MANAGEMENT" }
    assert.equal((await call(cut, null)).status, 401)
    assert.equal((await call(cut, admin.id, "https://evil.invalid")).status, 403)
    for (const body of [{}, { ...cut, userId: other.id }, { ...cut, scope: "ALL" }, { ...cut, throughId: 0 }, { ...cut, throughId: 2147483648 }]) assert.equal((await call(body)).status, 400)
    assert.equal((await call(cut, admin.id, undefined, "?scope=PERSONAL")).status, 400)
    assert.equal((await call(cut, player.id)).status, 403)
    assert.equal((await call(cut)).status, 204)
    assert.equal((await call(cut)).status, 204, "Idempotencia")
    assert.equal(await prisma.playerNotification.count({ where: { id: management.id } }), 0)
    assert.equal(await prisma.playerNotification.count({ where: { id: { in: [personal.id, foreign.id, late.id] } } }), 3)
    assert.equal((await prisma.solicitudLogro.findUniqueOrThrow({ where: { id: claim.id } })).status, "PENDING")
    assert.equal((await call({ throughId: late.id })).status, 204, "Ámbito personal por defecto")
    assert.equal(await prisma.playerNotification.count({ where: { id: personal.id } }), 0)
    assert.equal(await prisma.playerNotification.count({ where: { id: late.id } }), 1)
    await prisma.teamMembership.update({ where: { id: member.id }, data: { role: "PLAYER" } })
    assert.equal((await call({ throughId: late.id, scope: "MANAGEMENT" })).status, 403)
    const another = await prisma.team.create({ data: { nombre: "Otro", slug: `clear-other-${run}`, miembros: { create: { userId: admin.id, role: "TEAM_ADMIN" } } } })
    assert.ok(another.id)
    assert.equal((await call({ throughId: late.id, scope: "MANAGEMENT" })).status, 204)
    assert.equal(await prisma.playerNotification.count({ where: { id: late.id } }), 1, "Otro rol admin no permite borrar los avisos del equipo anterior")
    await prisma.teamMembership.update({ where: { id: member.id }, data: { role: "TEAM_ADMIN", archivedAt: now } })
    assert.equal((await call({ throughId: late.id, scope: "MANAGEMENT" })).status, 204)
    assert.equal(await prisma.playerNotification.count({ where: { id: late.id } }), 1, "Equipo archivado protegido")
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
