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
import authRouter from "../routes/auth"
import equiposRouter from "../routes/equipos"
import invitationsRouter from "../routes/invitations"
import prisma from "./prisma"
import { hashInvitationToken } from "./invitationToken"
import { imageObjectKey, imageTargetKey, lockImageTarget, type ImageTarget } from "./mediaTargets"
import { cleanupMediaAssetCleanup } from "./mediaAssetCleanup"
import { submitDraft } from "./achievementDrafts"
import { publishClaimedImage } from "./mediaPublication"

// 📚 Esta suite usa HTTP real y una base con nombre guardado para impedir borrar por accidente la base principal.
test("PLAYER-LC-T04 elimina la ficha actual y conserva el historial", { skip: process.env.PLAYER_REMOVAL_TEST !== "1", timeout: 90_000 }, async t => {
  assert.match(new URL(DATABASE_URL).pathname, /^\/removalqa_[a-z0-9_]+$/)
  const run = randomUUID()
  const [owner, player, outsider] = await Promise.all(["owner", "player", "outsider"].map(name => prisma.user.create({ data: { email: `removal-${name}-${run}@example.invalid`, password: "test", firstName: "Nombre", firstSurname: "Apellido", globalAlias: `${name}-${run}`, isSuperAdmin: name === "outsider", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
  const team = await prisma.team.create({ data: { slug: `removal-${run}`, nombre: "Removal QA", ownerUserId: owner.id } })
  const other = await prisma.team.create({ data: { slug: `removal-other-${run}`, nombre: "Other QA", ownerUserId: outsider.id } })
  await prisma.teamMembership.createMany({ data: [{ userId: owner.id, teamId: team.id, role: "TEAM_ADMIN" }, { userId: player.id, teamId: team.id, role: "PLAYER", displayName: "Alias histórico" }, { userId: player.id, teamId: other.id, role: "PLAYER" }, { userId: outsider.id, teamId: other.id, role: "TEAM_ADMIN" }] })
  const member = await prisma.teamMembership.findFirstOrThrow({ where: { userId: player.id, teamId: team.id } })
  const season = await prisma.season.create({ data: { teamId: team.id, name: "Cerrada", status: "CLOSED", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31") } })
  const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Histórico", puntos: 12 } })
  const seasonal = await prisma.logro.create({ data: { teamId: team.id, nombre: "Temporada", puntos: 8, scope: "SEASONAL" } })
  await prisma.userLogro.createMany({ data: [{ userId: player.id, logroId: logro.id, awardedPoints: logro.puntos }, { userId: player.id, logroId: seasonal.id, seasonId: season.id, awardedPoints: seasonal.puntos }] })
  const progressive = await prisma.logro.create({ data: { teamId: team.id, nombre: "Progreso parcial", puntos: 4, kind: "PROGRESSIVE", targetValue: 10 } })
  await prisma.achievementProgress.create({ data: { userId: player.id, logroId: progressive.id, currentValue: 2 } })
  const pending = await prisma.solicitudLogro.create({ data: { userId: player.id, logroId: logro.id } })
  const proposal = await prisma.propuestaLogro.create({ data: { userId: player.id, teamId: team.id, nombre: "Pendiente", descripcion: "x", criterios: [] } })
  const draft = await prisma.achievementDraft.create({ data: { userId: player.id, teamId: team.id, purpose: "PROPOSAL", fields: { nombre: "borrador" } } })
  const app = express(); app.use(express.json(), cookieParser()); app.use("/auth", authRouter); app.use("/invitaciones", invitationsRouter); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}`
  const call = async (path: string, actor?: number, method = "GET", body?: unknown, origin = mediaAllowedOriginsFromProcess()[0]) => { const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}), ...(actor ? { Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET, { expiresIn: "5m" })}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null } }
  const prefix = `/equipos/${team.slug}`
  const objects = new Set<string>()
  // 📚 El almacén sintético conserva claves reales del contrato; así probamos el diario sin tocar S3 del entorno.
  const assetFor = async (target: ImageTarget) => {
    const job = await prisma.mediaJob.create({ data: { ownerId: player.id, teamId: target.teamId, resourceKey: imageTargetKey(target), status: "SUCCEEDED", completedAt: new Date() } })
    const key = imageObjectKey(target, job.id, "image-96x96.png"); objects.add(key)
    return prisma.mediaAsset.create({ data: { jobId: job.id, teamId: target.teamId, globalOwnerId: target.teamId === null ? player.id : null, state: "READY", variants: [{ key, filename: "image-96x96.png", size: 1, width: 96, height: 96, format: "png", sha256: "a".repeat(64) }] } })
  }
  try {
    const secondSeason = await prisma.season.create({ data: { teamId: team.id, name: "Otra cerrada", status: "CLOSED", startsAt: new Date("2024-01-01"), endsAt: new Date("2024-12-31") } })
    await prisma.userLogro.createMany({ data: [{ userId: player.id, logroId: seasonal.id, seasonId: secondSeason.id, awardedPoints: seasonal.puntos }, { userId: owner.id, logroId: logro.id, awardedPoints: logro.puntos }] })
    const retainedAwards = await prisma.userLogro.findMany({ where: { userId: player.id, logro: { teamId: team.id } }, orderBy: { id: "asc" } })
    const activeSeason = await prisma.season.create({ data: { teamId: team.id, name: "Actual", status: "ACTIVE", startsAt: new Date("2026-01-01"), endsAt: new Date("2026-12-31") } })
    const currentOnlyAward = await prisma.userLogro.create({ data: { userId: player.id, logroId: seasonal.id, seasonId: activeSeason.id, awardedPoints: seasonal.puntos } })
    const foreignAchievement = await prisma.logro.create({ data: { teamId: other.id, nombre: "Solo actual", puntos: 9 } })
    const foreignAward = await prisma.userLogro.create({ data: { userId: player.id, logroId: foreignAchievement.id, awardedPoints: foreignAchievement.puntos } })
    const rejected = await prisma.propuestaLogro.create({ data: { userId: player.id, teamId: team.id, nombre: "Resuelta", descripcion: "x", criterios: [], status: "REJECTED", reviewedAt: new Date(), rejectionReason: "Motivo conservado" } })
    const approved = await prisma.propuestaLogro.create({ data: { userId: player.id, teamId: team.id, nombre: "Aceptada", descripcion: "x", criterios: [], status: "ACCEPTED", logroId: logro.id, reviewedAt: new Date() } })
    const foreignPending = await prisma.propuestaLogro.create({ data: { userId: player.id, teamId: other.id, nombre: "Ajena", descripcion: "x", criterios: [] } })
    const resolved = await prisma.solicitudLogro.create({ data: { userId: player.id, logroId: logro.id, status: "ACCEPTED", reviewedAt: new Date() } })
    const terminalDraft = await prisma.achievementDraft.create({ data: { userId: player.id, teamId: team.id, purpose: "PROPOSAL", status: "SUBMITTED", submittedVersion: 1, resultId: proposal.id, fields: { nombre: "Anterior" } } })
    const avatar = await assetFor({ kind: "memberAvatar", teamId: team.id, id: member.id })
    const general = await assetFor({ kind: "userAvatar", teamId: null, id: player.id })
    const proposalAsset = await assetFor({ kind: "proposal", teamId: team.id, id: proposal.id })
    const rejectedAsset = await assetFor({ kind: "proposal", teamId: team.id, id: rejected.id })
    const draftAsset = await assetFor({ kind: "draft", teamId: team.id, id: draft.id })
    await prisma.user.update({ where: { id: player.id }, data: { avatarAssetId: general.id } })
    await prisma.teamMembership.update({ where: { id: member.id }, data: { avatarAssetId: avatar.id } })
    await prisma.propuestaLogro.update({ where: { id: proposal.id }, data: { imageAssetId: proposalAsset.id } })
    await prisma.propuestaLogro.update({ where: { id: rejected.id }, data: { imageAssetId: rejectedAsset.id } })
    await prisma.achievementDraft.update({ where: { id: draft.id }, data: { imageAssetId: draftAsset.id } })
    const lateKey = imageTargetKey({ kind: "memberAvatar", teamId: team.id, id: member.id })
    const lateStarted = new Date(), executionToken = randomUUID()
    const lateJob = await prisma.mediaJob.create({ data: { ownerId: player.id, teamId: team.id, resourceKey: lateKey, activeResourceKey: lateKey, status: "PUBLISHING", processingSlot: 1, executionToken, processingStartedAt: lateStarted, queuedAt: lateStarted, queueExpiresAt: new Date(Date.now() + 60_000), executorStartedAt: lateStarted, imageKind: "avatar", inputDirectory: "/tmp/synthetic-unused", resultDirectory: "/tmp/synthetic-unused", resultManifest: {} } })
    const foreignJob = await prisma.mediaJob.create({ data: { ownerId: player.id, teamId: other.id, resourceKey: `foreign-${run}`, activeResourceKey: `foreign-${run}` } })
    const closedBefore = await Promise.all([season, secondSeason].map(row => call(`${prefix}/temporadas/${row.id}/ranking`, owner.id)))
    await t.test("rechaza cuerpos y roles sin mutar", async () => {
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", {})).status, 400)
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, player.id, "POST", { confirm: true, expectedMembershipId: member.id })).status, 403)
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, outsider.id, "POST", { confirm: true, expectedMembershipId: member.id })).status, 403)
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, undefined, "POST", { confirm: true, expectedMembershipId: member.id })).status, 401)
      for (const body of [{ confirm: false, expectedMembershipId: member.id }, { confirm: true, expectedMembershipId: String(member.id) }, { confirm: true, expectedMembershipId: 2147483648 }, { confirm: true, expectedMembershipId: member.id, extra: 1 }]) assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", body)).status, 400)
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: member.id }, "https://foreign.invalid")).status, 403)
      const ownerMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: owner.id, teamId: team.id } } })
      assert.equal((await call(`${prefix}/admin/jugadores/${owner.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: ownerMember.id })).status, 409)
      assert.ok(await prisma.teamMembership.findUnique({ where: { id: member.id } }))
    })
    await t.test("elimina solo la ficha contextual y cancela pendientes", async () => {
      const result = await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: member.id })
      assert.equal(result.status, 200)
      assert.equal(await prisma.teamMembership.findUnique({ where: { id: member.id } }), null)
      const retired = await prisma.userLogro.findMany({ where: { userId: player.id, logro: { teamId: team.id } }, orderBy: { id: "asc" } })
      assert.deepEqual(retired.map(row => ({ ...row, retiredAt: null })), retainedAwards)
      assert.ok(retired.every(row => row.retiredAt))
      assert.equal(await prisma.userLogro.findUnique({ where: { id: currentOnlyAward.id } }), null)
      assert.ok(await prisma.userLogro.findUnique({ where: { id: foreignAward.id } }))
      assert.equal((await prisma.achievementProgress.count({ where: { userId: player.id, logro: { teamId: team.id } } })), 0)
      assert.equal((await prisma.solicitudLogro.findUniqueOrThrow({ where: { id: pending.id } })).status, "CANCELED")
      assert.equal((await prisma.propuestaLogro.findUniqueOrThrow({ where: { id: proposal.id } })).status, "CANCELED")
      assert.equal((await prisma.achievementDraft.findUniqueOrThrow({ where: { id: draft.id } })).status, "DISCARDED")
      for (const id of [draft.id, terminalDraft.id]) {
        const row = await prisma.achievementDraft.findUniqueOrThrow({ where: { id } })
        assert.deepEqual(row.fields, {}); assert.equal(row.resultId, null); assert.equal(row.version, 2); assert.equal(row.imageAssetId, null)
      }
      assert.equal((await prisma.solicitudLogro.findUniqueOrThrow({ where: { id: resolved.id } })).status, "ACCEPTED")
      assert.equal((await prisma.propuestaLogro.findUniqueOrThrow({ where: { id: rejected.id } })).imageAssetId, rejectedAsset.id)
      assert.equal((await prisma.propuestaLogro.findUniqueOrThrow({ where: { id: approved.id } })).logroId, logro.id)
      assert.equal((await prisma.propuestaLogro.findUniqueOrThrow({ where: { id: foreignPending.id } })).status, "PENDING")
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).avatarAssetId, general.id)
      assert.ok((await prisma.mediaJob.findUniqueOrThrow({ where: { id: lateJob.id } })).cancelRequestedAt)
      assert.equal((await prisma.mediaJob.findUniqueOrThrow({ where: { id: foreignJob.id } })).cancelRequestedAt, null)
      assert.equal((await call(`${prefix}/contexto`, player.id)).status, 403)
      assert.equal((await call(`/equipos/${other.slug}/contexto`, player.id)).status, 200)
    })
    await t.test("cerrados conservan filas, puntos permanentes, puestos y alias, sin snapshot interno en API", async () => {
      for (const [i, row] of [season, secondSeason].entries()) {
        closedBefore[i].body.players = closedBefore[i].body.players.map((p: any) => p.id === player.id ? { ...p, historical: true } : p)
        assert.deepEqual((await call(`${prefix}/temporadas/${row.id}/ranking`, owner.id)).body, closedBefore[i].body)
        assert.equal(closedBefore[i].body.players.find((p: any) => p.id === player.id).puntos, 20)
      }
      assert.ok((await call(`${prefix}/temporadas`, owner.id)).body.every((s: any) => !("rankingSnapshot" in s)))
      assert.ok(!(await call(`${prefix}/ranking`, owner.id)).body.players.some((p: any) => p.id === player.id))
      assert.ok(!(await call(`${prefix}/admin/propuestas`, owner.id)).body.some((p: any) => p.id === proposal.id))
      const canceled = (await call(`${prefix}/admin/propuestas?status=CANCELED`, owner.id)).body[0]
      assert.equal(canceled.user.historical, true); assert.equal(canceled.user.displayName, "Alias histórico")
    })
    await t.test("limpieza reintentable no revierte baja ni borra general o rechazadas", async () => {
      const cleanups = await prisma.mediaAssetCleanup.findMany({ where: { assetId: { in: [avatar.id, proposalAsset.id, draftAsset.id] } } })
      assert.equal(cleanups.length, 3)
      let fail = true
      const store = { async head(key: string) { return objects.has(key) ? { contentLength: 1 } : null }, async delete(key: string) { if (fail) throw new Error("fallo sintético"); objects.delete(key) } }
      assert.equal((await cleanupMediaAssetCleanup(cleanups[0].id, store)).status, "PENDING")
      assert.equal(await prisma.teamMembership.findUnique({ where: { id: member.id } }), null)
      fail = false
      for (const cleanup of cleanups) assert.equal((await cleanupMediaAssetCleanup(cleanup.id, store)).status, "COMPLETE")
      assert.equal(await prisma.mediaAssetCleanup.count({ where: { assetId: { in: [general.id, rejectedAsset.id] } } }), 0)
      assert.equal((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: general.id } })).state, "READY")
      assert.equal((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: rejectedAsset.id } })).state, "READY")
    })
    await t.test("reintento antiguo no elimina una nueva ficha", async () => {
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/reactivar`, owner.id, "POST")).status, 404)
      const invitation = await prisma.teamInvitation.create({ data: { teamId: team.id, createdById: owner.id, tokenHash: hashInvitationToken(`hash-${run}`), expiresAt: new Date(Date.now() + 60_000), maxUses: 2 } })
      const joined = await call("/invitaciones/join", player.id, "POST", { token: `hash-${run}` })
      assert.equal(joined.status, 201)
      const fresh = await prisma.teamMembership.findFirstOrThrow({ where: { userId: player.id, teamId: team.id } })
      assert.notEqual(fresh.id, member.id)
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: member.id })).status, 409)
      assert.ok(await prisma.teamMembership.findUnique({ where: { id: fresh.id } }))
      assert.equal((await call(`${prefix}/dashboard`, player.id)).body.me.puntos, 0)
      assert.equal((await call(`${prefix}/logros`, player.id)).body.find((l: any) => l.id === logro.id).earnedByMe, false)
      assert.equal((await call(`${prefix}/logros`, player.id)).body.find((l: any) => l.id === progressive.id).progress.currentValue, 0)
      await assert.rejects(prisma.$transaction(tx => lockImageTarget(tx, { kind: "memberAvatar", teamId: team.id, id: member.id }, player.id)), (error: any) => error.statusCode === 403)
      const noRemoteStore = { async put() {}, async head() { return null }, async get() { return null }, async delete() {} }
      await assert.rejects(publishClaimedImage({ id: lateJob.id, ownerId: player.id, teamId: team.id, resourceKey: lateKey, slot: 1, executionToken, startedAt: lateStarted }, { temporaryRoot: "/tmp/synthetic-unused" }, noRemoteStore), (error: any) => error.statusCode === 409)
      assert.equal((await prisma.mediaJob.findUniqueOrThrow({ where: { id: lateJob.id } })).status, "CANCELED")
      await assert.rejects(submitDraft(player.id, team.id, terminalDraft.id, 1, "PROPOSAL", noRemoteStore), (error: any) => error.statusCode === 409)
      assert.equal((await call(`${prefix}/admin/asignaciones`, owner.id, "POST", { userId: player.id, logroId: logro.id })).status, 201)
      await prisma.user.update({ where: { id: player.id }, data: { globalAlias: "Alias nuevo", firstName: "Otro nombre" } })
      for (const [i, row] of [season, secondSeason].entries()) assert.deepEqual((await call(`${prefix}/temporadas/${row.id}/ranking`, owner.id)).body, closedBefore[i].body)
      assert.equal((await call(`${prefix}/admin/solicitudes/${resolved.id}`, owner.id)).body.user.displayName, "Alias histórico")
      await prisma.teamInvitation.delete({ where: { id: invitation.id } })
    })
    await t.test("solo propietario retira administradores; archivar y doble baja respetan históricos", async () => {
      await prisma.teamMembership.create({ data: { userId: outsider.id, teamId: team.id, role: "TEAM_ADMIN" } })
      const fresh = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: team.id } } })
      await prisma.teamMembership.update({ where: { id: fresh.id }, data: { role: "TEAM_ADMIN" } })
      const body = { confirm: true, expectedMembershipId: fresh.id }
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/eliminar`, outsider.id, "POST", body)).status, 403)
      await prisma.teamMembership.update({ where: { id: fresh.id }, data: { role: "PLAYER" } })
      assert.equal((await call(`${prefix}/admin/jugadores/${player.id}/archivar`, owner.id, "POST")).status, 200)
      const outcomes = await Promise.all([call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", body), call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", body)])
      assert.deepEqual(outcomes.map(row => row.status).sort(), [200, 409])
      assert.equal(await prisma.teamMembership.count({ where: { userId: player.id, teamId: team.id } }), 0)
      // 📚 Los recorridos conservan concesiones retiradas para auditar crédito; solo los IDs congelados aportan al histórico.
      const retained = await prisma.userLogro.findMany({ where: { userId: player.id, logro: { teamId: team.id } }, select: { id: true, retiredAt: true } })
      assert.equal(retained.filter(row => retainedAwards.some(award => award.id === row.id)).length, retainedAwards.length)
      assert.ok(retained.every(row => row.retiredAt !== null), "ninguna concesión actual sobrevive a eliminar la ficha")
      for (const [i, row] of [season, secondSeason].entries()) assert.deepEqual((await call(`${prefix}/temporadas/${row.id}/ranking`, owner.id)).body, closedBefore[i].body)
      assert.equal(await prisma.mediaAssetCleanup.count({ where: { assetId: avatar.id } }), 1)
    })
    await t.test("concesión concurrente no sobrevive como progreso de una ficha eliminada", async () => {
      const fresh = await prisma.teamMembership.create({ data: { userId: player.id, teamId: team.id } })
      const [grant, remove] = await Promise.all([
        call(`${prefix}/admin/asignaciones`, owner.id, "POST", { userId: player.id, logroId: logro.id }),
        call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: fresh.id }),
      ])
      assert.ok([201, 404].includes(grant.status)); assert.equal(remove.status, 200)
      assert.equal(await prisma.userLogro.count({ where: { userId: player.id, logro: { teamId: team.id }, retiredAt: null } }), 0)
    })
    await t.test("transferencia y eliminación concurrentes conservan un propietario con acceso", async () => {
      const fresh = await prisma.teamMembership.create({ data: { userId: player.id, teamId: team.id } })
      const [transfer, remove] = await Promise.all([
        call(`${prefix}/admin/propiedad`, owner.id, "POST", { userId: player.id, leaveAdministration: false }),
        call(`${prefix}/admin/jugadores/${player.id}/eliminar`, owner.id, "POST", { confirm: true, expectedMembershipId: fresh.id }),
      ])
      assert.ok((transfer.status === 200 && remove.status === 409) || (transfer.status === 404 && remove.status === 200))
      const current = await prisma.team.findUniqueOrThrow({ where: { id: team.id } })
      const holder = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: current.ownerUserId!, teamId: team.id } } })
      assert.equal(holder.archivedAt, null); assert.equal(holder.role, "TEAM_ADMIN")
    })
    await t.test("sin temporadas cerradas no se retienen concesiones actuales innecesarias", async () => {
      const foreignMember = await prisma.teamMembership.findUniqueOrThrow({ where: { userId_teamId: { userId: player.id, teamId: other.id } } })
      assert.equal((await call(`/equipos/${other.slug}/admin/jugadores/${player.id}/eliminar`, outsider.id, "POST", { confirm: true, expectedMembershipId: foreignMember.id })).status, 200)
      assert.equal(await prisma.userLogro.count({ where: { userId: player.id, logro: { teamId: other.id } } }), 0)
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).avatarAssetId, general.id)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    const userIds = [owner.id, player.id, outsider.id], teamIds = [team.id, other.id]
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.user.updateMany({ where: { id: { in: userIds } }, data: { avatarAssetId: null } })
    await prisma.achievementProgress.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.achievementEvent.deleteMany({ where: { route: { logro: { teamId: { in: teamIds } } } } })
    await prisma.userLogro.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.achievementRoute.deleteMany({ where: { logro: { teamId: { in: teamIds } } } })
    await prisma.achievementDraft.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.propuestaLogro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.solicitudLogro.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.season.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.achievementLevel.deleteMany({ where: { logro: { teamId: { in: teamIds } } } })
    await prisma.logro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.teamInvitation.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.mediaAssetCleanup.deleteMany({ where: { asset: { job: { ownerId: { in: userIds } } } } })
    await prisma.mediaAsset.deleteMany({ where: { job: { ownerId: { in: userIds } } } })
    await prisma.mediaJob.deleteMany({ where: { ownerId: { in: userIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  }
})
