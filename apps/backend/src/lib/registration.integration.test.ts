import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import bcrypt from "bcryptjs"
import express from "express"
import { DATABASE_URL } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import authRouter from "../routes/auth"
import prisma from "./prisma"

test("registro neutro, límites Unicode y acceso histórico", {
  skip: process.env.REGISTRATION_TEST !== "1",
  timeout: 30_000,
}, async () => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/registerqa_[a-z0-9_]+$/, "base aislada obligatoria")
  const prefix = `register-${randomUUID()}-`
  const emailFor = (suffix: string) => `${prefix}${suffix}@example.invalid`
  const app = express()
  app.use(express.json())
  app.use("/auth", authRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const input = {
    firstName: "Alta", globalAlias: "alta", firstSurname: "Sintética", birthDate: "1990-01-01",
  }
  const post = (endpoint: string, body: object) => fetch(`http://127.0.0.1:${address.port}/auth/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })
  const register = (email: string, password: string, profile = input) => post("register", { ...profile, email, password })
  const expectNeutral = async (response: Response) => {
    assert.equal(response.status, 204)
    assert.equal(await response.text(), "")
    assert.equal(response.headers.get("set-cookie"), null)
    assert.equal(response.headers.get("cache-control"), "no-store")
  }
  const getUser = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } })
  try {
    const rejected = emailFor("rejected")
    for (const password of ["a".repeat(14), "🔐".repeat(14), "a".repeat(73), "🔐".repeat(19)]) {
      assert.equal((await register(rejected, password)).status, 400)
    }
    assert.equal(await prisma.user.count({ where: { email: rejected } }), 0)

    const ascii = emailFor("ascii")
    const password = "a".repeat(15)
    await expectNeutral(await register(ascii, password))
    const account = await getUser(ascii)
    assert.equal(await bcrypt.compare(password, account.password), true)
    await expectNeutral(await register(ascii, "b".repeat(15), { ...input, firstName: "Otro" }))
    const sameAccount = await getUser(ascii)
    assert.ok(sameAccount.password === account.password, "credencial conservada")
    const { password: _before, ...before } = account
    const { password: _after, ...after } = sameAccount
    assert.deepEqual(after, before)

    await expectNeutral(await register(emailFor("unicode"), "🔐".repeat(18)))
    const race = emailFor("race")
    const contenders = [{ password: "a".repeat(72), firstName: "Una" }, { password: "b".repeat(72), firstName: "Otra" }]
    const responses = await Promise.all(contenders.map(value => register(race, value.password, { ...input, firstName: value.firstName })))
    await Promise.all(responses.map(expectNeutral))
    assert.equal(await prisma.user.count({ where: { email: race } }), 1)
    const winner = await getUser(race)
    const winningPassword = contenders.find(value => value.firstName === winner.firstName)?.password
    assert.ok(winningPassword)
    assert.equal(await bcrypt.compare(winningPassword, winner.password), true)

    const legacy = emailFor("legacy")
    const oldPassword = "Clave1"
    await prisma.user.create({ data: { email: legacy, password: await bcrypt.hash(oldPassword, 4) } })
    const login = await post("login", { email: legacy, password: oldPassword })
    assert.equal(login.status, 200)
    assert.ok(login.headers.get("set-cookie")?.includes("HttpOnly"))

    // 📚 Este índice temporal permite probar que un P2002 real de otra clave llega al manejador global.
    const globalAlias = "registro-qa-clave-ajena"
    await prisma.user.update({ where: { email: legacy }, data: { globalAlias } })
    await prisma.$executeRaw`CREATE UNIQUE INDEX "register_qa_other_key" ON "User" ("globalAlias") WHERE "globalAlias" = 'registro-qa-clave-ajena'`
    try {
      assert.equal((await register(emailFor("unrelated-error"), password, { ...input, globalAlias })).status, 500)
    } finally {
      await prisma.$executeRaw`DROP INDEX "register_qa_other_key"`
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } })
    await prisma.$disconnect()
  }
})
