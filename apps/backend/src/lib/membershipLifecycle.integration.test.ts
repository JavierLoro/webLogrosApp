import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { mediaAllowedOriginsFromProcess } from "../config/mediaEnv"
import { errorHandler } from "../middleware/errorHandler"
import equiposRouter from "../routes/equipos"
import authRouter from "../routes/auth"
import teamsRouter from "../routes/teams"
import invitationsRouter from "../routes/invitations"
import { globalDraftsRouter } from "../routes/drafts"
import { hashInvitationToken } from "./invitationToken"
import { admitReceivingMediaJob } from "./mediaJobAdmission"
import { imageTargetKey } from "./mediaTargets"
import prisma from "./prisma"

// 📚 Rutas reales y PostgreSQL aislado comprueban retención y carreras; ninguna fila previa se modifica.
test("archivo y reingreso conservan ficha, resultados y aislamiento", { skip: process.env.PLAYER_LIFECYCLE_TEST !== "1", timeout: 90_000 }, async t => {
  const url = new URL(DATABASE_URL)
  assert.ok(/^\/removalqa_[a-z0-9_]+$/.test(url.pathname) || (url.hostname === "127.0.0.1" && url.port === "55437" && url.pathname === "/weblogros_ui"), "base aislada obligatoria")
  const db = prisma
  const counts = async () => ({ users: await db.user.count(), teams: await db.team.count(), members: await db.teamMembership.count(), seasons: await db.season.count(), awards: await db.userLogro.count(), progress: await db.achievementProgress.count(), drafts: await db.achievementDraft.count(), proposals: await db.propuestaLogro.count(), requests: await db.solicitudLogro.count(), invitations: await db.teamInvitation.count(), jobs: await db.mediaJob.count(), logros: await db.logro.count() })
  const before = await counts()
  const run = randomUUID()
  const users = await Promise.all(["admin", "second", "player", "foreign"].map(name => db.user.create({ data: { email: `lc-${name}-${run}@example.invalid`, password: "test-no-login", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
  const [admin, second, player, foreign] = users
  const teams = await Promise.all(["a", "b"].map(name => db.team.create({ data: { nombre: `Lifecycle ${name}`, slug: `lc-${name}-${run}`, ownerUserId: name === "a" ? admin.id : null } })))
  const [team, otherTeam] = teams
  const ids = users.map(u => u.id), teamIds = teams.map(x => x.id)
  await db.teamMembership.createMany({ data: [
    { userId: admin.id, teamId: team.id, role: "TEAM_ADMIN" },
    { userId: second.id, teamId: team.id, role: "TEAM_ADMIN" },
    { userId: player.id, teamId: team.id, role: "PLAYER", displayName: "Alias conservado" },
    { userId: player.id, teamId: otherTeam.id, role: "PLAYER" },
    { userId: foreign.id, teamId: otherTeam.id, role: "TEAM_ADMIN" },
  ] })
  const original = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: team.id } } })
  const season = await db.season.create({ data: { teamId: team.id, name: "Cerrada", status: "CLOSED", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31") } })
  const achievement = await db.logro.create({ data: { teamId: team.id, nombre: "Permanente", puntos: 20 } })
  const progressive = await db.logro.create({ data: { teamId: team.id, nombre: "Progreso", puntos: 10, kind: "PROGRESSIVE", targetValue: 10 } })
  const historical = await db.logro.create({ data: { teamId: team.id, nombre: "Estacional", puntos: 30, scope: "SEASONAL" } })
  await db.userLogro.createMany({ data: [{ userId: player.id, logroId: achievement.id, awardedPoints: achievement.puntos }, { userId: player.id, logroId: historical.id, seasonId: season.id, awardedPoints: historical.puntos }] })
  await db.achievementProgress.create({ data: { userId: player.id, logroId: progressive.id, currentValue: 4 } })
  const draft = await db.achievementDraft.create({ data: { userId: player.id, teamId: team.id, purpose: "PROPOSAL", fields: { nombre: "Conservado" } } })
  const proposal = await db.propuestaLogro.create({ data: { userId: player.id, teamId: team.id, nombre: "Pendiente", descripcion: "Conservar", criterios: [] } })
  await db.solicitudLogro.create({ data: { userId: player.id, logroId: progressive.id } })
  const snapshot = async () => ({ awards: await db.userLogro.findMany({ where: { userId: player.id }, orderBy: { id: "asc" } }), progress: await db.achievementProgress.findMany({ where: { userId: player.id }, orderBy: { id: "asc" } }), draft: await db.achievementDraft.findUnique({ where: { id: draft.id } }), proposal: await db.propuestaLogro.findUnique({ where: { id: proposal.id } }) })
  const retained = await snapshot()
  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/auth", authRouter)
  app.use("/teams", teamsRouter)
  app.use("/invitaciones", invitationsRouter)
  app.use(globalDraftsRouter)
  app.use("/equipos/:slug", equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const prefix = `/equipos/${team.slug}`
  const call = async (path: string, userId: number, method = "GET", body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { Cookie: `auth_token=${jwt.sign({ userId }, JWT_SECRET, { expiresIn: "5m" })}`, "Content-Type": "application/json", Origin: mediaAllowedOriginsFromProcess()[0] }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json() as any }
  }
  const act = (target: number, action: string, actor = admin.id) => call(`${prefix}/admin/jugadores/${target}/${action}`, actor, "POST")
  try {
    const ranking = await call(`${prefix}/ranking`, admin.id)
    const closed = await call(`${prefix}/temporadas/${season.id}/ranking`, admin.id)
    await t.test("salida conserva fila y datos pero retira acceso y listados", async () => {
      assert.equal((await call(`${prefix}/salir`, player.id, "POST")).status, 200)
      const archived = await db.teamMembership.findUniqueOrThrow({ where: { id: original.id } })
      assert.ok(archived.archivedAt)
      assert.deepEqual({ ...archived, archivedAt: null }, original)
      assert.deepEqual(await snapshot(), retained)
      for (const suffix of ["/contexto", "/logros", "/ranking", "/jugadores", "/dashboard", "/temporadas", "/solicitudes", "/borradores", "/propuestas", "/logo/estado", `/logros/${achievement.id}/imagen`, `/media/trabajos/${randomUUID()}`]) {
        assert.equal((await call(`${prefix}${suffix}`, player.id)).status, 403, suffix)
      }
      assert.equal((await call(`/equipos/${otherTeam.slug}/contexto`, player.id)).status, 200)
      for (const path of ["/auth/session", "/teams/mis-equipos"]) assert.equal(JSON.stringify((await call(path, player.id)).body).includes(team.slug), false)
      assert.equal(JSON.stringify((await call("/auth/profile", player.id)).body).includes(team.slug), false)
      const drafts = (await call("/borradores", player.id)).body
      assert.equal(drafts.totalOcupado, 1)
      assert.equal(drafts.inaccesibles, 1)
      assert.equal(drafts.borradores.length, 0)
      for (const suffix of ["/jugadores", "/admin/miembros"]) assert.equal((await call(`${prefix}${suffix}`, admin.id)).body.some((row: { id: number }) => row.id === player.id), false)
      const current = (await call(`${prefix}/ranking`, admin.id)).body
      assert.deepEqual(current.players, ranking.body.players)
      assert.equal(current.totals.points, ranking.body.totals.points)
      assert.equal(current.totals.members, ranking.body.totals.members - 1)
      assert.deepEqual((await call(`${prefix}/temporadas/${season.id}/ranking`, admin.id)).body.players, closed.body.players)
      assert.equal((await call(`${prefix}/admin/asignaciones`, admin.id, "POST", { userId: player.id, logroId: progressive.id })).status, 404)
      assert.equal((await call(`${prefix}/logros/${progressive.id}/progreso`, admin.id, "PATCH", { userId: player.id, delta: 1, reason: "Corrección" })).status, 404)
      const reviewable = await db.propuestaLogro.create({ data: { userId: player.id, teamId: team.id, nombre: "Revisable", descripcion: "Autor archivado", criterios: [] } })
      assert.equal((await call(`${prefix}/admin/propuestas/${reviewable.id}/rechazar`, admin.id, "POST", { reason: "Revisión normal" })).status, 200)
      assert.equal((await db.propuestaLogro.findUniqueOrThrow({ where: { id: proposal.id } })).status, "PENDING")
    })
    await t.test("reactivación administrativa y permisos cruzados", async () => {
      assert.equal((await act(player.id, "reactivar", foreign.id)).status, 403)
      assert.equal((await act(player.id, "reactivar", player.id)).status, 403)
      assert.equal((await act(foreign.id, "archivar")).status, 404)
      assert.equal((await act(player.id, "reactivar")).status, 200)
      assert.deepEqual(await db.teamMembership.findUnique({ where: { id: original.id } }), original)
      assert.equal((await call(`${prefix}/contexto`, player.id)).status, 200)
      assert.deepEqual(await snapshot(), retained)
    })
    await t.test("invitación reactiva la misma ficha y consume una sola plaza concurrente", async () => {
      assert.equal((await act(second.id, "archivar")).status, 200)
      for (const path of [`/teams/${team.slug}/invitaciones`, `${prefix}/admin/miembros`, `${prefix}/admin/propuestas`]) assert.equal((await call(path, second.id)).status, 403)
      assert.equal((await call(`${prefix}/logros/${achievement.id}/configuracion`, second.id, "PATCH", { isSecret: true })).status, 403)
      const token = `test-${randomUUID()}`
      const invitation = await db.teamInvitation.create({ data: { teamId: team.id, createdById: admin.id, tokenHash: hashInvitationToken(token), expiresAt: new Date(Date.now() + 60_000), maxUses: 1 } })
      const previous = await db.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: second.id, teamId: team.id } } })
      const responses = await Promise.all([call("/invitaciones/join", second.id, "POST", { token }), call("/invitaciones/join", second.id, "POST", { token })])
      assert.deepEqual(responses.map(r => r.status), [201, 201])
      const current = await db.teamMembership.findUniqueOrThrow({ where: { id: previous.id } })
      assert.equal(current.archivedAt, null)
      assert.equal(current.role, "PLAYER")
      assert.equal(current.joinedAt.getTime(), previous.joinedAt.getTime())
      assert.equal((await db.teamInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses, 1)
      assert.equal((await call(`${prefix}/salir`, admin.id, "POST")).status, 409)
    })
    await t.test("dos administradores saliendo a la vez dejan exactamente uno activo", async () => {
      await db.teamMembership.update({ where: { userId_teamId: { userId: second.id, teamId: team.id } }, data: { role: "TEAM_ADMIN" } })
      const responses = await Promise.all([call(`${prefix}/salir`, admin.id, "POST"), call(`${prefix}/salir`, second.id, "POST")])
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
      assert.equal(await db.teamMembership.count({ where: { teamId: team.id, role: "TEAM_ADMIN", archivedAt: null } }), 1)
      const active = await db.teamMembership.findFirstOrThrow({ where: { teamId: team.id, role: "TEAM_ADMIN", archivedAt: null } })
      const archived = active.userId === admin.id ? second.id : admin.id
      assert.equal((await act(archived, "reactivar", active.userId)).status, 200)
    })
    await t.test("archivo cancela trabajos propios del equipo y bloquea nueva admisión", async () => {
      const job = await admitReceivingMediaJob({ ownerId: player.id, teamId: team.id, resourceKey: imageTargetKey({ kind: "draft", id: draft.id, teamId: team.id }) })
      const otherDraft = await db.achievementDraft.create({ data: { userId: player.id, teamId: otherTeam.id, purpose: "PROPOSAL", fields: {} } })
      const otherJob = await admitReceivingMediaJob({ ownerId: player.id, teamId: otherTeam.id, resourceKey: imageTargetKey({ kind: "draft", id: otherDraft.id, teamId: otherTeam.id }) })
      assert.equal((await act(player.id, "archivar")).status, 200)
      assert.ok((await db.mediaJob.findUniqueOrThrow({ where: { id: job.id } })).cancelRequestedAt)
      assert.equal((await db.mediaJob.findUniqueOrThrow({ where: { id: otherJob.id } })).cancelRequestedAt, null)
      await assert.rejects(admitReceivingMediaJob({ ownerId: player.id, teamId: team.id, resourceKey: imageTargetKey({ kind: "draft", id: draft.id, teamId: team.id }) }), (error: any) => error.statusCode === 403)
      assert.equal((await act(player.id, "reactivar")).status, 200)
      assert.ok((await db.mediaJob.findUniqueOrThrow({ where: { id: job.id } })).cancelRequestedAt)
      assert.deepEqual(await snapshot(), retained)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await db.mediaJob.deleteMany({ where: { ownerId: { in: ids } } })
    await db.achievementDraft.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.propuestaLogro.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.solicitudLogro.deleteMany({ where: { userId: { in: ids } } })
    await db.userLogro.deleteMany({ where: { userId: { in: ids } } })
    await db.achievementProgress.deleteMany({ where: { userId: { in: ids } } })
    await db.logro.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.season.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.teamInvitation.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await db.team.deleteMany({ where: { id: { in: teamIds } } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
    assert.deepEqual(await counts(), before)
    await db.$disconnect()
  }
})
