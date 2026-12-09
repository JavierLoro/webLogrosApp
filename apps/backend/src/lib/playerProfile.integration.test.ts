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
import { communityContentHash } from "./communityContent"
import { controlAchievement } from "./achievementControl"

// 📚 La prueba HTTP comprueba el límite del tenant y la proyección real, no una copia del cálculo.
test("ficha contextual respeta acceso, secretos y ranking", { skip: process.env.PLAYER_PROFILE_TEST !== "1", timeout: 90000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.ok(database.hostname === "127.0.0.1" && database.port === "5432" && /^\/communityqa_[a-f0-9]+$/.test(database.pathname), "base aislada obligatoria")
  const run = randomUUID(), users: number[] = []
  const app = express(); app.use(express.json(), cookieParser()); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const call = async (path: string, actor?: number) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { headers: actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` } : {} })
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() as any }
  }
  let teamId: number | undefined, otherTeamId: number | undefined, publicationId: number | undefined, versionId: number | undefined, assetId: string | undefined, jobId: string | undefined, plannedSeasonId: number | undefined, closedSeasonId: number | undefined
  try {
    for (const name of ["admin", "player", "outsider", "archived", "platform", "age"]) {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "test", globalAlias: name, isSuperAdmin: name === "platform", ageDeclaredAt: name === "age" ? null : new Date(), agePolicyVersion: name === "age" ? null : "16-v1" } }); users.push(user.id)
    }
    const [admin, player, outsider, archived, platform, age] = users
    const team = await prisma.team.create({ data: { slug: `profile-${run}`, nombre: "Perfil", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player, displayName: "Alias contextual" }, { userId: archived, archivedAt: new Date() }, { userId: age }] } } }); teamId = team.id
    const plannedSeason = await prisma.season.create({ data: { teamId: team.id, name: "Futura", startsAt: new Date("2030-01-01"), endsAt: new Date("2030-12-31") } }); plannedSeasonId = plannedSeason.id
    const otherTeam = await prisma.team.create({ data: { slug: `profile-other-${run}`, nombre: "Otro", miembros: { create: { userId: outsider } } } }); otherTeamId = otherTeam.id
    const visible = await prisma.logro.create({ data: { teamId, nombre: "Visible", puntos: 10 } })
    const secret = await prisma.logro.create({ data: { teamId, nombre: "Secreto oculto", puntos: 5, isSecret: true } })
    const revealed = await prisma.logro.create({ data: { teamId, nombre: "Secreto revelado", puntos: 5, isSecret: true } })
    const retired = await prisma.logro.create({ data: { teamId, nombre: "Retirado", puntos: 2, retiredAt: new Date() } })
    await prisma.userLogro.create({ data: { userId: player, logroId: visible.id, awardedPoints: 10 } })
    await prisma.userLogro.create({ data: { userId: player, logroId: revealed.id, awardedPoints: 5 } })
    await prisma.userLogro.create({ data: { userId: player, logroId: retired.id, awardedPoints: 2 } })
    const progressive = await prisma.logro.create({ data: { teamId, nombre: "Progresivo", puntos: 10, kind: "PROGRESSIVE", targetValue: 10 } })
    const levelled = await prisma.logro.create({ data: { teamId, nombre: "Niveles", puntos: 0, kind: "LEVELLED", levels: { create: [
      { level: "BRONZE", targetValue: 1, totalPoints: 10 }, { level: "SILVER", targetValue: 2, totalPoints: 20 },
      { level: "GOLD", targetValue: 3, totalPoints: 30 }, { level: "PLATINUM", targetValue: 4, totalPoints: 40 },
    ] } } })
    const control = (logroId: number, expectedVersion: number, action: "CORRECT_PROGRESS" | "GRANT" | "REVOKE", extra: { value?: number; level?: "BRONZE" | "SILVER"; exception?: boolean } = {}) => controlAchievement(teamId!, logroId, admin, { userId: player, seasonId: null, expectedVersion, operationKey: randomUUID(), action, reason: "Motivo privado", ...extra })
    await control(progressive.id, 0, "CORRECT_PROGRESS", { value: 4 })
    await control(levelled.id, 0, "GRANT", { level: "BRONZE", exception: true })
    await control(levelled.id, 1, "GRANT", { level: "SILVER", exception: true })
    await control(levelled.id, 2, "REVOKE", { level: "SILVER" })
    const definition = { nombre: `Bloqueado ${run}`, descripcion: "Descripción privada moderada", criterios: [], puntos: 3, scope: "PERMANENT", kind: "STANDARD", targetValue: null, isSecret: false, levels: null }
    const source = await prisma.logro.create({ data: { teamId: otherTeam.id, nombre: definition.nombre, descripcion: definition.descripcion, puntos: 3 } })
    const job = await prisma.mediaJob.create({ data: { ownerId: outsider, teamId: otherTeam.id, resourceKey: `profile-${run}`, status: "SUCCEEDED", completedAt: new Date() } }); jobId = job.id
    const asset = await prisma.mediaAsset.create({ data: { jobId, teamId: otherTeam.id, state: "READY", variants: [] } }); assetId = asset.id
    const publication = await prisma.communityPublication.create({ data: { logroId: source.id } }); publicationId = publication.id
    const version = await prisma.communityVersion.create({ data: { publicationId, version: 1, imageAssetId: asset.id, definition, isGeneral: true } }); versionId = version.id
    const copy = await prisma.logro.create({ data: { teamId, nombre: definition.nombre, descripcion: definition.descripcion, puntos: 3, originVersionId: version.id } })
    await prisma.userLogro.create({ data: { userId: player, logroId: copy.id, awardedPoints: 3 } })
    for (const field of ["NOMBRE", "DESCRIPCION"] as const) await prisma.communityContentBlock.create({ data: { versionId, field, actorId: admin, contentHash: communityContentHash(field, definition) } })
    const visibleAward = await prisma.userLogro.findFirstOrThrow({ where: { userId: player, logroId: visible.id } })
    const closedSeason = await prisma.season.create({ data: { teamId, name: "Cerrada", startsAt: new Date("2024-01-01"), endsAt: new Date("2024-06-30"), status: "CLOSED", rankingSnapshot: { players: [{ id: player, displayName: "Alias contextual", role: "PLAYER", joinedAt: new Date().toISOString(), puntos: 10, logrosCount: 1, position: 1, ultimoLogro: { id: visible.id, nombre: "Visible", fecha: new Date().toISOString() } }], totals: { members: 1, catalog: 1, awards: 1, points: 10, uniqueEarned: 1, participants: 1 }, awardIds: [visibleAward.id], awardPoints: {} } } }); closedSeasonId = closedSeason.id
    const historical = await prisma.logro.create({ data: { teamId, nombre: "Recorrido cerrado", puntos: 7, kind: "PROGRESSIVE", targetValue: 10, scope: "SEASONAL" } })
    const historicalRoute = await prisma.achievementRoute.create({ data: { logroId: historical.id, userId: player, seasonId: closedSeason.id, scope: "SEASONAL", generation: 1, currentValue: 4, endedAt: new Date("2024-07-01") } })
    const historicalAward = await prisma.userLogro.create({ data: { userId: player, logroId: historical.id, seasonId: closedSeason.id, routeId: historicalRoute.id, awardedPoints: 7, fecha: new Date("2024-06-01"), retiredAt: new Date("2024-07-01") } })
    const adminAward = await prisma.userLogro.create({ data: { userId: admin, logroId: visible.id, awardedPoints: 20, fecha: new Date("2024-05-01") } })
    // 📚 La revisión cambia la foto publicada sin reescribir el original ni sumar premios posteriores.
    await prisma.seasonRankingRevision.create({ data: { seasonId: closedSeason.id, revision: 1, snapshot: {
      players: [
        { id: admin, displayName: "admin", role: "TEAM_ADMIN", joinedAt: new Date().toISOString(), puntos: 20, logrosCount: 1, position: 1, ultimoLogro: null },
        { id: player, displayName: "Alias contextual", role: "PLAYER", joinedAt: new Date().toISOString(), puntos: 18, logrosCount: 2, position: 2, ultimoLogro: null },
      ],
      totals: { members: 2, catalog: 2, awards: 3, points: 38, uniqueEarned: 2, participants: 2 },
      awardIds: [visibleAward.id, historicalAward.id, adminAward.id],
      awardPoints: { [String(visibleAward.id)]: 11, [String(historicalAward.id)]: 7, [String(adminAward.id)]: 20 },
    } } })
    await prisma.season.create({ data: { teamId, name: "Activa", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31"), status: "ACTIVE" } })
    const base = `/equipos/${team.slug}`
    assert.equal((await call(`${base}/jugadores/${player}`)).status, 401)
    assert.equal((await call(`${base}/jugadores/${player}/actividad`)).status, 401)
    assert.equal((await call(`${base}/jugadores/${player}`, outsider)).status, 403)
    assert.equal((await call(`${base}/jugadores/${player}/actividad`, outsider)).status, 403)
    assert.equal((await call(`${base}/jugadores/${player}`, archived)).status, 403)
    assert.equal((await call(`${base}/jugadores/${player}`, platform)).status, 403)
    assert.equal((await call(`${base}/jugadores/${player}`, age)).status, 403)
    assert.equal((await call(`${base}/jugadores/abc`, admin)).status, 400)
    assert.equal((await call(`${base}/jugadores/${outsider}`, admin)).status, 404)
    assert.equal((await call(`${base}/jugadores/${archived}`, admin)).status, 404)
    const profile = await call(`${base}/jugadores/${player}`, admin)
    const ranking = await call(`${base}/ranking`, admin)
    assert.equal(profile.status, 200); assert.equal(profile.cache, "no-store")
    assert.equal(profile.body.player.displayName, "Alias contextual")
    assert.equal(profile.body.player.puntos, ranking.body.players.find((row: { id: number }) => row.id === player).puntos)
    assert.equal(profile.body.ranking.total, ranking.body.players.length)
    assert.equal(profile.body.summary.earnedAchievementsCount, 5)
    assert.equal(profile.body.achievements.some((row: { id: number }) => row.id === secret.id), false)
    assert.equal(profile.body.achievements.find((row: { id: number }) => row.id === visible.id).earnedByPlayer, true)
    assert.equal(profile.body.achievements.some((row: { id: number }) => row.id === revealed.id), true)
    assert.equal(profile.body.achievements.find((row: { id: number }) => row.id === progressive.id).progress.currentValue, 4)
    assert.equal(profile.body.achievements.find((row: { id: number }) => row.id === levelled.id).progress.level, "BRONZE")
    assert.equal(profile.body.achievements.find((row: { id: number }) => row.id === copy.id).nombre, "Contenido retirado")
    assert.equal(profile.body.recentAwards.some((row: { logro: { id: number } }) => row.logro.id === retired.id), false)
    assert.equal(profile.body.statistics.earnedVisibleAchievements, profile.body.achievements.filter((item: { earnedByPlayer: boolean }) => item.earnedByPlayer).length)
    assert.equal(Object.values(profile.body.statistics.progressCounts).reduce((sum: number, value) => sum + Number(value), 0), profile.body.achievements.length)
    assert.equal("activity" in profile.body, false)
    const tiedIds: number[] = []
    for (let index = 0; index < 23; index++) {
      const item = await prisma.logro.create({ data: { teamId, nombre: `Paginado ${index}`, puntos: 1 } })
      const award = await prisma.userLogro.create({ data: { userId: player, logroId: item.id, awardedPoints: 1, fecha: new Date("2025-04-10T12:00:00Z") } })
      tiedIds.push(award.id)
    }
    const allActivity: Array<{ id: number; fecha: string }> = []
    const firstPage = await call(`${base}/jugadores/${player}/actividad?limit=7`, admin)
    assert.ok(firstPage.body.total > 20)
    for (let offset = 0; offset < firstPage.body.total; offset += 7) {
      const page = await call(`${base}/jugadores/${player}/actividad?offset=${offset}&limit=7`, admin)
      assert.equal(page.status, 200)
      assert.equal(page.cache, "no-store")
      assert.equal(page.body.items.length, Math.min(7, firstPage.body.total - offset))
      allActivity.push(...page.body.items)
    }
    assert.equal(allActivity.length, firstPage.body.total)
    assert.equal(new Set(allActivity.map(item => item.id)).size, allActivity.length)
    assert.deepEqual(allActivity.filter(item => tiedIds.includes(item.id)).map(item => item.id), [...tiedIds].sort((a, b) => b - a))
    const beyond = await call(`${base}/jugadores/${player}/actividad?offset=1000&limit=7`, admin)
    assert.deepEqual(beyond.body.items, [])
    assert.equal(beyond.body.total, firstPage.body.total)
    const activityPage = await call(`${base}/jugadores/${player}/actividad?offset=0&limit=1`, admin)
    assert.equal(activityPage.status, 200)
    assert.equal(activityPage.body.limit, 1)
    assert.equal(activityPage.body.total >= 1, true)
    assert.equal(activityPage.body.items.length, 1)
    assert.equal((await call(`${base}/jugadores/${player}/actividad?offset=0&limit=101`, admin)).status, 400)
    assert.equal((await call(`${base}/jugadores/${player}/actividad?offset=-1`, admin)).status, 400)
    const secondActivityPage = await call(`${base}/jugadores/${player}/actividad?offset=1&limit=1`, admin)
    assert.equal(secondActivityPage.status, 200)
    assert.equal(secondActivityPage.body.items.length, 1)
    assert.notEqual(secondActivityPage.body.items[0].id, activityPage.body.items[0].id)
    for (const query of ["offset=1.5", "offset=1e0", "offset=+1", "offset[bad]=1", "limit=1e1", "limit=1.5"]) {
      assert.equal((await call(`${base}/jugadores/${player}/actividad?${query}`, admin)).status, 400, query)
    }
    // 📚 Este premio permanente posterior demuestra que una ficha cerrada usa la lista congelada,
    // no el catálogo mutado después del cierre.
    const posterior = await prisma.logro.create({ data: { teamId, nombre: "Posterior al cierre", puntos: 99 } })
    await prisma.userLogro.create({ data: { userId: player, logroId: posterior.id, awardedPoints: 99 } })
    const endedRoute = await prisma.achievementRoute.findFirst({ where: { logroId: progressive.id, userId: player, seasonId: null } })
    assert.ok(endedRoute)
    await prisma.achievementRoute.update({ where: { id: endedRoute.id }, data: { endedAt: new Date("2024-06-30T23:59:59.000Z") } })
    assert.equal((await call(`${base}/jugadores/${player}`, admin)).status, 200)
    assert.equal((await call(`${base}/jugadores/${player}?seasonId=${plannedSeasonId}`, admin)).status, 409)
    const closed = await call(`${base}/jugadores/${player}?seasonId=${closedSeasonId}`, admin)
    assert.equal(closed.status, 200)
    assert.equal(closed.body.player.puntos, 18)
    assert.equal(closed.body.player.position, 2)
    assert.equal(closed.body.ranking.total, 2)
    assert.equal(closed.body.summary.earnedAchievementsCount, 2)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === historical.id).earnedByPlayer, true)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === historical.id).progress.currentValue, 4)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === historical.id).progress.effectivePoints, 7)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === historical.id).progress.seasonId, closedSeasonId)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === posterior.id).earnedByPlayer, false)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === posterior.id).earnedAt, null)
    assert.equal(closed.body.achievements.find((row: { id: number }) => row.id === copy.id)?.earnedByPlayer, false)
    assert.equal(closed.body.seasonComparisons.find((row: { seasonId: number }) => row.seasonId === closedSeasonId).available, true)
    assert.equal(closed.body.seasonComparisons.find((row: { seasonId: number }) => row.seasonId === closedSeasonId).puntos, 18)
    assert.equal(closed.body.statistics.catalogBasis, "CURRENT_VISIBLE")
    assert.equal(closed.body.statistics.progressBasis, "REQUESTED_PERIOD_WHERE_AVAILABLE")
    assert.equal(profile.body.statistics.highestLevelCounts.BRONZE, 1)
    assert.equal(profile.body.statistics.highestLevelCounts.SILVER, 0)
    assert.equal(closed.body.statistics.highestLevelCounts.BRONZE, 0)
    assert.equal(closed.body.statistics.progressCounts.unavailable > 0, true)
    await prisma.teamMembership.create({ data: { teamId, userId: outsider, displayName: "Incorporado después" } })
    const newcomer = await call(`${base}/jugadores/${outsider}?seasonId=${closedSeasonId}`, admin)
    assert.equal(newcomer.status, 200)
    assert.equal(newcomer.body.player.participated, false)
    assert.equal(newcomer.body.player.position, null)
    assert.equal(newcomer.body.player.puntos, null)
    const foreignSeason = await prisma.season.create({ data: { teamId: otherTeamId, name: "Ajena", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31") } })
    assert.equal((await call(`${base}/jugadores/${player}?seasonId=${foreignSeason.id}`, admin)).status, 404)
    assert.equal((await call(`${base}/jugadores/${player}/actividad?seasonId=${foreignSeason.id}`, admin)).status, 404)
    assert.equal((await call(`${base}/jugadores/1e0`, admin)).status, 400)
    assert.deepEqual((await prisma.season.findUniqueOrThrow({ where: { id: closedSeason.id } })).rankingSnapshot, closedSeason.rankingSnapshot)
    assert.equal((await call(`${base}/jugadores/${player}?seasonId=${closedSeasonId}&seasonId=1`, admin)).status, 400)
    for (const query of ["seasonId=1e0", "seasonId=1.5", "seasonId=+1", "seasonId[bad]=1"]) {
      assert.equal((await call(`${base}/jugadores/${player}?${query}`, admin)).status, 400, query)
    }
    assert.equal(JSON.stringify(profile.body).includes(definition.nombre), false)
    assert.equal(JSON.stringify(profile.body).includes(definition.descripcion), false)
    assert.equal(JSON.stringify(profile.body).includes("Motivo privado"), false)
    assert.doesNotMatch(JSON.stringify(profile.body), /email|password|globalAlias|reason|operationKey|authorUserId|imageAssetId/)
  } finally {
    if (versionId !== undefined) await prisma.communityContentBlock.deleteMany({ where: { versionId } })
    if (teamId !== undefined) {
      await prisma.achievementEvent.deleteMany({ where: { route: { logro: { teamId } } } })
      await prisma.userLogro.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementRoute.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementProgress.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementLevel.deleteMany({ where: { logro: { teamId } } })
      await prisma.logro.deleteMany({ where: { teamId } })
      await prisma.seasonRankingRevision.deleteMany({ where: { season: { teamId } } })
      await prisma.season.deleteMany({ where: { teamId } })
      await prisma.teamMembership.deleteMany({ where: { teamId } })
      await prisma.team.delete({ where: { id: teamId } })
    }
    if (publicationId !== undefined) await prisma.communityVersion.deleteMany({ where: { publicationId } })
    if (publicationId !== undefined) await prisma.communityPublication.delete({ where: { id: publicationId } })
    if (otherTeamId !== undefined) await prisma.logro.deleteMany({ where: { teamId: otherTeamId } })
    if (assetId) await prisma.mediaAsset.delete({ where: { id: assetId } })
    if (jobId) await prisma.mediaJob.delete({ where: { id: jobId } })
    if (otherTeamId !== undefined) { await prisma.teamMembership.deleteMany({ where: { teamId: otherTeamId } }); await prisma.team.delete({ where: { id: otherTeamId } }) }
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
