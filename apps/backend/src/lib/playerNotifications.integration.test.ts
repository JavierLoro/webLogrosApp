import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import { resolveTeam } from "../middleware/resolveTeam"
import equiposRouter from "../routes/equipos"
import { createPropuestasRouter } from "../routes/propuestas"
import notificationsRouter from "../routes/notifications"
import prisma from "./prisma"
import { controlAchievement } from "./achievementControl"
import { createNotifiedAchievementEvent, recordPlayerNotification } from "./playerNotificationEvents"
import { createCommunityProposal, reviewCommunityProposal } from "./communityProposals"
import { communityContentHash } from "./communityContent"
import { reconcileStatisticAchievements } from "./statisticsAutomation"
import type { getMediaRuntime } from "./mediaRuntime"

// 📚 El guard obliga a una BD efímera: concesiones, borrados y rollback nunca se ejecutan sobre CT112.
test("bandeja personal: transacciones, permisos, resoluciones y ciclo de vida", { skip: process.env.PLAYER_NOTIFICATIONS_TEST !== "1", timeout: 120000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1"); assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/)
  process.env.MEDIA_ALLOWED_ORIGINS = "http://localhost:3000"
  const store = { put: async () => {}, head: async () => ({ contentType: "image/png", contentLength: 1 }), get: async () => null, delete: async () => {} }
  const app = express(); app.use(express.json(), cookieParser())
  app.use("/notificaciones", notificationsRouter)
  app.use("/equipos/:slug", resolveTeam, createPropuestasRouter({ getRuntime: (() => ({ store, wake: () => {} })) as unknown as typeof getMediaRuntime }))
  app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  try {
    const run = randomUUID(), now = new Date()
    const users = await Promise.all(["admin", "player", "rival", "pending"].map(name => prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", globalAlias: name, ...(name === "pending" ? {} : { ageDeclaredAt: now, agePolicyVersion: "16-v1" }) } })))
    const [admin, player, rival, pendingAge] = users.map(user => user.id)
    const team = await prisma.team.create({ data: { nombre: "Uno", slug: `notifications-${run}`, miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player }, { userId: rival }] } } })
    const other = await prisma.team.create({ data: { nombre: "Otro", slug: `notifications-other-${run}`, miembros: { create: [{ userId: player }, { userId: admin, role: "TEAM_ADMIN" }] } } })
    const base = `/equipos/${team.slug}`
    const call = async (path: string, actor: number | null = player, method = "GET", body?: unknown, origin = "http://localhost:3000") => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { Origin: origin, ...(actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: response.status, cache: response.headers.get("cache-control"), body: response.status === 204 ? null : await response.json() as any }
    }
    const inbox = async () => (await call("/notificaciones")).body
    const size = async () => (await inbox()).unread as number
    assert.equal((await call("/notificaciones", null)).status, 401)
    assert.equal((await call("/notificaciones", pendingAge)).status, 403)
    assert.deepEqual((await call("/notificaciones/resumen")).body, { unread: 0, latestId: null, canManage: false, unreadByScope: { PERSONAL: 0, MANAGEMENT: 0 } })
    assert.equal((await call("/notificaciones")).cache, "no-store")
    for (const query of ["limit=0", "limit=51", "limit=1e1", "limit=2&limit=3", "before=-1", "before=2147483648", `userId=${admin}`]) assert.equal((await call(`/notificaciones?${query}`)).status, 400)

    const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Premio uno", puntos: 10 } })
    assert.equal((await call(`${base}/admin/asignaciones`, admin, "POST", { userId: player, logroId: logro.id })).status, 201)
    assert.equal(await size(), 1)
    assert.equal((await inbox()).items[0].title, "Has conseguido un logro")
    assert.match((await inbox()).items[0].text, /Premio uno · \+10 puntos/)
    assert.equal((await call("/notificaciones", admin)).body.unread, 0)
    const notificationId = (await inbox()).items[0].id
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, rival, "POST")).status, 404)
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, player, "POST", undefined, "https://evil.invalid")).status, 403)
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, player, "POST", { userId: admin })).status, 400)
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, player, "POST")).status, 204)
    const readAt = (await inbox()).items[0].readAt; assert.ok(readAt)
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, player, "POST")).status, 204)
    assert.equal((await inbox()).items[0].readAt, readAt)

    const route = await prisma.achievementRoute.findFirstOrThrow({ where: { logroId: logro.id, userId: player } })
    const input = { userId: player, seasonId: null, expectedVersion: route.version, operationKey: randomUUID(), action: "CORRECT_POINTS" as const, value: 25, reason: "PRIVATE_REASON" }
    await controlAchievement(team.id, logro.id, admin, input)
    await controlAchievement(team.id, logro.id, admin, input)
    assert.equal(await size(), 1); assert.equal((await inbox()).items[0].kind, "POINTS_CORRECTED")
    assert.ok(!JSON.stringify(await inbox()).includes("PRIVATE_REASON"))
    const n = await prisma.playerNotification.findFirstOrThrow({ where: { kind: "POINTS_CORRECTED" }, orderBy: { id: "desc" } })
    await prisma.$transaction(tx => recordPlayerNotification(tx, team.id, player, n.kind, n.sourceId, now))
    assert.equal(await size(), 1)
    const currentRoute = await prisma.achievementRoute.findUniqueOrThrow({ where: { id: route.id } })
    await controlAchievement(team.id, logro.id, admin, { ...input, expectedVersion: currentRoute.version, operationKey: randomUUID(), action: "REVOKE", value: undefined })
    assert.equal((await inbox()).items[0].kind, "ACHIEVEMENT_REVOKED")
    const beforeRollback = await prisma.achievementEvent.count()
    await assert.rejects(prisma.$transaction(async tx => {
      await createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId: admin, action: "GRANT", operationKey: randomUUID(), beforeValue: 0, afterValue: 10 } })
      throw new Error("rollback fixture")
    }))
    assert.equal(await prisma.achievementEvent.count(), beforeRollback)
    assert.equal(await size(), 2)
    await prisma.$transaction(tx => createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId: admin, action: "CORRECT_PROGRESS", operationKey: randomUUID(), afterValue: 3 } }))
    await prisma.$transaction(tx => createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId: admin, action: "CORRECT_POINTS", operationKey: randomUUID(), pointsDelta: 0 } }))
    assert.equal(await size(), 2)

    const claimLogro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Reclamado", puntos: 5 } })
    let claim = await prisma.solicitudLogro.create({ data: { userId: player, logroId: claimLogro.id } })
    assert.equal((await call(`${base}/admin/solicitudes/${claim.id}/aceptar`, admin, "POST")).status, 200)
    assert.equal(await size(), 3); assert.equal((await inbox()).items[0].kind, "CLAIM_ACCEPTED")
    assert.equal((await call(`${base}/admin/solicitudes/${claim.id}/aceptar`, admin, "POST")).status, 404)
    claim = await prisma.solicitudLogro.create({ data: { userId: player, logroId: claimLogro.id } })
    assert.equal((await call(`${base}/admin/solicitudes/${claim.id}/rechazar`, admin, "POST", { reason: "No cumple" })).status, 200)
    assert.equal(await size(), 4); assert.equal((await inbox()).items[0].kind, "CLAIM_REJECTED")

    const job = await prisma.mediaJob.create({ data: { ownerId: player, teamId: team.id, resourceKey: `fixture:${run}`, status: "SUCCEEDED", completedAt: now } })
    const asset = await prisma.mediaAsset.create({ data: { jobId: job.id, teamId: team.id, state: "READY", variants: [{ key: "fixture", filename: "image-1x1.png", size: 1, width: 1, height: 1, format: "png", sha256: "a".repeat(64) }] } })
    const proposal = await prisma.propuestaLogro.create({ data: { teamId: team.id, userId: player, nombre: "Propuesta", descripcion: "Fixture", criterios: ["Criterio"], imageAssetId: asset.id } })
    assert.equal((await call(`${base}/admin/propuestas/${proposal.id}/aceptar`, admin, "POST", { puntos: 10, categoria: "Equipo", scope: "PERMANENT", kind: "STANDARD", isSecret: false })).status, 200)
    assert.equal((await inbox()).items[0].kind, "PROPOSAL_ACCEPTED")
    assert.match((await inbox()).items[0].href, /pestana=propuestas/)
    const rejected = await prisma.propuestaLogro.create({ data: { teamId: team.id, userId: player, nombre: "No aprobada", descripcion: "Fixture", criterios: ["Criterio"] } })
    assert.equal((await call(`${base}/admin/propuestas/${rejected.id}/rechazar`, admin, "POST", { reason: "PRIVATE_REASON" })).status, 200)
    assert.equal((await inbox()).items[0].kind, "PROPOSAL_REJECTED")
    const approvedSource = await prisma.propuestaLogro.findUniqueOrThrow({ where: { id: proposal.id } })
    const category = await prisma.communityCategory.create({ data: { id: `qa-${run}`, nombre: `QA ${run}` } })
    const cp = await createCommunityProposal(prisma, player, team.id, { kind: "PUBLISH", logroId: approvedSource.logroId!, expectedVersion: null, classification: { isGeneral: true, sportIds: [], categoryIds: [category.id] } }, store)
    await reviewCommunityProposal(prisma, admin, team.id, cp.id, false, false, null)
    await reviewCommunityProposal(prisma, admin, team.id, cp.id, false, false, null)
    assert.equal((await inbox()).items[0].kind, "COMMUNITY_REJECTED"); assert.equal(await size(), 7)

    const publish = await createCommunityProposal(prisma, player, team.id, { kind: "PUBLISH", logroId: approvedSource.logroId!, expectedVersion: null, classification: { isGeneral: true, sportIds: [], categoryIds: [category.id] } }, store)
    await reviewCommunityProposal(prisma, admin, team.id, publish.id, true, false, store)
    assert.equal((await inbox()).items[0].kind, "COMMUNITY_APPROVED")
    const version = await prisma.communityVersion.findFirstOrThrow({ where: { publication: { logroId: approvedSource.logroId! } } })
    const copy = await prisma.logro.create({ data: { teamId: team.id, nombre: "Propuesta", puntos: 4, originVersionId: version.id } })
    assert.equal((await call(`${base}/admin/asignaciones`, admin, "POST", { userId: player, logroId: copy.id })).status, 201)
    await prisma.communityContentBlock.create({ data: { versionId: version.id, field: "NOMBRE", contentHash: communityContentHash("NOMBRE", version.definition), actorId: admin } })
    assert.match((await inbox()).items[0].text, /^Contenido retirado/)
    const page1 = (await call("/notificaciones?limit=2")).body
    const page2 = (await call(`/notificaciones?limit=2&before=${page1.nextBefore}`)).body
    assert.equal(page1.items.length, 2); assert.equal(page2.items.length, 2)
    assert.ok(page2.items.every((row: { id: number }) => row.id < page1.items[1].id))

    const otherLogro = await prisma.logro.create({ data: { teamId: other.id, nombre: "Otro equipo", puntos: 1 } })
    assert.equal((await call(`/equipos/${other.slug}/admin/asignaciones`, admin, "POST", { userId: player, logroId: otherLogro.id })).status, 201)
    const newId = (await inbox()).latestId
    assert.equal((await inbox()).items[0].team.slug, other.slug)
    assert.equal((await call("/notificaciones/leidas", player, "POST", { throughId: page1.latestId })).status, 204)
    assert.equal(await size(), 1); assert.equal((await inbox()).items.find((row: { id: number }) => row.id === newId).readAt, null)

    const secret = await prisma.logro.create({ data: { teamId: team.id, nombre: "SECRET_MUST_NOT_LEAK", puntos: 0, isSecret: true } })
    const secretRoute = await prisma.achievementRoute.create({ data: { logroId: secret.id, userId: player, scope: "PERMANENT", generation: 1 } })
    await prisma.$transaction(tx => createNotifiedAchievementEvent(tx, { data: { routeId: secretRoute.id, actorId: admin, action: "REVOKE", operationKey: randomUUID(), pointsDelta: -20 } }))
    const secretItem = (await inbox()).items[0]
    assert.equal(secretItem.text, "Logro secreto"); assert.equal(secretItem.href, null)
    assert.ok(!JSON.stringify(await inbox()).includes("SECRET_MUST_NOT_LEAK"))
    assert.ok(!JSON.stringify(await inbox()).includes("PRIVATE_REASON"))

    const season = await prisma.season.create({ data: { teamId: team.id, name: "Actual", startsAt: now, endsAt: new Date(now.getTime() + 86400000), status: "ACTIVE" } })
    const statistic = await prisma.teamStatistic.create({ data: { teamId: team.id, name: "Valor" } })
    const metricLogro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Premio automático", puntos: 8, scope: "SEASONAL" } })
    await prisma.achievementStatisticLink.create({ data: { teamId: team.id, statisticId: statistic.id, logroId: metricLogro.id, mode: "THRESHOLD", threshold: 2 } })
    const memberId = (await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player, teamId: team.id } } })).id
    const value = await prisma.teamStatisticValue.create({ data: { teamId: team.id, statisticId: statistic.id, userId: player, membershipId: memberId, seasonId: season.id, value: 3, updatedById: admin } })
    await prisma.$transaction(tx => reconcileStatisticAchievements(tx, team.id, admin, season.id))
    assert.equal((await inbox()).items[0].kind, "ACHIEVEMENT_GRANTED")
    assert.match((await inbox()).items[0].href, new RegExp(`seasonId=${season.id}$`))
    const autoSize = await size()
    await prisma.$transaction(tx => reconcileStatisticAchievements(tx, team.id, admin, season.id)); assert.equal(await size(), autoSize)
    await prisma.teamStatisticValue.update({ where: { id: value.id }, data: { value: 0 } })
    await prisma.$transaction(tx => reconcileStatisticAchievements(tx, team.id, admin, season.id))
    assert.equal((await inbox()).items[0].kind, "ACHIEVEMENT_REVOKED")
    const levelled = await prisma.logro.create({ data: { teamId: team.id, nombre: "Niveles", puntos: 0, kind: "LEVELLED", scope: "SEASONAL", levels: { create: [{ level: "BRONZE", targetValue: 1, totalPoints: 5 }, { level: "SILVER", targetValue: 2, totalPoints: 10 }, { level: "GOLD", targetValue: 3, totalPoints: 20 }, { level: "PLATINUM", targetValue: 4, totalPoints: 30 }] } } })
    await prisma.achievementStatisticLink.create({ data: { teamId: team.id, statisticId: statistic.id, logroId: levelled.id, mode: "THRESHOLD", threshold: 1 } })
    await prisma.teamStatisticValue.update({ where: { id: value.id }, data: { value: 2 } })
    await prisma.$transaction(tx => reconcileStatisticAchievements(tx, team.id, admin, season.id))
    assert.match((await inbox()).items[0].text, /Niveles · Plata/)
    await prisma.teamStatisticValue.update({ where: { id: value.id }, data: { value: 0 } })
    await prisma.$transaction(tx => reconcileStatisticAchievements(tx, team.id, admin, season.id))
    assert.equal((await inbox()).items[0].kind, "ACHIEVEMENT_REVOKED")
    await prisma.logro.update({ where: { id: claimLogro.id }, data: { retiredAt: now } })
    assert.match((await inbox()).items.find((row: { kind: string }) => row.kind === "CLAIM_ACCEPTED").href, /tipo=solicitud&detalle=\d+&seasonId=current/)

    const member = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player, teamId: team.id } } })
    await prisma.teamMembership.update({ where: { id: member.id }, data: { archivedAt: now } })
    assert.equal((await inbox()).items.length, 1)
    assert.equal((await call(`/notificaciones/${notificationId}/leida`, player, "POST")).status, 404)
    await prisma.teamMembership.update({ where: { id: member.id }, data: { archivedAt: null } })
    assert.ok((await inbox()).items.length > 1)
    await prisma.teamMembership.delete({ where: { id: member.id } })
    assert.equal(await prisma.playerNotification.count({ where: { membershipId: member.id } }), 0)
    await prisma.teamMembership.create({ data: { userId: player, teamId: team.id } })
    await prisma.$transaction(tx => createNotifiedAchievementEvent(tx, { data: { routeId: route.id, actorId: admin, action: "CORRECT_POINTS", operationKey: randomUUID(), pointsDelta: 10 } }))
    assert.equal((await inbox()).items.length, 1, "No recuperar avisos de recorridos de una ficha previa")
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
