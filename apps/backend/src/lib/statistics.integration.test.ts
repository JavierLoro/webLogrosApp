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
import seasonsRouter from "../routes/seasons"
import progressRouter from "../routes/progress"
import prisma from "./prisma"

type Json = any
type Method = "GET" | "POST" | "PATCH" | "DELETE"

// 📚 La prueba vive detrás de una guardia de base temporal: evita que una suite de dominio escriba en CT112.
test("estadísticas por equipo, edición dual y logros vinculados", { skip: process.env.CUSTOM_STATISTICS_TEST !== "1", timeout: 120_000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1", "base aislada obligatoria")
  assert.equal(database.port, "5432", "base aislada obligatoria")
  assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/, "base aislada obligatoria")

  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/equipos/:slug", equiposRouter)
  app.use("/equipos/:slug", seasonsRouter)
  app.use("/equipos/:slug", progressRouter)
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const call = async (path: string, actor?: number, method: Method = "GET", body?: Json) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        Origin: mediaAllowedOriginsFromProcess()[0],
        ...(actor === undefined ? {} : { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { status: response.status, cache: response.headers.get("cache-control"), body: text ? JSON.parse(text) : null }
  }

  const run = randomUUID()
  const credit = async (logroId: number, userId: number) => {
    const route = await prisma.achievementRoute.findFirst({ where: { logroId, userId, endedAt: null } })
    if (!route) return 0
    const [awards, events] = await Promise.all([
      prisma.userLogro.aggregate({ where: { routeId: route.id }, _sum: { awardedPoints: true } }),
      prisma.achievementEvent.aggregate({ where: { routeId: route.id }, _sum: { pointsDelta: true } }),
    ])
    return (awards._sum.awardedPoints ?? 0) + (events._sum.pointsDelta ?? 0)
  }
  const users: number[] = []
  let teamId: number | undefined
  let otherTeamId: number | undefined
  let seasonId: number | undefined
  let statGoals: number | undefined
  let statAssists: number | undefined
  let nextSeasonId: number | undefined
  try {
    for (const name of ["admin", "player", "rival", "outsider"]) {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", globalAlias: name, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
      users.push(user.id)
    }
    const [admin, player, rival, outsider] = users
    const team = await prisma.team.create({ data: { slug: `statistics-${run}`, nombre: "Estadísticas", miembros: { create: [
      { userId: admin, role: "TEAM_ADMIN" }, { userId: player, displayName: "Jugador Uno" }, { userId: rival, displayName: "Jugador Dos" },
    ] } } })
    teamId = team.id
    const otherTeam = await prisma.team.create({ data: { slug: `statistics-other-${run}`, nombre: "Otro equipo", miembros: { create: { userId: outsider } } } })
    otherTeamId = otherTeam.id
    const season = await prisma.season.create({ data: { teamId: team.id, name: "2026", startsAt: new Date("2026-01-01"), endsAt: new Date("2026-12-31"), status: "ACTIVE" } })
    seasonId = season.id
    const nextSeason = await prisma.season.create({ data: { teamId: team.id, name: "2027", startsAt: new Date("2027-01-01"), endsAt: new Date("2027-12-31"), status: "PLANNED" } })
    nextSeasonId = nextSeason.id
    const base = `/equipos/${team.slug}`

    assert.equal((await call(`${base}/estadisticas`, player)).status, 200)
    assert.equal((await call(`${base}/estadisticas?seasonId=1e0`, player)).status, 400)
    assert.equal((await call(`${base}/estadisticas?seasonId=${season.id}&seasonId=1`, player)).status, 400)
    assert.equal((await call(`${base}/admin/estadisticas`, outsider)).status, 403)
    assert.equal((await call(`${base}/admin/estadisticas`, player)).status, 403)

    const createdGoals = await call(`${base}/admin/estadisticas`, admin, "POST", { name: "Goles", unit: "goles" })
    assert.equal(createdGoals.status, 201)
    statGoals = createdGoals.body.id
    const createdAssists = await call(`${base}/admin/estadisticas`, admin, "POST", { name: "Asistencias", unit: "asistencias" })
    assert.equal(createdAssists.status, 201)
    statAssists = createdAssists.body.id
    const race = await Promise.all([
      call(`${base}/admin/estadisticas`, admin, "POST", { name: "Carreras" }),
      call(`${base}/admin/estadisticas`, admin, "POST", { name: "Carreras" }),
    ])
    assert.deepEqual(race.map(item => item.status).sort(), [201, 409])
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}`, admin, "PATCH", { name: "Goles marcados" })).status, 200)
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}`, admin, "PATCH", { archived: true })).status, 200)
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}`, admin, "PATCH", { archived: false })).status, 200)

    const progressive = await prisma.logro.create({ data: { teamId: team.id, nombre: "Diez goles", puntos: 20, kind: "PROGRESSIVE", scope: "SEASONAL", targetValue: 10 } })
    const leader = await prisma.logro.create({ data: { teamId: team.id, nombre: "Máximo goleador", puntos: 15, kind: "STANDARD", scope: "SEASONAL" } })
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, admin, "POST", { logroId: progressive.id, statisticId: statGoals, mode: "THRESHOLD", threshold: "10" })).status, 201)
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, admin, "POST", { logroId: leader.id, statisticId: statGoals, mode: "MAXIMUM" })).status, 201)
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, player, "POST", { logroId: leader.id, statisticId: statGoals, mode: "MAXIMUM" })).status, 403)

    let batch = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [
      { userId: player, value: "10.5000", expectedVersion: 0 }, { userId: rival, value: "8", expectedVersion: 0 },
    ] })
    assert.equal(batch.status, 200)
    let playerStats = await call(`${base}/jugadores/${player}/estadisticas?seasonId=${seasonId}`, player)
    assert.equal(playerStats.status, 200)
    assert.equal(playerStats.body.find((item: Json) => item.id === statGoals).values[0].value, "10.5")
    assert.equal(playerStats.body.find((item: Json) => item.id === statGoals).global, "10.5")

    const adminStats = await call(`${base}/estadisticas?seasonId=${seasonId}`, admin)
    assert.equal(adminStats.status, 200)
    const goalValue = adminStats.body.find((item: Json) => item.id === statGoals).values.find((item: Json) => item.userId === player)
    assert.equal(goalValue.previousValue, null)
    assert.equal(typeof goalValue.version, "number")
    assert.equal("updatedById" in goalValue, true)
    const publicStats = await call(`${base}/estadisticas?seasonId=${seasonId}`, player)
    assert.equal(publicStats.status, 200)
    assert.equal("updatedById" in publicStats.body[0].values[0], false)
    assert.equal("previousValue" in publicStats.body[0].values[0], false)

    const noOp = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "10.5", expectedVersion: goalValue.version }] })
    assert.equal(noOp.status, 200)
    const stale = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "11", expectedVersion: goalValue.version - 1 }] })
    assert.equal(stale.status, 409)

    const atomic = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "12", expectedVersion: goalValue.version }, { userId: outsider, value: "1", expectedVersion: 0 }] })
    assert.equal(atomic.status, 404)
    playerStats = await call(`${base}/jugadores/${player}/estadisticas?seasonId=${seasonId}`, player)
    assert.equal(playerStats.body.find((item: Json) => item.id === statGoals).values[0].value, "10.5")

    const playerEdit = await call(`${base}/admin/jugadores/${player}/estadisticas`, admin, "PATCH", { seasonId, values: [{ statisticId: statGoals, value: "12", expectedVersion: goalValue.version }, { statisticId: statAssists, value: "3.2500", expectedVersion: 0 }] })
    assert.equal(playerEdit.status, 200)
    const zero = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: rival, value: "0", expectedVersion: 1 }] })
    assert.equal(zero.status, 200)
    const absent = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: rival, value: null, expectedVersion: 2 }] })
    assert.equal(absent.status, 200)

    const afterThreshold = await prisma.userLogro.findFirst({ where: { userId: player, logroId: progressive.id, retiredAt: null } })
    assert.ok(afterThreshold, "la meta vinculada debe concederse automáticamente")
    const beforeLeader = await prisma.userLogro.findFirst({ where: { userId: player, logroId: leader.id, retiredAt: null } })
    assert.ok(beforeLeader, "el líder positivo debe recibir premio provisional")
    assert.equal(await credit(leader.id, player), 15)
    const rivalLead = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: rival, value: "20", expectedVersion: 0 }] })
    assert.equal(rivalLead.status, 200)
    assert.equal(await prisma.userLogro.count({ where: { userId: player, logroId: leader.id, retiredAt: null } }), 0)
    assert.ok(await prisma.userLogro.findFirst({ where: { userId: rival, logroId: leader.id, retiredAt: null } }))
    assert.equal(await credit(leader.id, player), 0)
    assert.equal(await credit(leader.id, rival), 15)
    const tie = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "20", expectedVersion: 2 }] })
    assert.equal(tie.status, 200)
    assert.ok(await prisma.userLogro.findFirst({ where: { userId: player, logroId: leader.id, retiredAt: null } }))
    assert.ok(await prisma.userLogro.findFirst({ where: { userId: rival, logroId: leader.id, retiredAt: null } }))
    assert.equal(await credit(leader.id, player), 15)
    assert.equal(await credit(leader.id, rival), 15)

    // Los niveles automáticos deben subir, bajar con los puntos exactos y volver a subir sin duplicar créditos.
    const levelled = await prisma.logro.create({ data: { teamId: team.id, nombre: "Escalera de goles", puntos: 0, kind: "LEVELLED", scope: "SEASONAL", levels: { create: [
      { level: "BRONZE", targetValue: 1, totalPoints: 10 }, { level: "SILVER", targetValue: 2, totalPoints: 20 },
      { level: "GOLD", targetValue: 3, totalPoints: 30 }, { level: "PLATINUM", targetValue: 4, totalPoints: 40 },
    ] } } })
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, admin, "POST", { logroId: levelled.id, statisticId: statGoals, mode: "THRESHOLD", threshold: "1" })).status, 201)
    assert.equal(await credit(levelled.id, player), 40)
    let levelUpdate = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "1", expectedVersion: 3 }] })
    assert.equal(levelUpdate.status, 200)
    levelUpdate = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "3", expectedVersion: 4 }] })
    assert.equal(levelUpdate.status, 200)
    assert.ok(await prisma.achievementEvent.findFirst({ where: { route: { logroId: levelled.id, userId: player }, action: "GRANT", level: "GOLD" } }))
    assert.equal(await credit(levelled.id, player), 30)
    levelUpdate = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "2", expectedVersion: 5 }] })
    assert.equal(levelUpdate.status, 200)
    const silverCredit = await prisma.achievementEvent.findFirst({ where: { route: { logroId: levelled.id, userId: player }, action: "GRANT", level: "SILVER" } })
    assert.ok(silverCredit)
    assert.equal(await credit(levelled.id, player), 20)
    assert.equal(await prisma.achievementEvent.aggregate({ _sum: { pointsDelta: true }, where: { route: { logroId: levelled.id, userId: player } } }).then(result => result._sum.pointsDelta), 20)
    levelUpdate = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "0", expectedVersion: 6 }] })
    assert.equal(levelUpdate.status, 200)
    assert.equal(await prisma.userLogro.count({ where: { logroId: levelled.id, userId: player, retiredAt: null } }), 0)
    assert.equal(await credit(levelled.id, player), 0)
    levelUpdate = await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "3", expectedVersion: 7 }] })
    assert.equal(levelUpdate.status, 200)
    assert.equal(await prisma.userLogro.count({ where: { logroId: levelled.id, userId: player, retiredAt: null } }), 1)
    assert.equal(await credit(levelled.id, player), 30)

    const decimal = await prisma.logro.create({ data: { teamId: team.id, nombre: "Asistencia precisa", puntos: 7, kind: "PROGRESSIVE", scope: "SEASONAL", targetValue: 11 } })
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, admin, "POST", { logroId: decimal.id, statisticId: statAssists, mode: "THRESHOLD", threshold: "10.6" })).status, 201)
    const decimalLink = await prisma.achievementStatisticLink.findFirstOrThrow({ where: { logroId: decimal.id, statisticId: statAssists } })
    assert.equal(decimalLink.threshold?.toString(), "10.6")
    const decimalUpdate = await call(`${base}/admin/jugadores/${player}/estadisticas`, admin, "PATCH", { seasonId, values: [{ statisticId: statAssists, value: "10.5", expectedVersion: 1 }] })
    assert.equal(decimalUpdate.status, 200)
    assert.equal(await prisma.userLogro.count({ where: { logroId: decimal.id, userId: player, retiredAt: null } }), 0)
    const decimalProgress = await call(`${base}/logros/${decimal.id}/progreso?seasonId=${seasonId}`, player)
    assert.equal(decimalProgress.status, 200)
    assert.equal(decimalProgress.body.currentValue, 10.5)
    assert.equal(decimalProgress.body.targetValue, 10.6)
    assert.equal(decimalProgress.body.status, "IN_PROGRESS")
    assert.equal((await call(`${base}/admin/jugadores/${player}/estadisticas`, admin, "PATCH", { seasonId, values: [{ statisticId: statAssists, value: "10.6", expectedVersion: 2 }] })).status, 200)
    assert.equal(await prisma.userLogro.count({ where: { logroId: decimal.id, userId: player, retiredAt: null } }), 1)
    const awardedProgress = await call(`${base}/logros/${decimal.id}/progreso?seasonId=${seasonId}`, player)
    assert.equal(awardedProgress.status, 200)
    assert.equal(awardedProgress.body.currentValue, 10.6)
    assert.equal(awardedProgress.body.status, "AWARDED")

    // La baja HTTP exige confirmación y el reingreso obtiene una membresía nueva, sin stats heredadas.
    const membership = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player, teamId: team.id } } })
    assert.equal((await call(`${base}/admin/jugadores/${player}/eliminar`, admin, "POST", { confirm: false, expectedMembershipId: membership.id })).status, 400)
    assert.equal((await call(`${base}/admin/jugadores/${player}/eliminar`, admin, "POST", { confirm: true, expectedMembershipId: membership.id })).status, 200)
    const rejoined = await prisma.teamMembership.create({ data: { userId: player, teamId: team.id, displayName: "Jugador reingresado" } })
    assert.notEqual(rejoined.id, membership.id)
    assert.equal((await call(`${base}/jugadores/${player}/estadisticas?seasonId=${seasonId}`, admin)).body.every((item: Json) => item.values.every((value: Json) => value.userId !== player)), true)

    const closed = await call(`${base}/admin/temporadas/${nextSeasonId}/activar`, admin, "POST", {})
    assert.equal(closed.status, 200)
    const snapshot = await prisma.season.findUniqueOrThrow({ where: { id: seasonId }, select: { rankingSnapshot: true } })
    assert.ok(snapshot.rankingSnapshot)
    assert.equal(await credit(leader.id, rival), 15, "el cierre no suma otra vez el premio provisional")
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId, values: [{ userId: player, value: "30", expectedVersion: 3 }] })).status, 409)
    assert.equal((await call(`${base}/estadisticas?seasonId=${seasonId}`, player)).status, 200)
    assert.deepEqual((await prisma.season.findUniqueOrThrow({ where: { id: seasonId }, select: { rankingSnapshot: true } })).rankingSnapshot, snapshot.rankingSnapshot)

    assert.equal((await prisma.season.findUniqueOrThrow({ where: { id: seasonId }, select: { status: true } })).status, "CLOSED")
    const permanent = await prisma.logro.create({ data: { teamId: team.id, nombre: "Acumulado entre ediciones", puntos: 9, kind: "PROGRESSIVE", scope: "PERMANENT", targetValue: 25 } })
    assert.equal((await call(`${base}/admin/estadisticas/vinculos`, admin, "POST", { logroId: permanent.id, statisticId: statGoals, mode: "THRESHOLD", threshold: "25" })).status, 201)
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId: nextSeasonId, values: [{ userId: rival, value: "6", expectedVersion: 0 }] })).status, 200)
    assert.equal((await call(`${base}/jugadores/${rival}/estadisticas`, rival)).body.find((row: Json) => row.id === statGoals).global, "26")
    assert.equal(await credit(permanent.id, rival), 9)
    assert.equal((await call(`${base}/admin/estadisticas/${statGoals}/valores`, admin, "PATCH", { seasonId: nextSeasonId, values: [{ userId: rival, value: "1", expectedVersion: 1 }] })).status, 200)
    assert.equal(await credit(permanent.id, rival), 0)
    assert.deepEqual((await prisma.season.findUniqueOrThrow({ where: { id: seasonId }, select: { rankingSnapshot: true } })).rankingSnapshot, snapshot.rankingSnapshot)
    const rivalMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: rival, teamId: team.id } } })
    await assert.rejects(prisma.teamStatisticValue.create({ data: { teamId: otherTeam.id, statisticId: statAssists!, userId: rival, membershipId: rivalMember.id, seasonId: nextSeasonId!, value: "1", updatedById: admin } }), { code: "P2003" })
  } finally {
    try {
      if (teamId !== undefined) {
      await prisma.achievementEvent.deleteMany({ where: { route: { logro: { teamId } } } })
      await prisma.userLogro.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementRoute.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementProgress.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementLevel.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementStatisticLink.deleteMany({ where: { teamId } })
      await prisma.teamStatisticValue.deleteMany({ where: { teamId } })
      await prisma.teamStatistic.deleteMany({ where: { teamId } })
      await prisma.logro.deleteMany({ where: { teamId } })
      await prisma.season.deleteMany({ where: { teamId } })
      await prisma.teamMembership.deleteMany({ where: { teamId } })
      await prisma.team.delete({ where: { id: teamId } })
      }
      if (otherTeamId !== undefined) {
      await prisma.teamMembership.deleteMany({ where: { teamId: otherTeamId } })
      await prisma.team.delete({ where: { id: otherTeamId } })
      }
      if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } })
    } finally {
      await prisma.$disconnect()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
})
