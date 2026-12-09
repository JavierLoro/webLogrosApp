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

// 📚 HTTP y PostgreSQL aislados comprueban la foto histórica, el aislamiento y los consumidores reales.
test("temporada compartida: catálogo/dashboard congelados y consulta coherente", { skip: process.env.TEAM_PERIOD_TEST !== "1", timeout: 90000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1"); assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/)
  const app = express(); app.use(express.json(), cookieParser()); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const run = randomUUID()
  try {
    const users = await Promise.all(["admin", "player", "later", "outsider"].map(name => prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", globalAlias: name, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
    const [admin, player, later, outsider] = users.map(user => user.id)
    const team = await prisma.team.create({ data: { slug: `period-${run}`, nombre: "Períodos", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player }, { userId: later }] } } })
    const other = await prisma.team.create({ data: { slug: `other-${run}`, nombre: "Otro", miembros: { create: { userId: outsider } } } })
    const season = (teamId: number, name: string, status: "ACTIVE" | "CLOSED" | "PLANNED") => prisma.season.create({ data: { teamId, name, status, startsAt: new Date("2024-01-01"), endsAt: new Date("2024-12-31") } })
    const active = await season(team.id, "Actual", "ACTIVE"), closed = await season(team.id, "Cerrada", "CLOSED"), planned = await season(team.id, "Futura", "PLANNED"), missing = await season(team.id, "Sin foto", "CLOSED"), foreign = await season(other.id, "Ajena", "ACTIVE")
    const permanent = await prisma.logro.create({ data: { teamId: team.id, nombre: "Permanente", puntos: 10 } })
    const seasonal = await prisma.logro.create({ data: { teamId: team.id, nombre: "Estacional", puntos: 20, scope: "SEASONAL" } })
    const future = await prisma.logro.create({ data: { teamId: team.id, nombre: "Posterior al cierre", puntos: 500 } })
    const secret = await prisma.logro.create({ data: { teamId: team.id, nombre: "PRIVATE_SECRET_PERIOD", puntos: 50, isSecret: true } })
    const progressive = await prisma.logro.create({ data: { teamId: team.id, nombre: "Progresivo histórico", puntos: 7, scope: "SEASONAL", kind: "PROGRESSIVE", targetValue: 5 } })
    const baseAward = await prisma.userLogro.create({ data: { userId: player, logroId: permanent.id, awardedPoints: 10 } })
    const oldAward = await prisma.userLogro.create({ data: { userId: player, logroId: seasonal.id, seasonId: closed.id, awardedPoints: 20, retiredAt: new Date() } })
    const route = await prisma.achievementRoute.create({ data: { logroId: progressive.id, userId: player, scope: "SEASONAL", seasonId: closed.id, generation: 1, currentValue: 4, endedAt: new Date() } })
    const endedAward = await prisma.userLogro.create({ data: { userId: player, logroId: progressive.id, seasonId: closed.id, routeId: route.id, awardedPoints: 7, retiredAt: new Date() } })
    await prisma.userLogro.create({ data: { userId: player, logroId: seasonal.id, seasonId: active.id, awardedPoints: 99 } })
    await prisma.userLogro.create({ data: { userId: player, logroId: future.id, awardedPoints: 500 } })
    const snapshot = { players: [{ id: player, displayName: "player", role: "PLAYER", joinedAt: new Date().toISOString(), puntos: 44, logrosCount: 3, position: 1, ultimoLogro: { id: seasonal.id, nombre: seasonal.nombre, fecha: new Date().toISOString() } }], totals: { members: 1, catalog: 5, awards: 3, points: 44, uniqueEarned: 3, participants: 1 }, awardIds: [baseAward.id, oldAward.id, endedAward.id], awardPoints: { [String(baseAward.id)]: 10, [String(oldAward.id)]: 27, [String(endedAward.id)]: 7 } }
    await prisma.season.update({ where: { id: closed.id }, data: { rankingSnapshot: { ...snapshot, totals: { ...snapshot.totals, points: 1 } } } })
    await prisma.seasonRankingRevision.create({ data: { seasonId: closed.id, revision: 1, snapshot } })
    await prisma.solicitudLogro.createMany({ data: [{ userId: player, logroId: permanent.id }, { userId: player, logroId: seasonal.id, seasonId: closed.id }, { userId: player, logroId: seasonal.id, seasonId: active.id }] })
    const call = async (suffix: string, actor: number | null = player) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/equipos/${team.slug}${suffix}`, { headers: actor === null ? {} : { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` } })
      return { status: response.status, body: await response.json() as any }
    }
    const current = await call("/dashboard?seasonId=current"); assert.equal(current.status, 200); assert.equal(current.body.totals.points, 609)
    const historical = await call(`/dashboard?seasonId=${closed.id}`); assert.equal(historical.status, 200); assert.equal(historical.body.totals.points, 44); assert.equal(historical.body.me.puntos, 44); assert.equal(historical.body.me.position, 1)
    assert.equal(historical.body.recentAwards.length, 3); assert.ok(historical.body.recentAwards.some((row: any) => row.id === endedAward.id)); assert.ok(!historical.body.recentAwards.some((row: any) => row.logro.id === future.id))
    assert.equal((await call(`/dashboard?seasonId=${closed.id}`, later)).body.me.position, null)
    const catalog = await call(`/logros?seasonId=${closed.id}`); assert.equal(catalog.status, 200)
    assert.equal(catalog.body.find((row: any) => row.id === future.id).earnedByMe, false)
    assert.equal(catalog.body.find((row: any) => row.id === seasonal.id).earnedByMe, true)
    assert.equal(catalog.body.find((row: any) => row.id === seasonal.id).holdersCount, 1)
    const pastProgress = catalog.body.find((row: any) => row.id === progressive.id); assert.equal(pastProgress.progress.currentValue, 4); assert.equal(pastProgress.progress.effectivePoints, 7)
    assert.deepEqual(catalog.body.find((row: any) => row.id === secret.id), { id: secret.id, isSecret: true, isHidden: true }); assert.ok(!JSON.stringify(catalog.body).includes("PRIVATE_SECRET_PERIOD"))
    assert.equal((await call(`/logros/${seasonal.id}?seasonId=${closed.id}`)).body.earnedByMe, true)
    const directory = await call(`/jugadores?seasonId=${closed.id}`); assert.equal(directory.body.length, 3); assert.equal(directory.body.find((row: any) => row.id === later).position, 0)
    assert.equal((await call(`/solicitudes?seasonId=${closed.id}`)).body.length, 2)
    assert.equal((await call("/solicitudes?seasonId=current")).body.length, 2)
    assert.equal((await call("/solicitudes")).body.length, 3)
    assert.equal((await call(`/admin/solicitudes?status=all&seasonId=${closed.id}`, admin)).body.length, 2)
    for (const endpoint of ["dashboard", "logros", `logros/${seasonal.id}`, "jugadores", "ranking", "solicitudes"]) {
      assert.equal((await call(`/${endpoint}?seasonId=${foreign.id}`)).status, 404)
      assert.equal((await call(`/${endpoint}?seasonId=${planned.id}`)).status, 409)
      assert.equal((await call(`/${endpoint}?seasonId=${missing.id}`)).status, 409)
      assert.equal((await call(`/${endpoint}?seasonId=1e2`)).status, 400)
      assert.equal((await call(`/${endpoint}?seasonId=1&seasonId=2`)).status, 400)
      assert.equal((await call(`/${endpoint}?seasonId=2147483648`)).status, 400)
      assert.equal((await call(`/${endpoint}?seasonId=0`)).status, 400)
      assert.equal((await call(`/${endpoint}?seasonId=${closed.id}`, outsider)).status, 403)
      assert.equal((await call(`/${endpoint}?seasonId=${closed.id}`, null)).status, 401)
    }
    assert.equal((await call(`/temporadas/${planned.id}/ranking`)).status, 409)
    assert.equal((await call(`/jugadores/${player}?seasonId=current`)).status, 200)
    assert.equal((await call(`/jugadores/${player}/estadisticas?seasonId=current`)).status, 200)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
