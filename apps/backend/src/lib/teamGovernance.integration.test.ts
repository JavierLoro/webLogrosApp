import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import authRouter from "../routes/auth"
import equiposRouter from "../routes/equipos"
import teamsRouter from "../routes/teams"
import prisma from "./prisma"
import type { User } from "@prisma/client"

// 📚 HTTP y PostgreSQL reales verifican autorización, bloqueos y FK, no solo visibilidad de botones.
test("gobierno: solo el propietario cambia administradores y titularidad", {
  skip: process.env.TEAM_GOVERNANCE_TEST !== "1", timeout: 90_000,
}, async t => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/(governanceqa|removalqa)_[a-z0-9_]+$/, "base aislada obligatoria")
  const run = randomUUID()
  const userIds: number[] = [], teamIds: number[] = []
  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/auth", authRouter)
  app.use("/teams", teamsRouter)
  app.use("/equipos/:slug", equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const call = async (path: string, actor?: number, method = "GET", body?: unknown) => {
    const response = await fetch(base + path, { method, headers: {
      "Content-Type": "application/json",
      ...(actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET, { expiresIn: "5m" })}` } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    return { status: response.status, headers: response.headers, body: text && response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text || null }
  }
  const makeTeam = async (suffix: string, ownerId: number | null, members: { userId: number; role: "TEAM_ADMIN" | "PLAYER"; archivedAt?: Date }[]) => {
    const team = await prisma.team.create({ data: { slug: `governance-${run}-${suffix}`, nombre: `Gobierno ${suffix}`, ownerUserId: ownerId } })
    teamIds.push(team.id)
    await prisma.teamMembership.createMany({ data: members.map(member => ({ ...member, teamId: team.id })) })
    return team
  }
  const invariant = async (teamId: number) => {
    const team = await prisma.team.findUniqueOrThrow({ where: { id: teamId } })
    assert.notEqual(team.ownerUserId, null)
    const member = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: team.ownerUserId!, teamId } } })
    assert.equal(member.role, "TEAM_ADMIN")
    assert.equal(member.archivedAt, null)
    assert.ok(await prisma.teamMembership.count({ where: { teamId, role: "TEAM_ADMIN", archivedAt: null } }) > 0)
  }
  try {
    const users: User[] = []
    for (const name of ["owner", "admin", "player", "second-admin", "outsider", "platform", "archived", "without-team"]) {
      const user = await prisma.user.create({ data: { email: `governance-${run}-${name}@example.invalid`, password: "no-login-test", firstName: "Nombre", firstSurname: "Compuesto", globalAlias: name, isSuperAdmin: name === "platform", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
      userIds.push(user.id); users.push(user)
    }
    const [owner, admin, player, second, outsider, platform, archived, noTeam] = users
    const team = await makeTeam("a", owner.id, [
      { userId: owner.id, role: "TEAM_ADMIN" }, { userId: admin.id, role: "TEAM_ADMIN" },
      { userId: player.id, role: "PLAYER" }, { userId: second.id, role: "TEAM_ADMIN" },
      { userId: archived.id, role: "TEAM_ADMIN", archivedAt: new Date() },
    ])
    const other = await makeTeam("b", outsider.id, [{ userId: outsider.id, role: "TEAM_ADMIN" }, { userId: owner.id, role: "TEAM_ADMIN" }])
    const legacy = await makeTeam("legacy", null, [{ userId: owner.id, role: "TEAM_ADMIN" }, { userId: admin.id, role: "TEAM_ADMIN" }])
    const path = `/equipos/${team.slug}`
    const achievement = await prisma.logro.create({ data: { teamId: team.id, nombre: "Resultado conservado", puntos: 17 } })
    const award = await prisma.userLogro.create({ data: { userId: player.id, logroId: achievement.id, awardedPoints: achievement.puntos } })

    await t.test("lecturas privadas: solo owner gestiona; permisos contextuales sin bypass", async () => {
      const own = await call(path + "/admin/gobierno", owner.id)
      assert.equal(own.status, 200)
      assert.deepEqual(own.body, { ownerUserId: owner.id, canManageAdmins: true })
      assert.equal(own.headers.get("cache-control"), "no-store")
      assert.deepEqual((await call(path + "/admin/gobierno", admin.id)).body, { ownerUserId: owner.id, canManageAdmins: false })
      for (const actor of [undefined, player.id, outsider.id, platform.id, archived.id, noTeam.id]) {
        const status = actor === undefined ? 401 : 403
        assert.equal((await call(path + "/admin/gobierno", actor)).status, status)
        assert.equal((await call(path + `/admin/miembros/${player.id}/rol`, actor, "PATCH", { role: "TEAM_ADMIN" })).status, status)
        assert.equal((await call(path + "/admin/propiedad", actor, "POST", { userId: player.id, leaveAdministration: false })).status, status)
      }
      const roster = await call(path + "/admin/miembros", owner.id)
      assert.equal(roster.status, 200)
      assert.ok(!JSON.stringify(roster.body).includes('"email":'))
      assert.ok(users.every(user => !JSON.stringify(roster.body).includes(user.email)))
    })

    await t.test("solo la propiedad exige relevo antes de la baja; administrar no bloquea", async () => {
      assert.equal((await call("/auth/account-deletion-check")).status, 401)
      // 📚 La relación de propiedad basta incluso ante datos inconsistentes sin membresía.
      const detached = await makeTeam("owned-without-membership", owner.id, [])
      const result = await call("/auth/account-deletion-check", owner.id)
      assert.equal(result.status, 200)
      assert.equal(result.headers.get("cache-control"), "no-store")
      assert.equal(result.body.handoverRequired, true)
      assert.deepEqual(result.body.teams.map((value: { slug: string }) => value.slug).sort(), [team.slug, detached.slug].sort())
      assert.ok(result.body.teams.every((value: { isOwner: boolean }) => value.isOwner))
      assert.ok(!result.body.teams.some((value: { slug: string }) => [other.slug, legacy.slug].includes(value.slug)))
      assert.ok(!("canDeleteAccount" in result.body), "el chequeo no promete una eliminación todavía inexistente")
      assert.equal((await call("/auth/account-deletion-check", player.id)).body.handoverRequired, false)
      const onlyAdmin = await call("/auth/account-deletion-check", admin.id)
      assert.deepEqual(onlyAdmin.body, { handoverRequired: false, teams: [] }, "administrar sin propiedad no requiere permiso ni retirada del rol")
      assert.deepEqual((await call("/auth/account-deletion-check", noTeam.id)).body, { handoverRequired: false, teams: [] })
      await prisma.team.delete({ where: { id: detached.id } })
    })

    await t.test("varios administradores y validación cerrada sin degradar al propietario", async () => {
      assert.equal((await call(path + `/admin/miembros/${player.id}/rol`, admin.id, "PATCH", { role: "TEAM_ADMIN" })).status, 403)
      assert.equal((await call(path + `/admin/miembros/${player.id}/rol`, owner.id, "PATCH", { role: "TEAM_ADMIN" })).status, 200)
      assert.equal(await prisma.teamMembership.count({ where: { teamId: team.id, role: "TEAM_ADMIN", archivedAt: null } }), 4)
      assert.equal((await call(path + `/admin/miembros/${player.id}/rol`, owner.id, "PATCH", { role: "PLAYER" })).status, 200)
      assert.equal((await call(path + `/admin/miembros/${owner.id}/rol`, owner.id, "PATCH", { role: "PLAYER" })).status, 409)
      for (const id of [outsider.id, archived.id]) assert.equal((await call(path + `/admin/miembros/${id}/rol`, owner.id, "PATCH", { role: "TEAM_ADMIN" })).status, 404)
      for (const body of [{ role: "OWNER" }, { role: "TEAM_ADMIN", ownerUserId: player.id }, {}]) assert.equal((await call(path + `/admin/miembros/${player.id}/rol`, owner.id, "PATCH", body)).status, 400)
      assert.equal((await call(path + "/admin/miembros/2147483648/rol", owner.id, "PATCH", { role: "PLAYER" })).status, 400)
      await invariant(team.id)
    })

    await t.test("traspaso atómico a PLAYER, titular anterior conserva o cede administración", async () => {
      const transferred = await call(path + "/admin/propiedad", owner.id, "POST", { userId: player.id, leaveAdministration: false })
      assert.equal(transferred.status, 200)
      assert.deepEqual(transferred.body, { ownerUserId: player.id, meRole: "TEAM_ADMIN" })
      assert.deepEqual((await call("/auth/account-deletion-check", owner.id)).body, { handoverRequired: false, teams: [] }, "traspasar basta aunque el anterior propietario siga administrando varios equipos")
      assert.equal((await call("/auth/account-deletion-check", player.id)).body.handoverRequired, true)
      await invariant(team.id)
      assert.equal((await call(path + "/admin/gobierno", owner.id)).body.canManageAdmins, false)
      assert.equal((await call(path + `/admin/miembros/${second.id}/rol`, owner.id, "PATCH", { role: "PLAYER" })).status, 403)
      const returned = await call(path + "/admin/propiedad", player.id, "POST", { userId: owner.id, leaveAdministration: true })
      assert.equal(returned.status, 200)
      assert.equal(returned.body.meRole, "PLAYER")
      assert.equal((await call(path + "/admin/gobierno", player.id)).status, 403)
      assert.equal((await call("/auth/account-deletion-check", player.id)).body.handoverRequired, false)
      assert.deepEqual(await prisma.userLogro.findUniqueOrThrow({ where: { id: award.id } }), award)
      await invariant(team.id)
    })

    await t.test("traspaso rechaza self, archivados, otro tenant y cuerpos inválidos", async () => {
      assert.equal((await call(path + "/admin/propiedad", owner.id, "POST", { userId: owner.id, leaveAdministration: false })).status, 409)
      for (const id of [outsider.id, archived.id]) assert.equal((await call(path + "/admin/propiedad", owner.id, "POST", { userId: id, leaveAdministration: false })).status, 404)
      for (const body of [{ userId: player.id }, { userId: "1", leaveAdministration: false }, { userId: 2147483648, leaveAdministration: false }, { userId: player.id, leaveAdministration: false, role: "TEAM_ADMIN" }]) assert.equal((await call(path + "/admin/propiedad", owner.id, "POST", body)).status, 400)
      assert.equal((await call(path + "/admin/propiedad", admin.id, "POST", { userId: player.id, leaveAdministration: false })).status, 403)
      await invariant(team.id)
    })

    await t.test("administrador no puede ceder ni cambiar su rol; solo el propietario lo retira", async () => {
      for (const actor of [owner.id, admin.id]) {
        assert.equal((await call(path + "/admin/administracion/ceder", actor, "POST", { userId: second.id })).status, 404)
      }
      for (const target of [admin.id, second.id, player.id]) {
        assert.equal((await call(path + `/admin/miembros/${target}/rol`, admin.id, "PATCH", { role: "PLAYER" })).status, 403)
        assert.equal((await call(path + `/admin/miembros/${target}/rol`, admin.id, "PATCH", { role: "TEAM_ADMIN" })).status, 403)
      }
      assert.equal((await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: admin.id, teamId: team.id } } })).role, "TEAM_ADMIN")
      assert.deepEqual((await call("/auth/account-deletion-check", admin.id)).body, { handoverRequired: false, teams: [] })
      assert.equal((await call(path + `/admin/miembros/${admin.id}/rol`, owner.id, "PATCH", { role: "PLAYER" })).status, 200)
      assert.equal((await call(path + "/admin/gobierno", admin.id)).status, 403)
      assert.ok(!(await call("/auth/account-deletion-check", admin.id)).body.teams.some((row: { slug: string }) => row.slug === team.slug))
      assert.equal((await call(path + `/admin/miembros/${admin.id}/rol`, owner.id, "PATCH", { role: "TEAM_ADMIN" })).status, 200)
    })

    await t.test("propietario protegido frente a salida, archivo y borrado directo de cuenta", async () => {
      assert.equal((await call(path + "/salir", owner.id, "POST")).status, 409)
      assert.equal((await call(path + `/admin/jugadores/${owner.id}/archivar`, admin.id, "POST")).status, 409)
      assert.equal((await call(path + `/admin/jugadores/${second.id}/archivar`, admin.id, "POST")).status, 403, "archivar no elude la gestión de administradores")
      assert.equal((await call(path + `/admin/jugadores/${archived.id}/reactivar`, admin.id, "POST")).status, 403, "reactivar tampoco concede administración sin propietario")
      await assert.rejects(prisma.user.delete({ where: { id: owner.id } }), (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "P2003"))
      assert.equal((await prisma.team.findUniqueOrThrow({ where: { id: team.id } })).ownerUserId, owner.id)
      await invariant(team.id)
    })

    await t.test("legado sin propietario queda cerrado sin autoasignación o bypass", async () => {
      const legacyPath = `/equipos/${legacy.slug}`
      assert.deepEqual((await call(legacyPath + "/admin/gobierno", owner.id)).body, { ownerUserId: null, canManageAdmins: false })
      for (const [endpoint, body, method] of [[`/admin/miembros/${admin.id}/rol`, { role: "PLAYER" }, "PATCH"], ["/admin/propiedad", { userId: admin.id, leaveAdministration: false }, "POST"]] as const) {
        const result = await call(legacyPath + endpoint, owner.id, method, body)
        assert.equal(result.status, 409)
        assert.equal(result.body.code, "TEAM_OWNER_UNASSIGNED")
      }
      assert.equal((await prisma.team.findUniqueOrThrow({ where: { id: legacy.id } })).ownerUserId, null)
    })

    await t.test("aceptar un equipo nuevo asigna solicitante como propietario y administrador", async () => {
      const entry = await prisma.teamRequest.create({ data: { userId: player.id, teamName: `Gobierno ${run} nuevo`, officialEmail: `contacto-${run}@example.invalid` } })
      const created = await call(`/teams/solicitudes/${entry.id}/aceptar`, platform.id, "POST")
      assert.equal(created.status, 201)
      teamIds.push(created.body.id)
      assert.equal((await prisma.team.findUniqueOrThrow({ where: { id: created.body.id } })).ownerUserId, player.id)
      await invariant(created.body.id)
    })

    await t.test("carreras de transferencia, retirada de rol y archivo no dejan propietario inválido", async () => {
      for (const race of ["two-transfers", "demotion", "archive"]) {
        const fixture = await makeTeam(race, owner.id, [{ userId: owner.id, role: "TEAM_ADMIN" }, { userId: admin.id, role: "TEAM_ADMIN" }, { userId: second.id, role: "TEAM_ADMIN" }, { userId: player.id, role: "PLAYER" }])
        const root = `/equipos/${fixture.slug}`
        const transfer = () => call(root + "/admin/propiedad", owner.id, "POST", { userId: player.id, leaveAdministration: true })
        let results
        if (race === "two-transfers") results = await Promise.all([transfer(), call(root + "/admin/propiedad", owner.id, "POST", { userId: admin.id, leaveAdministration: true })])
        else if (race === "demotion") results = await Promise.all([transfer(), call(root + `/admin/miembros/${player.id}/rol`, owner.id, "PATCH", { role: "PLAYER" })])
        else results = await Promise.all([transfer(), call(root + `/admin/jugadores/${player.id}/archivar`, admin.id, "POST")])
        assert.ok(results.every(result => [200, 403, 404, 409].includes(result.status)), race)
        if (race === "two-transfers") assert.deepEqual(results.map(result => result.status).sort(), [200, 403])
        await invariant(fixture.id)
      }
      assert.deepEqual(await prisma.userLogro.findUniqueOrThrow({ where: { id: award.id } }), award)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    // 📚 La limpieza queda limitada a IDs sintéticos, respetando referencias y la FK de propiedad.
    await prisma.userLogro.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.teamRequest.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.logro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  }
})
