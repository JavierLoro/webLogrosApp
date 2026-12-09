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
import notificationsRouter from "../routes/notifications"
import prisma from "./prisma"
import { recordAdminNotifications } from "./playerNotificationEvents"
import { submitDraft } from "./achievementDrafts"
import { createCommunityProposal, reviewCommunityProposal } from "./communityProposals"
import { communityCopyNotices, reportCommunity, reviewReport } from "./communityModeration"

// 📚 La guardia excluye CT112; probamos fan-out y permisos con transacciones y HTTP reales en BD efímera.
test("Gestión: varios destinatarios, resolución compartida y revocación de permisos", { skip: process.env.ADMIN_NOTIFICATIONS_TEST !== "1", timeout: 120000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1"); assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/)
  process.env.MEDIA_ALLOWED_ORIGINS = "http://localhost:3000"
  const app = express(); app.use(express.json(), cookieParser()); app.use("/notificaciones", notificationsRouter); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  try {
    const run = randomUUID(), now = new Date()
    const users = await Promise.all(["a", "b", "player", "archived", "outside", "platform"].map(name => prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "fixture", globalAlias: name, ageDeclaredAt: now, agePolicyVersion: "16-v1", isSuperAdmin: name === "platform" } })))
    const [a, b, player, archived, outside, platform] = users.map(row => row.id)
    const team = await prisma.team.create({ data: { nombre: "Equipo uno", slug: `admin-notifications-${run}`, miembros: { create: [{ userId: a, role: "TEAM_ADMIN" }, { userId: b, role: "TEAM_ADMIN" }, { userId: player }, { userId: archived, role: "TEAM_ADMIN", archivedAt: now }] } } })
    const other = await prisma.team.create({ data: { nombre: "Equipo dos", slug: `admin-other-${run}`, miembros: { create: [{ userId: outside, role: "TEAM_ADMIN" }, { userId: a, role: "TEAM_ADMIN" }, { userId: player }] } } })
    const base = `/equipos/${team.slug}`
    const call = async (path: string, actor = a, method = "GET", body?: unknown, origin = "http://localhost:3000") => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { Origin: origin, Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: response.status, body: response.status === 204 ? null : await response.json() as any }
    }
    const inbox = async (actor = a, scope = "MANAGEMENT") => (await call(`/notificaciones?scope=${scope}`, actor)).body
    const summary = async (actor = a) => (await call("/notificaciones/resumen", actor)).body
    const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Premio", puntos: 10 } })
    assert.equal((await call(`${base}/logros/${logro.id}/solicitudes`, player, "POST")).status, 201)
    const firstA = (await inbox()).items[0], firstB = (await inbox(b)).items[0]
    assert.equal(firstA.kind, "ADMIN_CLAIM_CREATED"); assert.notEqual(firstA.id, firstB.id)
    assert.equal(firstA.status, "PENDING"); assert.match(firstA.href, /admin\/solicitudes\/\d+\?seasonId=current$/)
    assert.equal((await summary()).unreadByScope.MANAGEMENT, 1)
    assert.equal((await summary(player)).canManage, false)
    assert.equal((await call("/notificaciones?scope=MANAGEMENT", player)).status, 403)
    assert.equal((await call("/notificaciones?scope=MANAGEMENT", platform)).status, 403)
    assert.equal((await summary(archived)).unread, 0); assert.equal((await inbox(outside)).items.length, 0)
    assert.equal((await call(`/notificaciones/${firstA.id}/leida`, b, "POST")).status, 404)
    assert.equal((await call(`/notificaciones/${firstA.id}/leida`, a, "POST")).status, 204)
    assert.equal((await inbox()).items[0].status, "PENDING"); assert.equal((await summary(b)).unreadByScope.MANAGEMENT, 1)
    assert.equal((await call(`${base}/logros/${logro.id}/solicitudes`, player, "POST")).status, 409)
    const claim = await prisma.solicitudLogro.findFirstOrThrow({ where: { userId: player, logroId: logro.id } })
    assert.equal((await call(`${base}/admin/solicitudes/${claim.id}/rechazar`, b, "POST", { reason: "PRIVATE_REASON" })).status, 200)
    assert.equal((await inbox()).items[0].status, "RESOLVED"); assert.equal((await inbox(b)).items[0].status, "RESOLVED")
    assert.equal((await inbox(b)).items[0].readAt, null, "Resolver no marca lectura de los otros admins")
    assert.equal((await inbox(player, "PERSONAL")).items[0].kind, "CLAIM_REJECTED")
    assert.ok(!JSON.stringify(await inbox()).includes("PRIVATE_REASON"))

    assert.equal((await call(`${base}/logros/${logro.id}/solicitudes`, a, "POST")).status, 201)
    const own = await prisma.solicitudLogro.findFirstOrThrow({ where: { userId: a, logroId: logro.id } })
    assert.equal((await inbox()).items.length, 1, "No notificar al propio autor")
    await prisma.$transaction(tx => recordAdminNotifications(tx, team.id, a, "ADMIN_CLAIM_CREATED", own.id, own.createdAt))
    assert.equal((await inbox(b)).items.length, 2, "Reintento sin duplicar destinatarios")
    const beforeRollback = await prisma.playerNotification.count()
    await assert.rejects(prisma.$transaction(async tx => {
      const failed = await tx.solicitudLogro.create({ data: { userId: player, logroId: logro.id } })
      await recordAdminNotifications(tx, team.id, player, "ADMIN_CLAIM_CREATED", failed.id, failed.createdAt)
      throw new Error("fixture rollback")
    }))
    assert.equal(await prisma.playerNotification.count(), beforeRollback)

    const store = { put: async () => {}, head: async () => ({ contentType: "image/png", contentLength: 1 }), get: async () => null, delete: async () => {} }
    const job = await prisma.mediaJob.create({ data: { ownerId: player, teamId: team.id, resourceKey: `admin-fixture:${run}`, status: "SUCCEEDED", completedAt: now } })
    const asset = await prisma.mediaAsset.create({ data: { jobId: job.id, teamId: team.id, state: "READY", variants: [{ key: "fixture", filename: "image-1x1.png", size: 1, width: 1, height: 1, format: "png", sha256: "a".repeat(64) }] } })
    const draft = await prisma.achievementDraft.create({ data: { teamId: team.id, userId: player, purpose: "PROPOSAL", imageAssetId: asset.id, fields: { nombre: "Propuesta enviada", descripcion: "Fixture", criterios: ["Criterio"] } } })
    const proposal = await submitDraft(player, team.id, draft.id, draft.version, "PROPOSAL", store)
    const afterSubmit = await prisma.playerNotification.count()
    await submitDraft(player, team.id, draft.id, draft.version, "PROPOSAL", store)
    assert.equal(await prisma.playerNotification.count(), afterSubmit)
    assert.equal((await inbox()).items[0].kind, "ADMIN_PROPOSAL_CREATED")
    assert.equal((await call(`${base}/admin/propuestas/${proposal.id}/rechazar`, b, "POST", { reason: "No cumple" })).status, 200)
    assert.equal((await inbox()).items[0].status, "RESOLVED")

    // 📚 Una publicación y adopción reales producen el aviso heredado al moderarse, sin fabricar ese evento.
    const source = await prisma.logro.create({ data: { teamId: team.id, nombre: "WITHDRAWN_PRIVATE_TEXT", puntos: 5, imageAssetId: asset.id, authorUserId: player } })
    const category = await prisma.communityCategory.create({ data: { id: `qa-${run}`, nombre: `QA ${run}` } })
    const input = { kind: "PUBLISH" as const, logroId: source.id, expectedVersion: null, classification: { isGeneral: true, sportIds: [], categoryIds: [category.id] } }
    const publish = await createCommunityProposal(prisma, player, team.id, input, store)
    assert.equal((await inbox()).items[0].kind, "ADMIN_COMMUNITY_CREATED")
    const countAfterPublish = await prisma.playerNotification.count()
    assert.equal((await createCommunityProposal(prisma, player, team.id, input, store)).id, publish.id)
    assert.equal(await prisma.playerNotification.count(), countAfterPublish)
    await reviewCommunityProposal(prisma, a, team.id, publish.id, true, false, store)
    assert.equal((await inbox()).items[0].status, "RESOLVED")
    const version = await prisma.communityVersion.findFirstOrThrow({ where: { publication: { logroId: source.id } } })
    const adopt = await createCommunityProposal(prisma, player, other.id, { kind: "ADOPT", versionId: version.id }, store)
    assert.equal((await inbox()).items[0].team.slug, other.slug)
    assert.equal((await inbox(outside)).items[0].kind, "ADMIN_COMMUNITY_CREATED")
    const countAfterAdopt = await prisma.playerNotification.count()
    await createCommunityProposal(prisma, player, other.id, { kind: "ADOPT", versionId: version.id }, store)
    assert.equal(await prisma.playerNotification.count(), countAfterAdopt)
    await reviewCommunityProposal(prisma, outside, other.id, adopt.id, true, false, store)
    const report = await reportCommunity(prisma, platform, version.publicationId, "inappropriate", null)
    await reviewReport(prisma, platform, report.id, "withdraw", ["NOMBRE"], "PRIVATE_MODERATION_REASON", version.id)
    const noticeA = (await inbox()).items[0], noticeOutside = (await inbox(outside)).items[0]
    assert.equal(noticeA.kind, "ADMIN_COPY_NOTICE"); assert.equal(noticeA.status, "PENDING"); assert.equal(noticeA.text, "nombre")
    assert.match(noticeA.href, /admin#avisos-comunidad$/)
    assert.notEqual((await inbox(b)).items[0].kind, "ADMIN_COPY_NOTICE", "Solo el equipo de la copia afectada")
    assert.ok(!JSON.stringify(await inbox()).includes("WITHDRAWN_PRIVATE_TEXT")); assert.ok(!JSON.stringify(await inbox()).includes("PRIVATE_MODERATION_REASON"))
    assert.equal((await call(`/notificaciones/${noticeA.id}/leida`, a, "POST")).status, 204)
    const notice = await prisma.communityCopyNotice.findFirstOrThrow({ where: { copy: { adoption: { teamId: other.id } } } })
    assert.equal(notice.acknowledgedAt, null, "Leer no reconoce el aviso de Comunidad")
    await communityCopyNotices(prisma, outside, other.id, notice.id)
    assert.equal((await inbox()).items[0].status, "RESOLVED")
    assert.equal((await inbox(outside)).items[0].readAt, null); assert.equal(noticeOutside.status, "PENDING")

    assert.equal((await call(`${base}/admin/asignaciones`, b, "POST", { userId: a, logroId: logro.id })).status, 201)
    const personal = (await inbox(a, "PERSONAL")).items[0]
    const membership = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: a, teamId: team.id } } })
    await prisma.teamMembership.update({ where: { id: membership.id }, data: { role: "PLAYER" } })
    assert.ok((await inbox()).items.every((row: { team: { slug: string } }) => row.team.slug === other.slug))
    assert.equal((await call(`/notificaciones/${firstA.id}/leida`, a, "POST")).status, 404)
    assert.equal((await inbox(a, "PERSONAL")).items[0].id, personal.id)
    const latest = (await summary()).latestId
    assert.equal((await call("/notificaciones/leidas", a, "POST", { throughId: latest, scope: "MANAGEMENT" })).status, 204)
    assert.equal((await summary()).unreadByScope.PERSONAL, 1, "Marcado masivo limitado a su pestaña")
    const otherMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: a, teamId: other.id } } })
    await prisma.teamMembership.update({ where: { id: otherMember.id }, data: { role: "PLAYER" } })
    assert.equal((await summary()).canManage, false); assert.equal((await summary()).unreadByScope.MANAGEMENT, 0)
    assert.equal((await call("/notificaciones?scope=MANAGEMENT")).status, 403)
    assert.equal((await call("/notificaciones/leidas", a, "POST", { throughId: latest, scope: "MANAGEMENT" })).status, 403)
    assert.equal((await call(`/notificaciones/${noticeA.id}/leida`, a, "POST")).status, 404)

    const bMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: b, teamId: team.id } } })
    await prisma.teamMembership.update({ where: { id: bMember.id }, data: { archivedAt: now } })
    const missing = await prisma.$transaction(async tx => {
      const row = await tx.solicitudLogro.create({ data: { userId: player, logroId: logro.id } })
      await recordAdminNotifications(tx, team.id, player, "ADMIN_CLAIM_CREATED", row.id, row.createdAt); return row
    })
    assert.equal(await prisma.playerNotification.count({ where: { kind: "ADMIN_CLAIM_CREATED", sourceId: missing.id } }), 0)
    await prisma.teamMembership.update({ where: { id: bMember.id }, data: { archivedAt: null } })
    assert.equal(await prisma.playerNotification.count({ where: { kind: "ADMIN_CLAIM_CREATED", sourceId: missing.id } }), 0)
    const outsideMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: outside, teamId: other.id } } })
    await prisma.teamMembership.delete({ where: { id: outsideMember.id } })
    await prisma.teamMembership.create({ data: { userId: outside, teamId: other.id, role: "TEAM_ADMIN" } })
    await prisma.$transaction(tx => recordAdminNotifications(tx, other.id, player, "ADMIN_COPY_NOTICE", notice.id, notice.createdAt))
    assert.equal((await inbox(outside)).items.length, 0, "Nueva ficha no recupera avisos anteriores")
    for (const value of ["scope=ALL", "scope=personal", "scope=MANAGEMENT&scope=PERSONAL", "scope=MANAGEMENT&userId=1"]) assert.equal((await call(`/notificaciones?${value}`, b)).status, 400)
    assert.equal((await call("/notificaciones/leidas", b, "POST", { throughId: firstB.id, scope: "MANAGEMENT" }, "https://evil.invalid")).status, 403)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
