import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import bcrypt from "bcryptjs"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import authRouter from "../routes/auth"
import equiposRouter from "../routes/equipos"
import teamsRouter from "../routes/teams"
import prisma from "./prisma"
import { AGE_POLICY_VERSION } from "./ageEligibility"

// 📚 HTTP real sobre una copia aislada prueba la proyección y los permisos juntos;
// 📚 comprobar solo publicName no detectaría una fuga en otro campo del JSON.
test("identidad: configuración, privacidad, legado y contratos HTTP", {
  skip: process.env.IDENTITY_TEST !== "1", timeout: 90_000,
}, async t => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/identityqa_[a-z0-9_]+$/, "base aislada obligatoria")
  const run = randomUUID()
  const prefix = `identity-${run}-`
  const password = randomUUID()
  const hash = await bcrypt.hash(password, 4)
  const birthDate = new Date(Date.UTC(new Date().getUTCFullYear() - 20, 0, 1)).toISOString().slice(0, 10)
  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/auth", authRouter)
  app.use("/equipos/:slug", equiposRouter)
  app.use("/teams", teamsRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  const teamIds: number[] = []
  // 📚 Una cookie firmada evita alterar contraseñas o cuentas reales para probar cada rol.
  const cookie = (userId: number) => `auth_token=${jwt.sign({ userId }, JWT_SECRET, { expiresIn: "5m" })}`
  const call = async (path: string, actor?: number, method = "GET", body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { "Content-Type": "application/json", ...(actor ? { Cookie: cookie(actor) } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    assert.ok(!text.includes(birthDate), "respuesta sin fecha declarada")
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }
  }
  const makeUser = (suffix: string, extra: Record<string, unknown> = {}) => prisma.user.create({ data: {
    email: `${prefix}${suffix}@example.invalid`, password: hash,
    firstName: "NombrePrivado", firstSurname: "de la Torre", secondSurname: "Del Río",
    lastName: "de la Torre Del Río", globalAlias: `Alias-${suffix}`,
    ageDeclaredAt: new Date(), agePolicyVersion: AGE_POLICY_VERSION, ...extra,
  } })
  try {
    const team = await prisma.team.create({ data: { slug: `${prefix}a`, nombre: "Identidad A" } })
    const otherTeam = await prisma.team.create({ data: { slug: `${prefix}b`, nombre: "Identidad B" } })
    teamIds.push(team.id, otherTeam.id)
    const admin = await makeUser("admin")
    const member = await makeUser("member")
    const peer = await makeUser("peer", { secondSurname: "Segundo Distinto", lastName: "de la Torre Segundo Distinto" })
    const stranger = await makeUser("stranger")
    const platform = await makeUser("platform", { isSuperAdmin: true })
    const legacy = await makeUser("legacy", { firstSurname: null, secondSurname: null, globalAlias: null, lastName: "Apellido Compuesto Sin Separar" })
    await prisma.teamMembership.createMany({ data: [
      { userId: admin.id, teamId: team.id, role: "TEAM_ADMIN" },
      { userId: member.id, teamId: team.id, role: "PLAYER", displayName: "Alias Específico A" },
      { userId: peer.id, teamId: team.id, role: "PLAYER" },
      { userId: legacy.id, teamId: team.id, role: "PLAYER" },
      { userId: member.id, teamId: otherTeam.id, role: "PLAYER", displayName: "Alias Específico B" },
      { userId: stranger.id, teamId: otherTeam.id, role: "TEAM_ADMIN" },
    ] })
    const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Resultado intacto", puntos: 17 } })
    const award = await prisma.userLogro.create({ data: { userId: member.id, logroId: logro.id, awardedPoints: logro.puntos } })
    const request = await prisma.solicitudLogro.create({ data: { userId: member.id, logroId: logro.id } })
    const proposal = await prisma.propuestaLogro.create({ data: { teamId: team.id, userId: member.id, nombre: "Propuesta sintética", descripcion: "Prueba de identidad", criterios: ["Uno"] } })
    const path = `/equipos/${team.slug}`
    const otherPath = `/equipos/${otherTeam.slug}`
    const players = async () => {
      const result = await call(path + "/jugadores", member.id)
      assert.equal(result.status, 200)
      return result.body as { id: number; displayName: string; puntos: number }[]
    }

    await t.test("legado intacto, campos pendientes y sesión mínima", async () => {
      assert.equal(team.identityDisplayMode, "ALIAS")
      const session = await call("/auth/session", legacy.id)
      assert.equal(session.status, 200)
      assert.equal(session.body.identitySetupRequired, true)
      assert.equal(session.body.ageCheckRequired, false)
      assert.equal(session.headers.get("cache-control"), "no-store")
      const profile = await call("/auth/profile", legacy.id)
      assert.equal(profile.body.lastName, "Apellido Compuesto Sin Separar")
      assert.equal(profile.body.firstSurname, null)
      assert.equal(profile.body.globalAlias, null)
      assert.equal(profile.body.identitySetupRequired, true)
      assert.equal((await players()).find(row => row.id === legacy.id)?.displayName, `Miembro ${legacy.id}`)
    })

    await t.test("registro exige identidad, permite alias repetido y segundo opcional", async () => {
      const input = { firstName: "Alta", firstSurname: "de la Fuente", globalAlias: member.globalAlias, email: `${prefix}registered@example.invalid`, password, birthDate }
      const before = await prisma.user.count()
      for (const field of ["firstName", "firstSurname", "globalAlias"] as const) {
        const result = await call("/auth/register", undefined, "POST", { ...input, [field]: " " })
        assert.equal(result.status, 400, field)
        assert.equal(await prisma.user.count(), before)
      }
      const created = await call("/auth/register", undefined, "POST", input)
      assert.equal(created.status, 204)
      assert.equal(created.body, null)
      const saved = await prisma.user.findUniqueOrThrow({ where: { email: input.email } })
      assert.equal(saved.globalAlias, member.globalAlias)
      assert.equal(saved.firstSurname, "de la Fuente")
      assert.equal(saved.secondSurname, null)
      assert.equal(saved.lastName, "de la Fuente")
      const login = await call("/auth/login", undefined, "POST", { email: input.email, password })
      assert.equal(login.status, 200)
      assert.equal(login.body.identitySetupRequired, false)
    })

    await t.test("ALIAS no filtra identidad por JSON en lecturas compartidas", async () => {
      for (const suffix of ["/jugadores", "/ranking", "/dashboard", "/contexto"]) {
        const result = await call(path + suffix, member.id)
        assert.equal(result.status, 200, suffix)
        const json = JSON.stringify(result.body)
        for (const privateValue of ["NombrePrivado", "de la Torre", "Del Río", "firstSurname", "secondSurname", '"email"', '"firstName"', '"lastName"']) {
          assert.ok(!json.includes(privateValue), `proyección privada ${suffix}`)
        }
        assert.ok(!json.includes("Alias Específico B"), "alias ajeno al tenant ausente")
      }
      const rows = await players()
      assert.equal(rows.find(row => row.id === member.id)?.displayName, "Alias Específico A")
      assert.equal(rows.find(row => row.id === peer.id)?.displayName, peer.globalAlias)
      const roster = await call(path + "/admin/miembros", admin.id)
      const row = roster.body.find((value: { id: number }) => value.id === member.id)
      assert.equal(row.firstName, member.firstName)
      assert.equal(row.firstSurname, member.firstSurname)
      assert.equal(row.secondSurname, member.secondSurname)
      assert.equal(row.lastName, member.lastName)
      assert.equal(row.showSecondSurname, false)
    })

    await t.test("NAMES ignora alias y el segundo apellido se selecciona por miembro", async () => {
      assert.equal((await call(path + "/admin/identidad", admin.id, "PATCH", { identityDisplayMode: "NAMES" })).status, 200)
      let rows = await players()
      assert.equal(rows.find(row => row.id === member.id)?.displayName, "NombrePrivado de la Torre")
      assert.equal(rows.find(row => row.id === peer.id)?.displayName, "NombrePrivado de la Torre")
      const changed = await call(path + `/admin/miembros/${member.id}/identidad`, admin.id, "PATCH", { showSecondSurname: true })
      assert.equal(changed.status, 200)
      rows = await players()
      assert.equal(rows.find(row => row.id === member.id)?.displayName, "NombrePrivado de la Torre Del Río")
      assert.equal(rows.find(row => row.id === peer.id)?.displayName, "NombrePrivado de la Torre")
      const context = await call(path + "/contexto", member.id)
      assert.equal(context.body.me.displayName, "NombrePrivado de la Torre Del Río")
      for (const suffix of ["/admin/solicitudes", `/admin/solicitudes/${request.id}`, "/admin/propuestas", `/admin/propuestas/${proposal.id}`]) {
        const result = await call(path + suffix, admin.id)
        assert.equal(result.status, 200, suffix)
        const item = Array.isArray(result.body) ? result.body[0] : result.body
        assert.equal(item.user.displayName, "NombrePrivado de la Torre Del Río", suffix)
      }
      assert.equal((await call(otherPath + "/contexto", member.id)).body.me.displayName, "Alias Específico B")
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } })).lastName, "Apellido Compuesto Sin Separar")
      assert.equal((await call(path + `/admin/miembros/${member.id}/identidad`, admin.id, "PATCH", { showSecondSurname: false })).status, 200)
      assert.equal((await players()).find(row => row.id === member.id)?.displayName, "NombrePrivado de la Torre")
    })

    // 📚 Probar el JSON completo detecta una fuga aunque el frontend deje de dibujar el dato.
    await t.test("correo de acceso privado en ALIAS y NAMES, incluidos administradores", async () => {
      const privateEmails = [admin, member, peer, stranger, platform, legacy].map(user => user.email)
      const assertPrivate = (body: unknown) => {
        const json = JSON.stringify(body)
        assert.ok(!json.includes('"email":'), "sin campo email en proyección compartida")
        for (const email of privateEmails) assert.ok(!json.includes(email), "sin valor de correo de acceso")
      }
      const administrative = ["/admin/miembros", "/admin/solicitudes?status=all", `/admin/solicitudes/${request.id}`, "/admin/propuestas?status=all", `/admin/propuestas/${proposal.id}`]
      for (const mode of ["ALIAS", "NAMES"] as const) {
        assert.equal((await call(path + "/admin/identidad", admin.id, "PATCH", { identityDisplayMode: mode })).status, 200)
        for (const suffix of administrative) {
          const result = await call(path + suffix, admin.id)
          assert.equal(result.status, 200, suffix)
          assertPrivate(result.body)
        }
        for (const actor of [member.id, admin.id]) {
          for (const suffix of ["/jugadores", "/ranking", "/dashboard", "/contexto", "/solicitudes", "/propuestas"]) {
            const result = await call(path + suffix, actor)
            assert.equal(result.status, 200, suffix)
            assertPrivate(result.body)
          }
        }
      }
      for (const suffix of administrative) {
        for (const actor of [undefined, member.id, stranger.id, platform.id]) {
          const result = await call(path + suffix, actor)
          assert.equal(result.status, actor === undefined ? 401 : 403, suffix)
          assertPrivate(result.body)
        }
      }
      for (const actor of [admin, member, stranger, platform]) {
        const result = await call("/auth/profile", actor.id)
        assert.equal(result.status, 200)
        assert.equal(result.body.email, actor.email, "el titular conserva su correo")
        for (const email of privateEmails.filter(email => email !== actor.email)) {
          assert.ok(!JSON.stringify(result.body).includes(email), "perfil sin correos ajenos")
        }
      }
    })

    await t.test("plataforma recibe contacto oficial explícito e ID, sin correo de acceso", async () => {
      const officialEmail = `contacto-${run}@example.invalid`
      const entry = await prisma.teamRequest.create({ data: { userId: member.id, teamName: "Equipo sintético", officialEmail, message: "Solicitud sintética" } })
      const result = await call("/teams/solicitudes", platform.id)
      assert.equal(result.status, 200)
      const row = result.body.find((value: { id: number }) => value.id === entry.id)
      assert.ok(row)
      assert.deepEqual(row.user, { id: member.id })
      assert.equal(row.officialEmail, officialEmail)
      assert.ok(!JSON.stringify(result.body).includes('"email":'))
      assert.ok(!JSON.stringify(result.body).includes(member.email))
      for (const actor of [undefined, admin.id, member.id, stranger.id]) {
        assert.equal((await call("/teams/solicitudes", actor)).status, actor === undefined ? 401 : 403)
      }
    })

    await t.test("configuración requiere TEAM_ADMIN activo del tenant y body cerrado", async () => {
      for (const actor of [undefined, member.id, stranger.id, platform.id]) {
        const expected = actor === undefined ? 401 : 403
        assert.equal((await call(path + "/admin/identidad", actor)).status, expected)
        assert.equal((await call(path + "/admin/identidad", actor, "PATCH", { identityDisplayMode: "ALIAS" })).status, expected)
        assert.equal((await call(path + `/admin/miembros/${member.id}/identidad`, actor, "PATCH", { showSecondSurname: true })).status, expected)
      }
      for (const body of [{ identityDisplayMode: "UNKNOWN" }, { identityDisplayMode: "ALIAS", role: "TEAM_ADMIN" }, {}]) {
        assert.equal((await call(path + "/admin/identidad", admin.id, "PATCH", body)).status, 400)
      }
      assert.equal((await call(path + `/admin/miembros/${stranger.id}/identidad`, admin.id, "PATCH", { showSecondSurname: true })).status, 404)
      assert.equal((await call(path + "/admin/miembros/invalid/identidad", admin.id, "PATCH", { showSecondSurname: true })).status, 400)
      assert.equal((await call(path + `/admin/miembros/${member.id}/identidad`, admin.id, "PATCH", { showSecondSurname: "true" })).status, 400)
      await prisma.teamMembership.update({ where: { userId_teamId: { userId: admin.id, teamId: team.id } }, data: { archivedAt: new Date() } })
      assert.equal((await call(path + "/admin/identidad", admin.id, "PATCH", { identityDisplayMode: "ALIAS" })).status, 403)
      await prisma.teamMembership.update({ where: { userId_teamId: { userId: admin.id, teamId: team.id } }, data: { archivedAt: null } })
      assert.equal((await prisma.team.findUniqueOrThrow({ where: { id: otherTeam.id } })).identityDisplayMode, "ALIAS")
    })

    await t.test("perfil conserva apellido omitido, permite limpiarlo y no edita alias ajenos", async () => {
      const input = { firstName: "NombrePrivado", globalAlias: "Alias General Nuevo", firstSurname: "de la Torre" }
      let result = await call("/auth/profile", member.id, "PATCH", input)
      assert.equal(result.status, 200)
      assert.equal(result.body.secondSurname, "Del Río")
      assert.equal(result.body.lastName, "de la Torre Del Río")
      result = await call("/auth/profile", member.id, "PATCH", { ...input, secondSurname: "" })
      assert.equal(result.status, 200)
      assert.equal(result.body.secondSurname, null)
      assert.equal(result.body.lastName, "de la Torre")
      assert.equal((await call("/auth/profile", member.id, "PATCH", { ...input, isSuperAdmin: true })).status, 400)
      const memberships = await prisma.teamMembership.findMany({ where: { userId: member.id }, orderBy: { teamId: "asc" } })
      assert.deepEqual(memberships.map(row => row.displayName).sort(), ["Alias Específico A", "Alias Específico B"].sort())
      result = await call("/auth/profile", legacy.id, "PATCH", { firstName: "Legado", globalAlias: "Alias Legado", firstSurname: "Apellido Compuesto", secondSurname: "Sin Separar" })
      assert.equal(result.status, 200)
      assert.equal((await call("/auth/session", legacy.id)).body.identitySetupRequired, false)
      assert.equal((await call("/auth/profile", legacy.id)).body.firstSurname, "Apellido Compuesto")
    })

    await t.test("edad precede completar identidad y cambiar presentación no modifica resultados", async () => {
      await prisma.user.update({ where: { id: legacy.id }, data: { ageDeclaredAt: null, globalAlias: null } })
      const session = await call("/auth/session", legacy.id)
      assert.equal(session.body.ageCheckRequired, true)
      assert.equal(session.body.identitySetupRequired, true)
      assert.deepEqual(session.body.teams, [])
      assert.equal((await call("/auth/profile", legacy.id)).body.code, "AGE_CHECK_REQUIRED")
      assert.equal((await call("/auth/logout", legacy.id, "POST")).status, 204)
      assert.equal((await call(path + "/admin/identidad", admin.id, "PATCH", { identityDisplayMode: "ALIAS" })).status, 200)
      assert.equal((await players()).find(row => row.id === member.id)?.puntos, 17)
      assert.deepEqual(await prisma.userLogro.findUniqueOrThrow({ where: { id: award.id } }), award)
      assert.equal(await prisma.solicitudLogro.count({ where: { id: request.id } }), 1)
      assert.equal(await prisma.propuestaLogro.count({ where: { id: proposal.id } }), 1)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    // 📚 El prefijo limita la limpieza incluso si una petición creó la cuenta y falló
    // 📚 antes de devolver su ID; nunca se hace un borrado global de la copia restaurada.
    const owned = await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })
    const ids = owned.map(user => user.id)
    await prisma.propuestaLogro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.solicitudLogro.deleteMany({ where: { userId: { in: ids } } })
    await prisma.userLogro.deleteMany({ where: { userId: { in: ids } } })
    await prisma.teamMembership.deleteMany({ where: { userId: { in: ids } } })
    await prisma.logro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.teamRequest.deleteMany({ where: { userId: { in: ids } } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
  }
})
