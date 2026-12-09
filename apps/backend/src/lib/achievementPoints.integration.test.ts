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
import { mediaAllowedOriginsFromProcess } from "../config/mediaEnv"

// 📚 Conceder por HTTP y cambiar después el catálogo comprueba el valor observado, no un mock del cálculo.
test("puntos concedidos sobreviven a editar el valor del catálogo", { skip: process.env.ACHIEVEMENT_POINTS_TEST !== "1", timeout: 90000 }, async () => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/communityqa_[a-z0-9_]+$/, "base aislada obligatoria")
  const run = randomUUID(), users: number[] = []
  const app = express(); app.use(express.json(), cookieParser()); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const call = async (path: string, actor: number, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { "Content-Type": "application/json", Origin: mediaAllowedOriginsFromProcess()[0], Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json() as any }
  }
  let teamId: number | undefined
  try {
    for (const name of ["admin", "one", "two", "admin2", "three", "platform"]) {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "test", firstName: "Prueba", firstSurname: "Prueba", globalAlias: name, isSuperAdmin: name === "platform", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } }); users.push(user.id)
    }
    const [admin, one, two, admin2, three, platform] = users
    const team = await prisma.team.create({ data: { slug: `points-${run}`, nombre: "Puntos", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: admin2, role: "TEAM_ADMIN" }, { userId: one, role: "PLAYER" }, { userId: two, role: "PLAYER" }, { userId: three, role: "PLAYER" }] } } }); teamId = team.id
    const logro = await prisma.logro.create({ data: { teamId, nombre: "Concesión", puntos: 100 } })
    const base = `/equipos/${team.slug}`
    const denied = { userId: two, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "GRANT", reason: "Sin permiso" }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, one, "POST", denied)).status, 403)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, platform, "POST", denied)).status, 403)
    await prisma.user.update({ where: { id: admin2 }, data: { ageDeclaredAt: null } })
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin2, "POST", denied)).status, 403)
    await prisma.user.update({ where: { id: admin2 }, data: { ageDeclaredAt: new Date() } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: one, logroId: logro.id })).status, 201)
    await prisma.logro.update({ where: { id: logro.id }, data: { puntos: 150 } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: two, logroId: logro.id })).status, 201)
    const ranking = await call(base + "/ranking", admin)
    assert.equal(ranking.status, 200)
    assert.equal(ranking.body.players.find((player: { id: number }) => player.id === one).puntos, 100)
    assert.equal(ranking.body.players.find((player: { id: number }) => player.id === two).puntos, 150)
    const definition = await call(`${base}/logros/${logro.id}`, admin)
    const concurrentEdit = { expectedScope: "PERMANENT", expectedDefinitionHash: definition.body.definitionHash, definition: { nombre: "Concesión", puntos: 175, criterios: [], scope: "PERMANENT", kind: "STANDARD", targetValue: null, levels: null, isSecret: false } }
    const [edited, granted] = await Promise.all([
      call(`${base}/logros/${logro.id}/definicion`, admin, "PATCH", concurrentEdit),
      call(`${base}/admin/asignaciones`, admin2, "POST", { userId: three, logroId: logro.id }),
    ])
    assert.equal(edited.status, 200); assert.equal(granted.status, 201)
    assert.equal((await call(`${base}/logros/${logro.id}/definicion`, admin2, "PATCH", concurrentEdit)).status, 409)
    assert.ok([150, 175].includes(granted.body.awardedPoints))
    assert.equal((await prisma.userLogro.findUniqueOrThrow({ where: { id: granted.body.id } })).awardedPoints, granted.body.awardedPoints)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: two, seasonId: null, expectedVersion: 1, operationKey: randomUUID(), action: "REVOKE", reason: "Rectificación" })).status, 200)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: two, seasonId: null, expectedVersion: 2, operationKey: randomUUID(), action: "GRANT", reason: "Nueva concesión" })).status, 200)
    assert.equal((await call(base + "/ranking", admin)).body.players.find((player: { id: number }) => player.id === two).puntos, 175)
    await prisma.logro.update({ where: { id: logro.id }, data: { puntos: 150, kind: "LEVELLED", levels: { create: [
      { level: "BRONZE", targetValue: 1, totalPoints: 50 }, { level: "SILVER", targetValue: 2, totalPoints: 100 },
      { level: "GOLD", targetValue: 3, totalPoints: 200 }, { level: "PLATINUM", targetValue: 4, totalPoints: 300 },
    ] } } })
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: 1, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 3, reason: "Avance real" })).status, 200)
    const operationKey = randomUUID()
    const control = { userId: one, seasonId: null, expectedVersion: 2, operationKey, action: "GRANT", level: "GOLD", reason: "Confirmación" }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", control)).status, 200)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", control)).body.replayed, true)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { ...control, userId: two })).status, 409)
    const afterLevel = await call(base + "/ranking", admin)
    assert.equal(afterLevel.body.players.find((player: { id: number }) => player.id === one).puntos, 200)
    const events = await prisma.achievementEvent.findMany({ where: { route: { logroId: logro.id, userId: one } }, orderBy: { id: "asc" } })
    assert.deepEqual(events.map(event => [event.level, event.pointsDelta]), [[null, 0], [null, 0], ["GOLD", 100]])
    const revokeLevel = { userId: one, seasonId: null, expectedVersion: 3, operationKey: randomUUID(), action: "REVOKE", level: "GOLD", reason: "Corrección" }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", revokeLevel)).status, 200)
    assert.equal((await call(`${base}/ranking`, admin)).body.players.find((player: { id: number }) => player.id === one).puntos, 100)
    assert.equal((await call(`${base}/logros/${logro.id}/progreso?userId=${one}`, admin)).body.level, null)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { ...control, expectedVersion: 4, operationKey: randomUUID() })).status, 200)
    for (const [version, level] of ["BRONZE", "SILVER", "GOLD"].entries()) {
      assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: admin2, seasonId: null, expectedVersion: version, operationKey: randomUUID(), action: "GRANT", level, reason: "Excepción", exception: true })).status, 200)
    }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: admin2, seasonId: null, expectedVersion: 3, operationKey: randomUUID(), action: "REVOKE", level: "GOLD", reason: "Rectificación" })).status, 200)
    const lower = await call(`${base}/logros/${logro.id}/progreso?userId=${admin2}`, admin)
    assert.equal(lower.body.level, "SILVER"); assert.equal(lower.body.effectivePoints, 100)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: admin, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Excepción", exception: true })).status, 200)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: admin, seasonId: null, expectedVersion: 1, operationKey: randomUUID(), action: "REVOKE", level: "GOLD", reason: "Rectificación" })).status, 200)
    assert.equal(await prisma.userLogro.count({ where: { logroId: logro.id, userId: admin, retiredAt: null } }), 0)
    const snapshotAchievement = await prisma.logro.create({ data: { teamId, nombre: "Contribución histórica", puntos: 100 } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: three, logroId: snapshotAchievement.id })).status, 201)
    const season = await prisma.season.create({ data: { teamId, name: "Temporada", status: "ACTIVE", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31") } })
    const seasonal = await prisma.logro.create({ data: { teamId, nombre: "Estacional", puntos: 40, scope: "SEASONAL" } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: two, logroId: seasonal.id })).status, 201)
    const removedHistorical = await prisma.logro.create({ data: { teamId, nombre: "Histórico retirado", puntos: 9, scope: "SEASONAL" } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: three, logroId: removedHistorical.id })).status, 201)
    assert.equal((await call(`${base}/admin/temporadas/${season.id}/cerrar`, admin, "POST")).status, 200)
    const beforeClosed = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    const correct = { userId: two, seasonId: season.id, expectedVersion: 1, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 20, reason: "Rectificación" }
    assert.equal((await call(`${base}/logros/${seasonal.id}/control`, admin, "POST", correct)).status, 200)
    const persisted = await prisma.season.findUniqueOrThrow({ where: { id: season.id } })
    assert.deepEqual((persisted.rankingSnapshot as any).players, beforeClosed.body.players)
    const revised = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    assert.equal(revised.body.players.find((player: { id: number }) => player.id === two).puntos, beforeClosed.body.players.find((player: { id: number }) => player.id === two).puntos - 20)
    const correction = await prisma.achievementEvent.findFirstOrThrow({ where: { operationKey: correct.operationKey } })
    assert.equal(correction.actorId, admin); assert.equal(correction.reason, "Rectificación")
    assert.equal(await prisma.seasonRankingRevision.count({ where: { seasonId: season.id } }), 1)
    const beforePermanent = revised.body.players.find((player: { id: number }) => player.id === one).puntos
    const permanentCorrection = { userId: one, seasonId: null, expectedVersion: 5, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 180, reason: "Rectificar permanente" }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", permanentCorrection)).status, 200)
    const revisedPermanent = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    assert.equal(revisedPermanent.body.players.find((player: { id: number }) => player.id === one).puntos, beforePermanent - 20)
    assert.deepEqual((await prisma.season.findUniqueOrThrow({ where: { id: season.id } })).rankingSnapshot, persisted.rankingSnapshot)
    assert.equal(await prisma.seasonRankingRevision.count({ where: { seasonId: season.id } }), 2)
    await prisma.logro.update({ where: { id: snapshotAchievement.id }, data: { kind: "LEVELLED", levels: { create: [
      { level: "BRONZE", targetValue: 1, totalPoints: 50 }, { level: "SILVER", targetValue: 2, totalPoints: 100 },
      { level: "GOLD", targetValue: 3, totalPoints: 200 }, { level: "PLATINUM", targetValue: 4, totalPoints: 300 },
    ] } } })
    assert.equal((await call(`${base}/logros/${snapshotAchievement.id}/control`, admin, "POST", { userId: three, seasonId: null, expectedVersion: 1, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 3, reason: "Avance real" })).status, 200)
    assert.equal((await call(`${base}/logros/${snapshotAchievement.id}/control`, admin, "POST", { userId: three, seasonId: null, expectedVersion: 2, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Concesión posterior" })).status, 200)
    const beforeHistoricalCorrection = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    assert.equal((await call(`${base}/logros/${snapshotAchievement.id}/control`, admin, "POST", { userId: three, seasonId: null, expectedVersion: 3, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 50, reason: "Rectificación" })).status, 200)
    const afterHistoricalCorrection = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    assert.equal(afterHistoricalCorrection.body.players.find((player: { id: number }) => player.id === three).puntos, beforeHistoricalCorrection.body.players.find((player: { id: number }) => player.id === three).puntos - 50)
    const late = await prisma.user.create({ data: { email: `${run}-late@example.invalid`, password: "test", firstName: "Posterior", firstSurname: "Prueba", globalAlias: "Posterior", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } }); users.push(late.id)
    await prisma.teamMembership.create({ data: { userId: late.id, teamId, role: "PLAYER" } })
    assert.equal((await call(`${base}/logros/${seasonal.id}/control`, admin, "POST", { userId: late.id, seasonId: season.id, expectedVersion: 0, operationKey: randomUUID(), action: "GRANT", reason: "Concesión histórica" })).status, 200)
    const lateRanking = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    const latePlayer = lateRanking.body.players.find((player: { id: number }) => player.id === late.id)
    assert.equal(latePlayer.puntos, 40); assert.equal(latePlayer.historical, true)
    assert.ok(!(persisted.rankingSnapshot as any).players.some((player: { id: number }) => player.id === late.id))
    for (const legacy of [true, false]) {
      const zero: { id: number } = await prisma.logro.create({ data: { teamId, nombre: legacy ? "Legado cero" : "Estándar cero", puntos: 0 } })
      if (legacy) await prisma.userLogro.create({ data: { userId: one, logroId: zero.id, awardedPoints: 0 } })
      else assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: one, logroId: zero.id })).status, 201)
      await prisma.logro.update({ where: { id: zero.id }, data: { kind: "LEVELLED", levels: { create: [
        { level: "BRONZE", targetValue: 1, totalPoints: 0 }, { level: "SILVER", targetValue: 2, totalPoints: 0 },
        { level: "GOLD", targetValue: 3, totalPoints: 0 }, { level: "PLATINUM", targetValue: 4, totalPoints: 0 },
      ] } } })
      const initialVersion = legacy ? 0 : 1
      assert.equal((await call(`${base}/logros/${zero.id}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: initialVersion, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Excepción", exception: true })).status, 200)
      assert.equal((await call(`${base}/logros/${zero.id}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: initialVersion + 1, operationKey: randomUUID(), action: "REVOKE", level: "GOLD", reason: "Rectificación" })).status, 200)
      const preserved = await prisma.userLogro.findFirstOrThrow({ where: { logroId: zero.id, userId: one, retiredAt: null } })
      assert.equal(preserved.isLevelMarker, false); assert.equal(preserved.awardedPoints, 0)
    }
    const next = await prisma.season.create({ data: { teamId, name: "Siguiente", status: "ACTIVE", startsAt: new Date("2026-01-01"), endsAt: new Date("2026-12-31") } })
    const preview = await call(`${base}/logros/${logro.id}/alcance/preview`, admin, "POST", { scope: "SEASONAL", sourceSeasonId: null })
    assert.equal(preview.status, 200); assert.equal(preview.body.affected, 5); assert.equal(preview.body.conflicts, 0)
    const levels = [
      { level: "BRONZE", targetValue: 1, totalPoints: 50 }, { level: "SILVER", targetValue: 2, totalPoints: 100 },
      { level: "GOLD", targetValue: 3, totalPoints: 200 }, { level: "PLATINUM", targetValue: 4, totalPoints: 300 },
    ]
    const edit = { expectedScope: "PERMANENT", expectedDefinitionHash: preview.body.definitionHash, scopeChange: { mode: "TRANSFER", sourceSeasonId: null }, definition: { nombre: "Concesión", puntos: 150, criterios: [], scope: "SEASONAL", kind: "LEVELLED", targetValue: null, levels, isSecret: false } }
    assert.equal((await call(`${base}/logros/${logro.id}/definicion`, admin, "PATCH", edit)).status, 200)
    const moved = await prisma.achievementRoute.findFirstOrThrow({ where: { logroId: logro.id, userId: one, seasonId: next.id, endedAt: null } })
    assert.equal(moved.currentValue, 3); assert.ok(moved.sourceRouteId)
    assert.equal(await prisma.userLogro.count({ where: { routeId: moved.id } }), 0)
    const currentBeforeHistory = await call(base + "/ranking", admin)
    const historyCorrection = { userId: one, seasonId: null, routeId: moved.sourceRouteId, expectedVersion: 6, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 170, reason: "Rectificar recorrido anterior" }
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", historyCorrection)).status, 200)
    assert.deepEqual((await call(base + "/ranking", admin)).body.players, currentBeforeHistory.body.players)
    assert.equal((await prisma.achievementRoute.findUniqueOrThrow({ where: { id: moved.id } })).currentValue, 3)
    const reversePreview = await call(`${base}/logros/${logro.id}/alcance/preview`, admin, "POST", { scope: "PERMANENT", sourceSeasonId: next.id })
    assert.equal(reversePreview.body.conflicts, 0)
    assert.equal((await call(`${base}/logros/${logro.id}/definicion`, admin, "PATCH", { ...edit, expectedScope: "SEASONAL", expectedDefinitionHash: reversePreview.body.definitionHash, scopeChange: { mode: "NEW", sourceSeasonId: next.id }, definition: { ...edit.definition, scope: "PERMANENT" } })).status, 200)
    const returned = await prisma.achievementRoute.findFirstOrThrow({ where: { logroId: logro.id, userId: one, seasonId: null, endedAt: null } })
    assert.equal(returned.currentValue, 0); assert.equal(returned.sourceRouteId, null)
    assert.equal(await prisma.userLogro.count({ where: { routeId: returned.id } }), 0)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 3, reason: "Nuevo avance" })).status, 200)
    assert.equal((await call(`${base}/logros/${logro.id}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: 1, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Nueva concesión" })).status, 200)
    assert.equal((await call(`${base}/logros/${logro.id}/progreso?userId=${one}`, admin)).body.effectivePoints, 200)
    assert.equal((await call(base + "/ranking", admin)).body.players.find((player: { id: number }) => player.id === one).puntos, 200)
    const newRouteLogro = await prisma.logro.create({ data: { teamId, nombre: "Nuevo recorrido", puntos: 20, kind: "PROGRESSIVE", targetValue: 10 } })
    await prisma.achievementProgress.create({ data: { logroId: newRouteLogro.id, userId: one, currentValue: 6 } })
    assert.equal((await call(`${base}/logros/${newRouteLogro.id}/progreso`, admin, "PATCH", { userId: one, delta: 1 })).status, 400)
    assert.equal(await prisma.achievementEvent.count({ where: { route: { logroId: newRouteLogro.id } } }), 0)
    const newPreview = await call(`${base}/logros/${newRouteLogro.id}/alcance/preview`, admin, "POST", { scope: "SEASONAL", sourceSeasonId: null })
    const newEdit = { expectedScope: "PERMANENT", expectedDefinitionHash: newPreview.body.definitionHash, scopeChange: { mode: "NEW", sourceSeasonId: null }, definition: { nombre: "Nuevo recorrido", puntos: 20, criterios: [], scope: "SEASONAL", kind: "PROGRESSIVE", targetValue: 10, levels: null, isSecret: false } }
    assert.equal((await call(`${base}/logros/${newRouteLogro.id}/definicion`, admin, "PATCH", newEdit)).status, 200)
    const fresh = await prisma.achievementRoute.findFirstOrThrow({ where: { logroId: newRouteLogro.id, userId: one, seasonId: next.id, endedAt: null } })
    assert.equal(fresh.currentValue, 0); assert.equal(fresh.sourceRouteId, null)
    const concurrentScope = await prisma.logro.create({ data: { teamId, nombre: "Cambio concurrente", puntos: 25 } })
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: one, logroId: concurrentScope.id })).status, 201)
    const scopePreview = await call(`${base}/logros/${concurrentScope.id}/alcance/preview`, admin, "POST", { scope: "SEASONAL", sourceSeasonId: null })
    const scopeEdit = { expectedScope: "PERMANENT", expectedDefinitionHash: scopePreview.body.definitionHash, scopeChange: { mode: "TRANSFER", sourceSeasonId: null }, definition: { nombre: "Cambio concurrente", puntos: 25, criterios: [], scope: "SEASONAL", kind: "STANDARD", targetValue: null, levels: null, isSecret: false } }
    const [scopeChanged, concurrentGrant] = await Promise.all([
      call(`${base}/logros/${concurrentScope.id}/definicion`, admin, "PATCH", scopeEdit),
      call(base + "/admin/asignaciones", admin2, "POST", { userId: three, logroId: concurrentScope.id }),
    ])
    assert.equal(scopeChanged.status, 200); assert.equal(concurrentGrant.status, 201)
    assert.equal(await prisma.userLogro.count({ where: { logroId: concurrentScope.id, userId: three } }), 1)
    const removalRace = await prisma.logro.create({ data: { teamId, nombre: "Cambio y baja", puntos: 7, kind: "PROGRESSIVE", targetValue: 10 } })
    await prisma.achievementProgress.create({ data: { logroId: removalRace.id, userId: three, currentValue: 4 } })
    const removalPreview = await call(`${base}/logros/${removalRace.id}/alcance/preview`, admin, "POST", { scope: "SEASONAL", sourceSeasonId: null })
    const member = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: three, teamId } } })
    const removalEdit = { expectedScope: "PERMANENT", expectedDefinitionHash: removalPreview.body.definitionHash, scopeChange: { mode: "TRANSFER", sourceSeasonId: null }, definition: { nombre: "Cambio y baja", puntos: 7, criterios: [], scope: "SEASONAL", kind: "PROGRESSIVE", targetValue: 10, levels: null, isSecret: false } }
    const [changedDuringRemoval, removed] = await Promise.all([
      call(`${base}/logros/${removalRace.id}/definicion`, admin, "PATCH", removalEdit),
      call(`${base}/admin/jugadores/${three}/eliminar`, admin2, "POST", { confirm: true, expectedMembershipId: member.id }),
    ])
    assert.equal(changedDuringRemoval.status, 200); assert.equal(removed.status, 200)
    assert.equal(await prisma.achievementRoute.count({ where: { logroId: removalRace.id, userId: three, endedAt: null } }), 0)
    await prisma.teamMembership.update({ where: { userId_teamId: { userId: two, teamId } }, data: { archivedAt: new Date() } })
    const selector = await call(`${base}/logros/${concurrentScope.id}/control-jugadores`, admin)
    assert.equal(selector.status, 200)
    assert.equal(selector.body.find((player: { id: number }) => player.id === two).archived, true)
    const removedPlayer = selector.body.find((player: { id: number }) => player.id === three)
    assert.equal(removedPlayer.historical, true); assert.equal("fullName" in removedPlayer, false)
    assert.equal((await call(`${base}/logros/${concurrentScope.id}/control-jugadores`, one)).status, 403)
    assert.equal((await call(`${base}/logros/${concurrentScope.id}/control-jugadores`, platform)).status, 403)
    const archivedRoutes = await call(`${base}/logros/${seasonal.id}/recorridos?userId=${two}`, admin)
    assert.equal(archivedRoutes.status, 200)
    const archivedRoute = archivedRoutes.body.find((route: { season: { id: number } | null }) => route.season?.id === season.id)
    assert.ok(archivedRoute)
    const beforeArchived = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    assert.equal((await call(`${base}/logros/${seasonal.id}/control`, admin, "POST", { userId: two, seasonId: season.id, routeId: archivedRoute.id, expectedVersion: archivedRoute.version, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 10, reason: "Rectificación de miembro archivado" })).status, 200)
    assert.equal((await call(`${base}/temporadas/${season.id}/ranking`, admin)).body.players.find((player: { id: number }) => player.id === two).puntos, beforeArchived.body.players.find((player: { id: number }) => player.id === two).puntos - 10)
    assert.ok((await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: two, teamId } } })).archivedAt)
    const historyRoutes = await call(`${base}/logros/${removedHistorical.id}/recorridos?userId=${three}`, admin)
    assert.equal(historyRoutes.status, 200)
    const historicalRoute = historyRoutes.body.find((route: { season: { id: number } | null }) => route.season?.id === season.id)
    assert.ok(historicalRoute && historicalRoute.endedAt)
    const currentBefore = await call(base + "/ranking", admin)
    const historicalBefore = await call(`${base}/temporadas/${season.id}/ranking`, admin)
    const historicalCorrection = { userId: three, seasonId: season.id, routeId: historicalRoute.id, expectedVersion: historicalRoute.version, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 5, reason: "Rectificación histórica" }
    assert.equal((await call(`${base}/logros/${removedHistorical.id}/control`, admin, "POST", historicalCorrection)).status, 200)
    assert.deepEqual((await call(base + "/ranking", admin)).body.players, currentBefore.body.players)
    assert.equal((await call(`${base}/temporadas/${season.id}/ranking`, admin)).body.players.find((player: { id: number }) => player.id === three).puntos, historicalBefore.body.players.find((player: { id: number }) => player.id === three).puntos - 4)
    assert.equal(await prisma.teamMembership.count({ where: { teamId, userId: three } }), 0)

    // 📚 Todas las conversiones pasan por la API: guardar una definición no concede ni recorta el avance.
    const conversion = await prisma.logro.create({ data: { teamId, nombre: "Conversión API", puntos: 100 } })
    const conversionBase = `${base}/logros/${conversion.id}`
    assert.equal((await call(base + "/admin/asignaciones", admin, "POST", { userId: one, logroId: conversion.id })).status, 201)
    const readConversion = () => call(`${conversionBase}/progreso?userId=${one}`, admin)
    const editConversion = async (kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED", targetValue: number | null, levels: unknown = null) => {
      const current = await call(conversionBase, admin)
      assert.equal(current.status, 200)
      return call(`${conversionBase}/definicion`, admin, "PATCH", {
        expectedScope: "PERMANENT", expectedDefinitionHash: current.body.definitionHash,
        definition: { nombre: "Conversión API", puntos: 100, criterios: [], scope: "PERMANENT", kind, targetValue, levels, isSecret: false },
      })
    }
    const awardsBefore = await prisma.userLogro.findMany({ where: { logroId: conversion.id, userId: one } })
    assert.equal(awardsBefore.length, 1); assert.equal(awardsBefore[0].awardedPoints, 100)
    assert.equal((await editConversion("PROGRESSIVE", 10)).status, 200)
    let converted = await readConversion()
    assert.equal(converted.body.currentValue, 0); assert.equal(converted.body.targetValue, 10); assert.equal(converted.body.effectivePoints, 100)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 6, reason: "Avance real" })).status, 200)
    assert.equal((await editConversion("PROGRESSIVE", 20)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.targetValue, 20); assert.equal(converted.body.effectivePoints, 100)
    assert.equal((await editConversion("PROGRESSIVE", 5)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.targetValue, 5)
    assert.equal((await editConversion("STANDARD", null)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.targetValue, null); assert.equal(converted.body.effectivePoints, 100)
    assert.equal((await editConversion("PROGRESSIVE", 10)).status, 200)
    assert.equal((await readConversion()).body.currentValue, 6)
    const conversionLevels: { level: "BRONZE" | "SILVER" | "GOLD" | "PLATINUM", targetValue: number, totalPoints: number }[] = [
      { level: "BRONZE", targetValue: 2, totalPoints: 50 }, { level: "SILVER", targetValue: 4, totalPoints: 100 },
      { level: "GOLD", targetValue: 6, totalPoints: 200 }, { level: "PLATINUM", targetValue: 8, totalPoints: 300 },
    ]
    const eventsBeforeLevels = await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } })
    assert.equal((await editConversion("LEVELLED", null, conversionLevels)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.level, null); assert.equal(converted.body.effectivePoints, 100)
    assert.equal(await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } }), eventsBeforeLevels)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Confirmación" })).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.level, "GOLD"); assert.equal(converted.body.effectivePoints, 200)
    const gold = await prisma.achievementEvent.findFirstOrThrow({ where: { route: { logroId: conversion.id, userId: one }, action: "GRANT", level: "GOLD" } })
    assert.equal(gold.pointsDelta, 100)
    const eventsAfterGold = await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } })
    assert.equal((await editConversion("STANDARD", null)).status, 200)
    assert.equal((await editConversion("PROGRESSIVE", 10)).status, 200)
    assert.equal((await editConversion("LEVELLED", null, conversionLevels)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.level, "GOLD"); assert.equal(converted.body.effectivePoints, 200)
    assert.equal(await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } }), eventsAfterGold)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "GRANT", level: "GOLD", reason: "Duplicado" })).status, 409)
    assert.equal(await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } }), eventsAfterGold)
    const awardsAfter = await prisma.userLogro.findMany({ where: { logroId: conversion.id, userId: one } })
    assert.equal(awardsAfter.length, 1); assert.equal(awardsAfter[0].id, awardsBefore[0].id); assert.equal(awardsAfter[0].awardedPoints, 100)

    // 📚 Reducir metas o puntos nominales no reescribe el crédito ya concedido.
    const lowerLevels = [
      { level: "BRONZE", targetValue: 1, totalPoints: 10 }, { level: "SILVER", targetValue: 2, totalPoints: 20 },
      { level: "GOLD", targetValue: 3, totalPoints: 50 }, { level: "PLATINUM", targetValue: 4, totalPoints: 150 },
    ]
    assert.equal((await editConversion("LEVELLED", null, lowerLevels)).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 6); assert.equal(converted.body.level, "GOLD"); assert.equal(converted.body.effectivePoints, 200)
    assert.equal(await prisma.achievementEvent.count({ where: { route: { logroId: conversion.id, userId: one } } }), eventsAfterGold)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "GRANT", level: "PLATINUM", reason: "Platino confirmado" })).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.level, "PLATINUM"); assert.equal(converted.body.effectivePoints, 200)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 9, reason: "Rectificar avance" })).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.currentValue, 9); assert.equal(converted.body.level, "PLATINUM"); assert.equal(converted.body.effectivePoints, 200)
    assert.equal((await call(`${conversionBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: converted.body.version, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 180, reason: "Rectificar puntos" })).status, 200)
    converted = await readConversion()
    assert.equal(converted.body.level, "PLATINUM"); assert.equal(converted.body.effectivePoints, 180)
    assert.equal(await prisma.userLogro.count({ where: { logroId: conversion.id, userId: one } }), 1)

    // 📚 Un destino activo es un conflicto: transferir nunca debe sobrescribir su recorrido.
    const conflict = await prisma.logro.create({ data: { teamId, nombre: "Destino ocupado", puntos: 20, kind: "PROGRESSIVE", targetValue: 10 } })
    const conflictBase = `${base}/logros/${conflict.id}`
    assert.equal((await call(`${conflictBase}/control`, admin, "POST", { userId: one, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 6, reason: "Avance origen" })).status, 200)
    const occupied = await prisma.achievementRoute.create({ data: { logroId: conflict.id, userId: one, seasonId: next.id, scope: "SEASONAL", generation: 2, currentValue: 7 } })
    const occupiedPreview = await call(`${conflictBase}/alcance/preview`, admin, "POST", { scope: "SEASONAL", sourceSeasonId: null })
    assert.equal(occupiedPreview.status, 200); assert.equal(occupiedPreview.body.conflicts, 1)
    assert.equal((await call(`${conflictBase}/definicion`, admin, "PATCH", { expectedScope: "PERMANENT", expectedDefinitionHash: occupiedPreview.body.definitionHash, scopeChange: { mode: "TRANSFER", sourceSeasonId: null }, definition: { nombre: "Destino ocupado", puntos: 20, criterios: [], scope: "SEASONAL", kind: "PROGRESSIVE", targetValue: 10, levels: null, isSecret: false } })).status, 409)
    const occupiedAfter = await prisma.achievementRoute.findUniqueOrThrow({ where: { id: occupied.id } })
    assert.equal(occupiedAfter.currentValue, 7); assert.equal(occupiedAfter.version, occupied.version)
    assert.equal((await prisma.logro.findUniqueOrThrow({ where: { id: conflict.id } })).scope, "PERMANENT")
    assert.equal((await call(`${conflictBase}/progreso?userId=${one}`, admin)).body.currentValue, 6)

    // 📚 Cada temporada tiene crédito propio; ganar otra vez no resta el premio anterior.
    const seasonalLevels = await prisma.logro.create({ data: { teamId, nombre: "Niveles por temporada", puntos: 0, scope: "SEASONAL", kind: "LEVELLED", levels: { create: conversionLevels } } })
    const seasonalBase = `${base}/logros/${seasonalLevels.id}`
    let seasonalProgress = await call(`${seasonalBase}/progreso?userId=${one}`, admin)
    assert.equal(seasonalProgress.body.seasonId, next.id); assert.equal(seasonalProgress.body.currentValue, 0); assert.equal(seasonalProgress.body.effectivePoints, 0); assert.equal(seasonalProgress.body.level, null)
    assert.equal((await call(`${seasonalBase}/control`, admin, "POST", { userId: one, seasonId: next.id, expectedVersion: seasonalProgress.body.version, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 8, reason: "Avance primera edición" })).status, 200)
    seasonalProgress = await call(`${seasonalBase}/progreso?userId=${one}`, admin)
    assert.equal((await call(`${seasonalBase}/control`, admin, "POST", { userId: one, seasonId: next.id, expectedVersion: seasonalProgress.body.version, operationKey: randomUUID(), action: "GRANT", level: "PLATINUM", reason: "Primera edición" })).status, 200)
    seasonalProgress = await call(`${seasonalBase}/progreso?userId=${one}`, admin)
    assert.equal(seasonalProgress.body.effectivePoints, 300)
    assert.equal((await call(`${base}/admin/temporadas/${next.id}/cerrar`, admin, "POST")).status, 200)
    const following = await prisma.season.create({ data: { teamId, name: "Otra edición", status: "ACTIVE", startsAt: new Date("2027-01-01"), endsAt: new Date("2027-12-31") } })
    seasonalProgress = await call(`${seasonalBase}/progreso?userId=${one}`, admin)
    assert.equal(seasonalProgress.body.seasonId, following.id); assert.equal(seasonalProgress.body.currentValue, 0); assert.equal(seasonalProgress.body.effectivePoints, 0); assert.equal(seasonalProgress.body.level, null)
    assert.equal((await call(`${seasonalBase}/control`, admin, "POST", { userId: one, seasonId: following.id, expectedVersion: seasonalProgress.body.version, operationKey: randomUUID(), action: "CORRECT_PROGRESS", value: 8, reason: "Avance segunda edición" })).status, 200)
    seasonalProgress = await call(`${seasonalBase}/progreso?userId=${one}`, admin)
    assert.equal((await call(`${seasonalBase}/control`, admin, "POST", { userId: one, seasonId: following.id, expectedVersion: seasonalProgress.body.version, operationKey: randomUUID(), action: "GRANT", level: "PLATINUM", reason: "Segunda edición" })).status, 200)
    assert.equal((await call(`${seasonalBase}/progreso?userId=${one}`, admin)).body.effectivePoints, 300)
    assert.equal((await call(`${seasonalBase}/progreso?userId=${one}&seasonId=${next.id}`, admin)).body.effectivePoints, 300)
  } finally {
    if (teamId !== undefined) {
      await prisma.seasonRankingRevision.deleteMany({ where: { season: { teamId } } })
      await prisma.achievementEvent.deleteMany({ where: { route: { logro: { teamId } } } })
      await prisma.userLogro.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementRoute.updateMany({ where: { logro: { teamId } }, data: { sourceRouteId: null } })
      await prisma.achievementRoute.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementProgress.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementLevel.deleteMany({ where: { logro: { teamId } } })
      await prisma.logro.deleteMany({ where: { teamId } })
      await prisma.teamMembership.deleteMany({ where: { teamId } })
      await prisma.season.deleteMany({ where: { teamId } })
      await prisma.team.delete({ where: { id: teamId } })
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
