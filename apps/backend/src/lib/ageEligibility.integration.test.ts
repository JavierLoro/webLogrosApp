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
import invitationsRouter from "../routes/invitations"
import { createAvatarRouter } from "../routes/avatars"
import { globalDraftsRouter } from "../routes/drafts"
import { AGE_POLICY_VERSION } from "./ageEligibility"
import prisma from "./prisma"

// 📚 Montamos routers reales sobre una copia de la base: el JWT previo a la política
// 📚 debe seguir identificando la cuenta, pero nunca saltarse su estado actual en DB.
test("16-v1: altas, sesiones antiguas y barrera de todos los roles", { skip: process.env.AGE_ELIGIBILITY_TEST !== "1", timeout: 90_000 }, async t => {
  assert.ok(/^\/(?:age_check_qa_|identityqa_)[a-z0-9_]+$/.test(new URL(DATABASE_URL).pathname), "base aislada obligatoria")
  const run = randomUUID()
  const prefix = `age-${run}-`
  const password = randomUUID()
  const hash = await bcrypt.hash(password, 4)
  const now = new Date()
  const boundary = new Date(Date.UTC(now.getUTCFullYear() - 16, now.getUTCMonth(), now.getUTCDate()))
  // 📚 El 29-febrero actual no tiene equivalente si el año de nacimiento no fue bisiesto.
  if (boundary.getUTCMonth() !== now.getUTCMonth()) boundary.setUTCDate(0)
  const birthDate = boundary.toISOString().slice(0, 10)
  const younger = new Date(boundary); younger.setUTCDate(younger.getUTCDate() + 1)
  const future = new Date(now); future.setUTCDate(future.getUTCDate() + 1)
  const dates = [birthDate, younger.toISOString().slice(0, 10), future.toISOString().slice(0, 10), "2010-02-30"]
  const app = express()
  app.use(express.json(), cookieParser())
  app.use(globalDraftsRouter)
  app.use(createAvatarRouter({ global: true, getRuntime: () => null }))
  app.use("/auth", authRouter)
  app.use("/invitaciones", invitationsRouter)
  app.use("/equipos", teamsRouter)
  app.use("/equipos/:slug", equiposRouter)
  app.use(errorHandler)
  const server = createServer(app)
  const users: number[] = []
  let teamId: number | undefined
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = `http://127.0.0.1:${address.port}`
  // 📚 No adjuntamos cuerpos a mensajes de assert: incluso un fallo conserva la fecha solo en memoria.
  const call = async (path: string, cookie?: string, method = "GET", body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    assert.ok(dates.every(date => !text.includes(date)), "respuesta sin fecha declarada")
    return { response, body: text ? JSON.parse(text) : null }
  }
  const oldCookie = (userId: number) => `auth_token=${jwt.sign({ userId }, JWT_SECRET, { expiresIn: "5m" })}`
  try {
    const team = await prisma.team.create({ data: { slug: `age-${run}`, nombre: "Equipo sintético" } })
    teamId = team.id
    const logro = await prisma.logro.create({ data: { teamId, nombre: "Resultado conservado", puntos: 10 } })
    const roles = ["PLAYER", "TEAM_ADMIN", "SUPER_ADMIN"] as const
    for (const role of roles) {
      const user = await prisma.user.create({ data: { email: `${prefix}${role}@example.invalid`, password: hash, firstName: "Prueba", lastName: "Sintética", isSuperAdmin: role === "SUPER_ADMIN" } })
      users.push(user.id)
      await prisma.teamMembership.create({ data: { userId: user.id, teamId, role: role === "SUPER_ADMIN" ? "PLAYER" : role } })
      await prisma.userLogro.create({ data: { userId: user.id, logroId: logro.id, awardedPoints: logro.puntos } })
      const cookie = oldCookie(user.id)
      await t.test(`${role}: pendiente, corrección y datos conservados`, async () => {
        const login = await call("/auth/login", undefined, "POST", { email: user.email, password })
        assert.equal(login.response.status, 200)
        assert.ok(login.response.headers.get("set-cookie")?.includes("HttpOnly"))
        assert.deepEqual(login.body, { teams: [], isSuperAdmin: false, ageCheckRequired: true, identitySetupRequired: true })
        assert.equal(login.response.headers.get("cache-control"), "no-store")
        assert.deepEqual((await call("/auth/session", cookie)).body, login.body)
        const paths: [string, string][] = [
          ["/auth/profile", "GET"], ["/auth/profile", "PATCH"], ["/equipos/mis-equipos", "GET"],
          ["/equipos", "GET"], ["/equipos/solicitudes", "POST"], ["/invitaciones/join", "POST"], ["/borradores", "GET"],
          [`/usuarios/${user.id}/avatar`, "GET"], [`/usuarios/${user.id}/avatar`, "POST"], [`/usuarios/${user.id}/avatar`, "DELETE"],
          [`/media/trabajos/${randomUUID()}`, "GET"], [`/media/trabajos/${randomUUID()}/cancelar`, "POST"],
          ...["/contexto", "/dashboard", "/logros", "/ranking", "/jugadores", "/temporadas", "/admin/miembros", "/borradores", "/propuestas", "/solicitudes", "/logo", "/logo/estado", `/logros/${logro.id}/imagen`].map(suffix => [`/equipos/${team.slug}${suffix}`, "GET"] as [string, string]),
        ]
        for (const [path, method] of paths) {
          const blocked = await call(path, cookie, method)
          assert.equal(blocked.response.status, 403, `${role} ${method} ${path}`)
          assert.equal(blocked.body.code, "AGE_CHECK_REQUIRED")
        }
        for (const body of [{}, { birthDate: dates[3] }, { birthDate: dates[2] }]) {
          assert.equal((await call("/auth/age-check", cookie, "POST", body)).response.status, 400)
        }
        const rejected = await call("/auth/age-check", cookie, "POST", { birthDate: dates[1] })
        assert.equal(rejected.response.status, 403)
        assert.equal(rejected.body.code, "AGE_MINIMUM_NOT_MET")
        assert.equal((await call("/auth/session", cookie)).body.ageCheckRequired, true)
        assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).ageDeclaredAt, null)
        const accepted = await call("/auth/age-check", cookie, "POST", { birthDate })
        assert.equal(accepted.response.status, 204)
        const session = await call("/auth/session", cookie)
        assert.equal(session.body.ageCheckRequired, false)
        assert.equal(session.body.teams.length, 1)
        assert.equal(session.body.isSuperAdmin, role === "SUPER_ADMIN")
        assert.equal((await call("/auth/profile", cookie)).response.status, 200)
        assert.equal((await call(`/equipos/${team.slug}/contexto`, cookie)).response.status, 200)
        assert.equal(await prisma.userLogro.count({ where: { userId: user.id, logroId: logro.id } }), 1)
        const saved = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
        assert.ok(saved.ageDeclaredAt instanceof Date)
        assert.equal(saved.agePolicyVersion, AGE_POLICY_VERSION)
        assert.ok(!JSON.stringify(saved).includes(birthDate), "DB sin fecha declarada")
        await prisma.user.update({ where: { id: user.id }, data: { agePolicyVersion: "old-policy" } })
        assert.equal((await call("/auth/profile", cookie)).body.code, "AGE_CHECK_REQUIRED")
        const logout = await call("/auth/logout", cookie, "POST")
        assert.equal(logout.response.status, 204)
        assert.ok(logout.response.headers.get("set-cookie")?.includes("auth_token=;"))
      })
    }
    await t.test("registro valida antes de crear y guarda solo declaración", async () => {
      const count = await prisma.user.count()
      const common = { firstName: "Alta", globalAlias: "alta", firstSurname: "Sintética", password }
      const invalid: [unknown, number, string?][] = [[undefined, 400], ["invalid", 400], [dates[3], 400], [dates[2], 400], [dates[1], 403, "AGE_MINIMUM_NOT_MET"]]
      for (const [date, status, code] of invalid) {
        const result = await call("/auth/register", undefined, "POST", { ...common, email: `${prefix}invalid@example.invalid`, ...(date === undefined ? {} : { birthDate: date }) })
        assert.equal(result.response.status, status)
        if (code) assert.equal(result.body.code, code)
        assert.equal(await prisma.user.count(), count)
      }
      const email = `${prefix}registered@example.invalid`
      const created = await call("/auth/register", undefined, "POST", { ...common, email, birthDate, agePolicyVersion: "forged" })
      assert.equal(created.response.status, 204)
      assert.equal(created.body, null)
      const saved = await prisma.user.findUniqueOrThrow({ where: { email } })
      users.push(saved.id)
      assert.equal(saved.agePolicyVersion, AGE_POLICY_VERSION)
      assert.ok(saved.ageDeclaredAt)
      const login = await call("/auth/login", undefined, "POST", { email, password })
      assert.equal(login.response.status, 200)
      assert.equal(login.body.ageCheckRequired, false)
    })
    await t.test("sesión mínima y JWT eliminado o mal formado", async () => {
      assert.equal((await call("/auth/session")).response.status, 401)
      assert.equal((await call("/auth/age-check", undefined, "POST", { birthDate })).response.status, 401)
      assert.equal((await call("/auth/logout", undefined, "POST")).response.status, 204)
      const deletedCookie = oldCookie(2147483647)
      assert.equal((await call("/auth/age-check", deletedCookie, "POST", { birthDate })).response.status, 401)
      const malformed = `auth_token=${jwt.sign({ userId: "wrong-type" }, JWT_SECRET)}`
      assert.equal((await call("/auth/session", malformed)).response.status, 401)
      const columns = await prisma.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'User'`
      assert.ok(!columns.some(column => /birth|dob|edad/i.test(column.column_name)), "schema sin nacimiento o edad")
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    // 📚 El prefijo único limita la limpieza también si el registro falló antes de devolver su ID.
    const owned = await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })
    const ids = owned.map(user => user.id)
    await prisma.userLogro.deleteMany({ where: { userId: { in: ids } } })
    await prisma.teamMembership.deleteMany({ where: { userId: { in: ids } } })
    if (teamId !== undefined) {
      await prisma.logro.deleteMany({ where: { teamId } })
      await prisma.team.delete({ where: { id: teamId } })
    }
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
  }
})
