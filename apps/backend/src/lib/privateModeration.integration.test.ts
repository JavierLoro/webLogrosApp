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
import { globalDraftsRouter } from "../routes/drafts"
import prisma from "./prisma"
import { communityContentHash } from "./communityContent"

// 📚 HTTP comprueba que una huella bloqueada no reaparece por una copia ni un historial duplicado.
test("contenido heredado bloqueado se censura en lecturas privadas", { skip: process.env.PRIVATE_MODERATION_TEST !== "1", timeout: 90000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.ok(database.hostname === "127.0.0.1" && database.port === "5432" && /^\/communityqa_[a-f0-9]+$/.test(database.pathname), "base aislada obligatoria")
  const run = randomUUID(), userIds: number[] = [], teamIds: number[] = []
  const app = express(); app.use(express.json(), cookieParser(), globalDraftsRouter); app.use("/equipos/:slug", equiposRouter); app.use(errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const call = async (path: string, actor: number, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { "Content-Type": "application/json", Origin: "http://localhost:3000", Cookie: `auth_token=${jwt.sign({ userId: actor }, JWT_SECRET)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: await response.json() as any }
  }
  let publicationId: number | undefined, versionId: number | undefined, assetId: string | undefined, jobId: string | undefined
  try {
    for (const name of ["admin", "player"]) {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "test", globalAlias: name, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } }); userIds.push(user.id)
    }
    const [admin, player] = userIds
    const source = await prisma.team.create({ data: { slug: `moderation-source-${run}`, nombre: "Origen" } }); teamIds.push(source.id)
    const team = await prisma.team.create({ data: { slug: `moderation-copy-${run}`, nombre: "Copia", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player, role: "PLAYER" }] } } }); teamIds.push(team.id)
    const nombre = `Nombre bloqueado ${run}`, descripcion = `Descripción bloqueada ${run}`, criterio = `Criterio bloqueado ${run}`
    const definition = { nombre, descripcion, criterios: [criterio], puntos: 42, scope: "PERMANENT", kind: "STANDARD", targetValue: null, isSecret: false, levels: null }
    const sourceLogro = await prisma.logro.create({ data: { teamId: source.id, nombre, descripcion, criterios: [criterio], puntos: 42 } })
    const job = await prisma.mediaJob.create({ data: { ownerId: admin, teamId: source.id, resourceKey: `test-${run}`, status: "SUCCEEDED", completedAt: new Date() } }); jobId = job.id
    const asset = await prisma.mediaAsset.create({ data: { jobId, teamId: source.id, state: "READY", variants: [] } }); assetId = asset.id
    const pub = await prisma.communityPublication.create({ data: { logroId: sourceLogro.id } }); publicationId = pub.id
    const version = await prisma.communityVersion.create({ data: { publicationId, version: 1, imageAssetId: asset.id, definition, isGeneral: true } }); versionId = version.id
    await prisma.communityVersion.create({ data: { publicationId, version: 2, imageAssetId: asset.id, definition: { ...definition, puntos: 99 }, isGeneral: true } })
    const copy = await prisma.logro.create({ data: { teamId: team.id, nombre, descripcion, criterios: [criterio], puntos: 42, originVersionId: version.id } })
    const secret = await prisma.logro.create({ data: { teamId: team.id, nombre, descripcion, criterios: [criterio], puntos: 5, originVersionId: version.id, isSecret: true } })
    await prisma.userLogro.create({ data: { userId: player, logroId: copy.id, awardedPoints: 42 } })
    const request = await prisma.solicitudLogro.create({ data: { userId: player, logroId: copy.id, rejectionReason: nombre } })
    const proposal = await prisma.propuestaLogro.create({ data: { userId: player, teamId: team.id, nombre, descripcion, criterios: [criterio], originVersionId: version.id, logroId: copy.id, rejectionReason: nombre } })
    const draft = await prisma.achievementDraft.create({ data: { userId: admin, teamId: team.id, purpose: "DIRECT", fields: definition, originVersionId: version.id } })
    const season = await prisma.season.create({ data: { teamId: team.id, name: "Cerrada", status: "ACTIVE", startsAt: new Date("2025-01-01"), endsAt: new Date("2025-12-31") } })
    const base = `/equipos/${team.slug}`
    assert.equal((await call(`${base}/admin/temporadas/${season.id}/cerrar`, admin, "POST")).status, 200)
    for (const field of ["NOMBRE", "DESCRIPCION", "CRITERIOS"] as const) await prisma.communityContentBlock.create({ data: { versionId: version.id, field, actorId: admin, contentHash: communityContentHash(field, definition) } })
    const hidden = await call(`${base}/logros/${secret.id}`, player)
    assert.deepEqual(hidden.body, { id: secret.id, isSecret: true, isHidden: true })
    for (const [path, actor] of [
      [`${base}/logros`, player], [`${base}/logros/${copy.id}`, player], [`${base}/dashboard`, player], [`${base}/temporadas/${season.id}/ranking`, player],
      [`${base}/solicitudes`, player], [`${base}/admin/solicitudes`, admin], [`${base}/admin/solicitudes/${request.id}`, admin],
      [`${base}/propuestas`, player], [`${base}/propuestas/${proposal.id}`, player], [`${base}/admin/propuestas`, admin], [`${base}/admin/propuestas/${proposal.id}`, admin],
      [`${base}/borradores`, admin], [`${base}/borradores/${draft.id}`, admin], ["/borradores", admin],
    ] as const) {
      const response = await call(path, actor)
      assert.equal(response.status, 200, path)
      const serialized = JSON.stringify(response.body)
      for (const blocked of [nombre, descripcion, criterio]) assert.equal(serialized.includes(blocked), false, path)
    }
    const changed = await prisma.logro.update({ where: { id: copy.id }, data: { nombre: "Título propio" } })
    const visible = await call(`${base}/logros/${copy.id}`, player)
    assert.equal(visible.body.nombre, changed.nombre)
    assert.ok(!visible.body.moderatedFields.includes("NOMBRE"))
    assert.equal(JSON.stringify((await call(`${base}/temporadas/${season.id}/ranking`, player)).body).includes(nombre), false)
    const edited = await call(`${base}/borradores/${draft.id}`, admin, "PATCH", { version: draft.version, fields: definition })
    assert.equal(edited.status, 200); assert.equal(JSON.stringify(edited.body).includes(nombre), false)
    assert.equal(edited.body.hasCommunitySource, true); assert.equal(edited.body.sourceConfiguration.puntos, 42)
    const sourceProposal = await call(`${base}/admin/propuestas/${proposal.id}`, admin)
    assert.equal(sourceProposal.body.hasCommunitySource, true); assert.equal(sourceProposal.body.sourceConfiguration.puntos, 42)
    await prisma.communityVersion.update({ where: { id: version.id }, data: { definition: {} } })
    const invalidSource = await call(`${base}/borradores/${draft.id}`, admin)
    assert.equal(invalidSource.body.hasCommunitySource, true); assert.equal(invalidSource.body.sourceConfiguration, null)
  } finally {
    if (versionId !== undefined) await prisma.communityContentBlock.deleteMany({ where: { versionId } })
    await prisma.achievementDraft.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.solicitudLogro.deleteMany({ where: { logro: { teamId: { in: teamIds } } } })
    await prisma.propuestaLogro.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.userLogro.deleteMany({ where: { logro: { teamId: { in: teamIds } } } })
    await prisma.seasonRankingRevision.deleteMany({ where: { season: { teamId: { in: teamIds } } } })
    await prisma.season.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.logro.deleteMany({ where: { teamId: { in: teamIds.slice(1) } } })
    if (publicationId !== undefined) await prisma.communityVersion.deleteMany({ where: { publicationId } })
    if (publicationId !== undefined) await prisma.communityPublication.delete({ where: { id: publicationId } })
    await prisma.logro.deleteMany({ where: { teamId: { in: teamIds } } })
    if (assetId) await prisma.mediaAsset.delete({ where: { id: assetId } })
    if (jobId) await prisma.mediaJob.delete({ where: { id: jobId } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
