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
import { recordParticipation, readParticipation, participationWeek } from "./participation"
import { readRankingInsights, selectEvolutionPlayers } from "./rankingInsights"
import { submitDraft } from "./achievementDrafts"

// 📚 HTTP/BD efímeros prueban puntos y participación con las mismas transacciones que usa la app.
test("ranking completo: movimientos, cierres, actividad y participación sin diario", { skip: process.env.RANKING_INSIGHTS_TEST !== "1", timeout: 90000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1"); assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/)
  process.env.MEDIA_ALLOWED_ORIGINS = "http://localhost:3000"
  const app = express(); app.use(express.json(), cookieParser()); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const now = new Date(), ago = (days: number) => new Date(now.getTime() - days * 86400000), run = randomUUID()
  try {
    const users = await Promise.all(["admin", "player", "second", "outsider"].map(name => prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", globalAlias: name, ageDeclaredAt: now, agePolicyVersion: "16-v1" } })))
    const [admin, player, second, outsider] = users.map(user => user.id)
    const team = await prisma.team.create({ data: { slug: `insights-${run}`, nombre: "Insights", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player }, { userId: second }] } } })
    const other = await prisma.team.create({ data: { slug: `other-${run}`, nombre: "Otro", miembros: { create: { userId: outsider } } } })
    const season = await prisma.season.create({ data: { teamId: team.id, name: "Activa", startsAt: ago(365), endsAt: ago(-365), status: "ACTIVE" } })
    const achievement = (name: string, scope: "PERMANENT" | "SEASONAL" = "SEASONAL") => prisma.logro.create({ data: { teamId: team.id, nombre: name, puntos: 10, scope } })
    const permanent = await achievement("Saldo previo", "PERMANENT"), manual = await achievement("Manual"), automatic = await achievement("Líder"), levelled = await prisma.logro.create({ data: { teamId: team.id, nombre: "Niveles", puntos: 0, scope: "SEASONAL", kind: "LEVELLED", levels: { create: [{ level: "BRONZE", targetValue: 1, totalPoints: 10 }, { level: "SILVER", targetValue: 2, totalPoints: 20 }, { level: "GOLD", targetValue: 3, totalPoints: 40 }, { level: "PLATINUM", targetValue: 4, totalPoints: 60 }] } } }), ended = await achievement("Trasladado"), tied = await achievement("Empate"), hidden = await prisma.logro.create({ data: { teamId: team.id, nombre: "HIDDEN_INSIGHTS", puntos: 100, isSecret: true } }), requestable = await achievement("Reclamable")
    const route = (logroId: number, endedAt: Date | null = null) => prisma.achievementRoute.create({ data: { logroId, userId: player, seasonId: season.id, scope: "SEASONAL", generation: 1, endedAt } })
    const m = await route(manual.id), a = await route(automatic.id), l = await route(levelled.id), e = await route(ended.id, ago(3))
    const event = (routeId: number, days: number, action: "GRANT" | "REVOKE" | "CORRECT_POINTS", pointsDelta: number, level: "BRONZE" | "GOLD" | null = null) => prisma.achievementEvent.create({ data: { routeId, actorId: admin, action, pointsDelta, level, operationKey: randomUUID(), createdAt: ago(days) } })
    const base = await prisma.userLogro.create({ data: { userId: player, logroId: permanent.id, awardedPoints: 10, fecha: ago(60) } })
    await prisma.userLogro.create({ data: { userId: player, logroId: manual.id, seasonId: season.id, routeId: m.id, awardedPoints: 100, fecha: ago(35), retiredAt: ago(7) } })
    await event(m.id, 35, "GRANT", 0); await event(m.id, 14, "CORRECT_POINTS", 20); await event(m.id, 7, "REVOKE", -120)
    await prisma.userLogro.create({ data: { userId: player, logroId: manual.id, seasonId: season.id, routeId: m.id, awardedPoints: 100, fecha: ago(2) } }); await event(m.id, 2, "GRANT", 0)
    await prisma.userLogro.create({ data: { userId: player, logroId: automatic.id, seasonId: season.id, routeId: a.id, awardedPoints: 0, fecha: ago(5) } })
    await event(a.id, 5, "GRANT", 20); await event(a.id, 4, "REVOKE", -20); await event(a.id, 3, "GRANT", 20)
    await prisma.userLogro.create({ data: { userId: player, logroId: levelled.id, seasonId: season.id, routeId: l.id, awardedPoints: 0, isLevelMarker: true, fecha: ago(5) } })
    await event(l.id, 5, "GRANT", 10, "BRONZE"); await event(l.id, 1, "GRANT", 30, "GOLD")
    await prisma.userLogro.create({ data: { userId: player, logroId: ended.id, seasonId: season.id, routeId: e.id, awardedPoints: 50, fecha: ago(20) } })
    await prisma.userLogro.create({ data: { userId: second, logroId: tied.id, seasonId: season.id, awardedPoints: 60, fecha: ago(2) } })
    const call = async (path: string, method = "GET", actor: number | null = player, origin = "http://localhost:3000") => {
      const response = await fetch(`http://127.0.0.1:${address.port}/equipos/${team.slug}${path}`, { method, headers: { Origin: origin, ...(actor === null ? {} : { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` }) } })
      return { status: response.status, body: response.status === 204 ? null : await response.json() as any }
    }
    const sample = [500, 106, 105, 100, 95, 100, 0].map((puntos, index) => ({ id: index + 1, puntos, position: index + 1 }))
    assert.deepEqual(selectEvolutionPlayers(sample, 4).map(row => row.id), [4, 6, 3, 5])
    assert.deepEqual(selectEvolutionPlayers(sample.slice(0, 2), 2).map(row => row.id), [2, 1])
    assert.deepEqual(selectEvolutionPlayers(sample, 999), [])
    assert.deepEqual(selectEvolutionPlayers([{ id: 1, puntos: 0, position: 1 }], 1).map(row => row.id), [1])
    const insight = await readRankingInsights(team.id, player, season.id, 8, now)
    assert.equal(insight.evolution.available, true)
    assert.equal(insight.evolution.series[0].points[7]?.points, 170)
    assert.equal(insight.ranking.players[0].puntos, insight.evolution.series[0].points[7]?.points)
    assert.ok(insight.evolution.series[0].points.some((point, index, list) => index > 0 && point.points < list[index - 1].points), "La serie conserva bajadas reales")
    assert.equal(insight.evolution.series[0].points.length, 8)
    assert.equal(insight.evolution.series[0].id, player); assert.equal(insight.evolution.series[0].isSelf, true)
    assert.equal(insight.progress.delta, 60); assert.deepEqual(insight.progress.players.map(row => row.id).sort(), [player, second].sort())
    assert.equal(insight.activity.items[0].level, "GOLD"); assert.equal(insight.activity.items[0].user.id, player)
    assert.ok(insight.activity.items.filter(row => row.user.id === player).length > 1)
    assert.ok(!JSON.stringify(insight).includes("HIDDEN_INSIGHTS"))
    assert.equal((await call("/ranking/actividad?limit=2&offset=2")).body.items.length, 2)
    for (const query of ["weeks=3", "weeks=9", "weeks=4&weeks=8", "weeks=4&unknown=1", `viewerId=${admin}`, "seasonId=1e2"]) assert.equal((await call(`/ranking/insights?${query}`)).status, 400)
    assert.equal((await call("/ranking/insights", "GET", admin)).body.evolution.series[0].id, admin)
    assert.equal((await call("/ranking/insights", "GET", outsider)).status, 403); assert.equal((await call("/ranking/insights", "GET", null)).status, 401)
    const foreign = await prisma.season.create({ data: { teamId: other.id, name: "Ajena", startsAt: ago(10), endsAt: now } })
    assert.equal((await call(`/ranking/insights?seasonId=${foreign.id}`)).status, 404)
    const member = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player, teamId: team.id } } })
    const tracked = async () => (await prisma.$queryRaw<Array<{ current: number; best: number }>>`SELECT "current", "best" FROM "TeamParticipation" WHERE "membershipId"=${member.id}`)[0]
    assert.equal(await tracked(), undefined)
    await call(`/logros/${manual.id}`); assert.equal(await tracked(), undefined)
    assert.equal((await call(`/logros/${hidden.id}/consulta`, "POST")).status, 404); assert.equal(await tracked(), undefined)
    assert.equal((await call(`/logros/${manual.id}/consulta`, "POST", player, "https://evil.invalid")).status, 403)
    assert.equal((await call(`/logros/${manual.id}/consulta`, "POST")).status, 204); assert.equal((await tracked()).current, 1)
    await Promise.all(Array.from({ length: 4 }, () => call(`/logros/${manual.id}/consulta`, "POST"))); assert.equal((await tracked()).current, 1)
    await prisma.$executeRaw`DELETE FROM "TeamParticipation" WHERE "membershipId"=${member.id}`
    assert.equal((await call(`/logros/${requestable.id}/solicitudes`, "POST")).status, 201); assert.equal((await tracked()).current, 1)
    await prisma.$executeRaw`DELETE FROM "TeamParticipation" WHERE "membershipId"=${member.id}`
    assert.equal((await call(`/logros/${requestable.id}/solicitudes`, "POST")).status, 409); assert.equal(await tracked(), undefined)
    await prisma.$transaction(tx => recordParticipation(tx, team.id, player, ago(21)))
    await prisma.$transaction(tx => recordParticipation(tx, team.id, player, ago(14)))
    await prisma.$transaction(tx => recordParticipation(tx, team.id, player, ago(7)))
    assert.equal((await tracked()).current, 3); assert.equal((await readParticipation(team.id, now)).players.find(row => row.id === player)?.current, 3)
    assert.equal((await readParticipation(team.id, ago(-14))).players.find(row => row.id === player)?.current, 0)
    await prisma.$transaction(tx => recordParticipation(tx, team.id, player, ago(-14))); assert.deepEqual(await tracked(), { current: 1, best: 3 })
    assert.equal(participationWeek(new Date("2026-03-29T21:59:59Z")) + 1, participationWeek(new Date("2026-03-29T22:00:00Z")))
    assert.equal(participationWeek(new Date("2026-10-25T22:59:59Z")) + 1, participationWeek(new Date("2026-10-25T23:00:00Z")))
    // 📚 Una propuesta con imagen simulada válida prueba el commit real sin arrancar S3 ni generar assets.
    const job = await prisma.mediaJob.create({ data: { ownerId: second, teamId: team.id, resourceKey: `fixture:${run}`, status: "SUCCEEDED", completedAt: now } })
    const asset = await prisma.mediaAsset.create({ data: { jobId: job.id, teamId: team.id, state: "READY", variants: [{ key: "fixture", filename: "image-1x1.png", size: 1, width: 1, height: 1, format: "png", sha256: "a".repeat(64) }] } })
    const draft = await prisma.achievementDraft.create({ data: { teamId: team.id, userId: second, purpose: "PROPOSAL", imageAssetId: asset.id, fields: { nombre: "Propuesta válida", descripcion: "Fixture", criterios: ["Criterio"] } } })
    const store = { put: async () => {}, head: async () => ({ contentType: "image/png", contentLength: 1 }), get: async () => null, delete: async () => {} }
    await submitDraft(second, team.id, draft.id, draft.version, "PROPOSAL", store)
    assert.equal((await readParticipation(team.id, now)).players.find(row => row.id === second)?.current, 1)
    const closed = await prisma.season.create({ data: { teamId: team.id, name: "Antigua", startsAt: ago(60), endsAt: ago(2), status: "CLOSED" } })
    const award = await prisma.userLogro.create({ data: { userId: player, logroId: manual.id, seasonId: closed.id, awardedPoints: 33, fecha: ago(10) } })
    const snapshot = { players: [{ id: player, displayName: "player", role: "PLAYER", joinedAt: now.toISOString(), puntos: 43, logrosCount: 2, position: 1, ultimoLogro: null }], totals: { members: 1, catalog: 8, awards: 2, points: 43, uniqueEarned: 2, participants: 1 }, awardIds: [base.id, award.id], awardPoints: { [String(base.id)]: 10, [String(award.id)]: 33 } }
    await prisma.season.update({ where: { id: closed.id }, data: { rankingSnapshot: snapshot } })
    assert.equal((await readRankingInsights(team.id, player, closed.id)).evolution.available, false)
    await prisma.season.update({ where: { id: closed.id }, data: { rankingSnapshot: { ...snapshot, insightsCapturedAt: now.toISOString() } } })
    const past = await readRankingInsights(team.id, player, closed.id); assert.equal(past.evolution.available, true); assert.equal(past.evolution.series[0].points[7]?.points, 43)
    const absent = await readRankingInsights(team.id, second, closed.id); assert.equal(absent.evolution.available, false); assert.equal(absent.evolution.reason, "NO_PARTICIPATION"); assert.deepEqual(absent.evolution.series, [])
    await prisma.seasonRankingRevision.create({ data: { seasonId: closed.id, revision: 1, snapshot: { ...snapshot, insightsCapturedAt: now.toISOString(), players: [{ ...snapshot.players[0], puntos: 99 }] } } })
    assert.equal((await readRankingInsights(team.id, player, closed.id)).evolution.available, false)
    assert.equal((await call(`/admin/temporadas/${season.id}/cerrar`, "POST", admin)).status, 200)
    const frozen = await prisma.season.findUniqueOrThrow({ where: { id: season.id } }); assert.ok((frozen.rankingSnapshot as any).insightsCapturedAt)
    assert.equal((await readRankingInsights(team.id, player, season.id)).evolution.available, true)
    await prisma.teamMembership.update({ where: { id: member.id }, data: { archivedAt: now } })
    assert.equal((await call(`/logros/${manual.id}/consulta`, "POST")).status, 403)
    await prisma.teamMembership.delete({ where: { id: member.id } }); assert.equal(await tracked(), undefined)
    await prisma.teamMembership.create({ data: { userId: player, teamId: team.id } }); assert.equal((await readParticipation(team.id, now)).players.find(row => row.id === player)?.best, 0)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
