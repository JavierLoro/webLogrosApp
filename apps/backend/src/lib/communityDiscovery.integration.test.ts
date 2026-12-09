import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { test } from "node:test"
import express from "express"
import cookieParser from "cookie-parser"
import jwt from "jsonwebtoken"
import { DATABASE_URL, JWT_SECRET } from "../config/env"
import { errorHandler } from "../middleware/errorHandler"
import { createCommunityDiscoveryRouter } from "../routes/communityDiscovery"
import { createCommunityModerationRouter } from "../routes/communityModeration"
import prisma from "./prisma"
import { blockedInheritedText } from "./communityContent"

// 📚 HTTP real comprueba que sesión, edad y Origin se aplican antes de escribir.
test("descubrimiento y votos protegen sus fronteras HTTP", { skip: process.env.COMMUNITY_DISCOVERY_TEST !== "1", timeout: 90000 }, async () => {
  const url = new URL(DATABASE_URL)
  assert.match(url.pathname, /^\/communityqa_[a-f0-9]+$/, "base aislada obligatoria")
  assert.ok(["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname), "solo loopback")
  const app = express()
  app.use(cookieParser(), createCommunityDiscoveryRouter({ db: prisma }), errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const run = randomUUID()
  const eligible = await prisma.user.create({ data: { email: `${run}@example.invalid`, password: "test", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
  const pending = await prisma.user.create({ data: { email: `${run}-pending@example.invalid`, password: "test" } })
  const call = (path: string, userId?: number, method = "GET", origin?: string) => fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { ...(userId ? { Cookie: `auth_token=${jwt.sign({ userId }, JWT_SECRET)}` } : {}), ...(origin ? { Origin: origin } : {}) } })
  try {
    assert.equal((await call("/comunidad")).status, 401)
    assert.equal((await call("/comunidad", pending.id)).status, 403)
    assert.equal((await call("/comunidad?limit=51", eligible.id)).status, 400)
    assert.equal((await call("/comunidad?kind=OTHER", eligible.id)).status, 400)
    assert.equal((await call("/comunidad?kind=STANDARD&kind=LEVELLED", eligible.id)).status, 400)
    assert.equal((await call("/comunidad?sport=no-existe", eligible.id)).status, 400)
    assert.equal((await call("/comunidad?team=no-pertenece", eligible.id)).status, 403)
    assert.equal((await call("/comunidad/1/positivo", eligible.id, "PUT")).status, 403)
    assert.equal((await call("/comunidad/2147483647/positivo", eligible.id, "PUT", "http://localhost:3000")).status, 404)
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [eligible.id, pending.id] } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})

// 📚 Las fechas sintéticas separan actividad reciente del histórico y prueban que la cuenta no cambia al alternar.
test("orden, filtros, paginación y privacidad con publicaciones reales", { skip: process.env.COMMUNITY_DISCOVERY_TEST !== "1", timeout: 90000 }, async () => {
  const url = new URL(DATABASE_URL)
  assert.match(url.pathname, /^\/communityqa_[a-f0-9]+$/)
  assert.ok(["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname))
  const run = randomUUID().replace(/-/g, ""), teamIds: number[] = [], userIds: number[] = [], publicationIds: number[] = [], logroIds: number[] = []
  const sports = [`s${run}a`, `s${run}b`], categories = [`c${run}a`, `c${run}b`]
  const app = express(); app.use(express.json(), cookieParser(), createCommunityModerationRouter({ db: prisma, getRuntime: () => null }), createCommunityDiscoveryRouter({ db: prisma }), errorHandler)
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const call = async (path: string, userId: number, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { Cookie: `auth_token=${jwt.sign({ userId }, JWT_SECRET)}`, Origin: "http://localhost:3000", "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, body: response.status === 204 ? null : await response.json() as any }
  }
  let assetId = "", jobId = ""
  try {
    const users = await Promise.all([0, 1, 2].map(i => prisma.user.create({ data: { email: `${run}-${i}@example.invalid`, password: "test", globalAlias: `Alias ${i}`, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })))
    userIds.push(...users.map(u => u.id))
    const teams = await Promise.all([0, 1, 2].map(i => prisma.team.create({ data: { slug: `${run}-${i}`, nombre: `Equipo ${i}` } })))
    teamIds.push(...teams.map(t => t.id))
    await prisma.teamMembership.create({ data: { teamId: teams[1].id, userId: users[0].id, role: "TEAM_ADMIN" } })
    await prisma.user.update({ where: { id: users[2].id }, data: { isSuperAdmin: true } })
    await prisma.communitySport.createMany({ data: sports.map(id => ({ id, nombre: id })) })
    await prisma.communityCategory.createMany({ data: categories.map(id => ({ id, nombre: id })) })
    const job = await prisma.mediaJob.create({ data: { ownerId: users[0].id, teamId: teams[0].id, resourceKey: `test-${run}`, status: "SUCCEEDED", completedAt: new Date() } }); jobId = job.id
    const asset = await prisma.mediaAsset.create({ data: { jobId, teamId: teams[0].id, state: "READY", variants: [] } }); assetId = asset.id
    const created = new Date(Date.now() - 15 * 86400000)
    for (let i = 0; i < 3; i++) {
      const logro = await prisma.logro.create({ data: { teamId: teams[0].id, authorUserId: users[1].id, nombre: `Prueba ${i}`, puntos: 10, criterios: ["cumplir"] } }); logroIds.push(logro.id)
      const pub = await prisma.communityPublication.create({ data: { logroId: logro.id, signatureOptIn: true, createdAt: new Date(created.getTime() + i * 1000) } }); publicationIds.push(pub.id)
      await prisma.communityVersion.create({ data: { publicationId: pub.id, version: 1, imageAssetId: asset.id, isGeneral: i === 0, definition: { nombre: `Prueba ${run} ${i}`, descripcion: "Texto sintético", criterios: ["cumplir"], puntos: 10, scope: "PERMANENT", isSecret: false, kind: "STANDARD", targetValue: null, levels: null }, sports: { create: i === 0 ? [] : [{ sportId: sports[i - 1] }] }, categories: { create: [{ categoryId: categories[i === 2 ? 1 : 0] }] } } })
    }
    const recent = new Date(Date.now() - 7 * 86400000 + 60000), old = new Date(Date.now() - 7 * 86400000 - 60000)
    await prisma.communityAdoption.createMany({ data: [{ publicationId: publicationIds[0], teamId: teams[1].id, firstAdoptedAt: recent }, { publicationId: publicationIds[1], teamId: teams[1].id, firstAdoptedAt: old }, { publicationId: publicationIds[1], teamId: teams[2].id, firstAdoptedAt: old }] })
    await prisma.communityVote.createMany({ data: [{ publicationId: publicationIds[0], userId: users[1].id, firstVotedAt: recent }, { publicationId: publicationIds[1], userId: users[1].id, firstVotedAt: old }, { publicationId: publicationIds[2], userId: users[2].id, firstVotedAt: recent }] })
    const ids = async (query: string) => (await call(`/comunidad?q=${run}&${query}`, users[0].id)).body.items.map((item: any) => item.id)
    assert.deepEqual(await ids("order=relevant"), [publicationIds[0], publicationIds[2], publicationIds[1]])
    assert.deepEqual(await ids("order=popular"), [publicationIds[1], publicationIds[0], publicationIds[2]])
    assert.deepEqual(await ids("order=recent"), [...publicationIds].reverse())
    assert.deepEqual(await ids(`sport=${sports[0]}`), [publicationIds[0], publicationIds[1]])
    assert.deepEqual(await ids("sport=general"), [publicationIds[0]])
    assert.deepEqual(await ids(`category=${categories[1]}`), [publicationIds[2]])
    assert.deepEqual((await call(`/comunidad?q=${encodeURIComponent(teams[0].nombre)}`, users[0].id)).body.items.map((item: any) => item.id), [publicationIds[0], publicationIds[2], publicationIds[1]])
    assert.deepEqual((await call(`/comunidad?q=${encodeURIComponent(categories[1])}`, users[0].id)).body.items.map((item: any) => item.id), [publicationIds[2]])
    assert.deepEqual((await call(`/comunidad?q=${encodeURIComponent("QUIPO 0")}`, users[0].id)).body.items.map((item: any) => item.id), [publicationIds[0], publicationIds[2], publicationIds[1]])
    const page = await call(`/comunidad?q=${run}&order=recent&limit=1&offset=1`, users[0].id)
    assert.equal(page.body.total, 3); assert.deepEqual(page.body.items.map((x: any) => x.id), [publicationIds[1]])
    assert.deepEqual(page.body.categoryCounts, [{ id: categories[0], count: 2 }, { id: categories[1], count: 1 }])
    const facets = await call(`/comunidad?q=${run}&kind=STANDARD&sport=${sports[0]}&category=${categories[1]}&limit=1`, users[0].id)
    assert.equal(facets.body.total, 0)
    assert.deepEqual(facets.body.categoryCounts, [{ id: categories[0], count: 2 }])
    assert.deepEqual((await call(`/comunidad?q=${run}&kind=PROGRESSIVE`, users[0].id)).body.categoryCounts, [])
    assert.deepEqual(page.body.featuredTeams, [{ team: { nombre: teams[0].nombre, slug: teams[0].slug }, positiveCount: 3, adoptionCount: 3, publicationCount: 3 }])
    assert.deepEqual(facets.body.featuredTeams, page.body.featuredTeams)
    const scoped = await call(`/comunidad?q=${run}&team=${teams[1].slug}`, users[0].id)
    assert.equal(scoped.status, 200); assert.ok(scoped.body.items.every((x: any) => "ownCopy" in x))
    assert.equal((await call(`/comunidad?team=${teams[2].slug}`, users[0].id)).status, 403)
    const publicBody = JSON.stringify(scoped.body)
    assert.ok(!publicBody.includes(users[1].email) && !publicBody.includes(teams[2].slug) && !publicBody.includes("userId") && !publicBody.includes("adoptions"))
    const votePath = `/comunidad/${publicationIds[0]}/positivo`
    assert.equal((await call(votePath, users[0].id, "PUT")).status, 204)
    const first = await prisma.communityVote.findUniqueOrThrow({ where: { publicationId_userId: { publicationId: publicationIds[0], userId: users[0].id } } })
    assert.equal((await call(votePath, users[0].id, "DELETE")).status, 204)
    assert.equal((await call(votePath, users[0].id, "DELETE")).status, 204)
    assert.equal((await call(votePath, users[0].id, "PUT")).status, 204)
    const after = await prisma.communityVote.findUniqueOrThrow({ where: { publicationId_userId: { publicationId: publicationIds[0], userId: users[0].id } } })
    assert.equal(after.firstVotedAt.getTime(), first.firstVotedAt.getTime()); assert.equal(after.active, true)
    const voted = (await call(`/comunidad?q=${run}`, users[0].id)).body.items.find((x: any) => x.id === publicationIds[0])
    assert.equal(voted.positiveByMe, true); assert.equal(voted.positiveCount, 2); assert.equal(voted.adoptionCount, 1)

    const sourceVersion = await prisma.communityVersion.findFirstOrThrow({ where: { publicationId: publicationIds[0] } })
    await prisma.communityPublication.update({ where: { id: publicationIds[2] }, data: { variationOfVersionId: sourceVersion.id } })
    await prisma.communityPublication.update({ where: { id: publicationIds[1] }, data: { variationOfVersionId: sourceVersion.id } })
    await prisma.communityVersion.create({ data: { publicationId: publicationIds[1], version: 2, imageAssetId: asset.id, isGeneral: false, definition: sourceVersion.definition as any, sports: { create: [{ sportId: sports[0] }] }, categories: { create: [{ categoryId: categories[1] }] } } })
    await prisma.communityVersion.create({ data: { publicationId: publicationIds[2], version: 2, imageAssetId: asset.id, isGeneral: false, definition: { ...(sourceVersion.definition as Record<string, unknown>), nombre: `Variación ${run}` } as any, sports: { create: [{ sportId: sports[1] }] }, categories: { create: [{ categoryId: categories[0] }, { categoryId: categories[1] }] } } })
    assert.deepEqual((await call(`/comunidad?q=${encodeURIComponent(categories[1])}`, users[0].id)).body.items.map((item: any) => item.id).sort((a: number, b: number) => a - b), [publicationIds[1], publicationIds[2]].sort((a, b) => a - b))
    assert.deepEqual((await call(`/comunidad?q=${encodeURIComponent(categories[0])}`, users[0].id)).body.items.map((item: any) => item.id).sort((a: number, b: number) => a - b), [publicationIds[0], publicationIds[2]].sort((a, b) => a - b), "La categoría antigua de p1 no sobrevive al cambio de versión")
    const combined = await call(`/comunidad?q=${encodeURIComponent(categories[0])}&category=${categories[0]}&sport=${sports[1]}&kind=STANDARD`, users[0].id)
    assert.deepEqual(combined.body.items.map((item: any) => item.id), [publicationIds[0], publicationIds[2]], "General sigue incluido al filtrar deporte")
    assert.deepEqual(combined.body.categoryCounts, [{ id: categories[0], count: 2 }, { id: categories[1], count: 1 }])
    const attributed = (await call(`/comunidad?q=${run}`, users[0].id)).body.items.find((x: any) => x.id === publicationIds[2])
    assert.equal(attributed.variationOf.id, publicationIds[0])
    const adoption = await prisma.communityAdoption.findUniqueOrThrow({ where: { publicationId_teamId: { publicationId: publicationIds[0], teamId: teams[1].id } } })
    const copy = await prisma.logro.create({ data: { teamId: teams[1].id, nombre: `Prueba ${run} 0`, descripcion: "Texto distinto", puntos: 77, criterios: ["personalizado"], originVersionId: sourceVersion.id } }); logroIds.push(copy.id)
    await prisma.communityAdoptionCopy.create({ data: { adoptionId: adoption.id, versionId: sourceVersion.id, logroId: copy.id } })
    const own = (await call(`/comunidad?q=${run}&team=${teams[1].slug}`, users[0].id)).body.items.find((x: any) => x.id === publicationIds[0])
    assert.deepEqual(own.ownCopy, { logroId: copy.id })
    const report = await call(`/comunidad/${publicationIds[0]}/denuncias`, users[1].id, "POST", { reason: "Revisar", comment: "Contenido" })
    assert.equal(report.status, 201)
    assert.equal((await call(`/comunidad?q=${run}`, users[0].id)).body.total, 3)
    assert.equal((await call("/comunidad/moderacion", users[0].id)).status, 403)
    assert.equal((await call("/comunidad/moderacion", users[2].id)).status, 200)
    const moderationPath = `/comunidad/moderacion/denuncias/${report.body.id}`
    assert.equal((await call(moderationPath, users[0].id, "POST", { action: "withdraw", reason: "Motivo", versionId: sourceVersion.id, fields: ["NOMBRE"] })).status, 403)
    const [moderated, concurrentVote] = await Promise.all([
      call(moderationPath, users[2].id, "POST", { action: "withdraw", reason: "Motivo", versionId: sourceVersion.id, fields: ["NOMBRE"] }),
      call(`/comunidad/${publicationIds[1]}/positivo`, users[2].id, "PUT"),
    ])
    assert.equal(moderated.status, 204)
    assert.ok([204, 404].includes(concurrentVote.status))
    assert.equal((await call(`/comunidad/${publicationIds[1]}/positivo`, users[2].id, "PUT")).status, 404)
    assert.equal((await call(`/comunidad?q=${run}`, users[0].id)).body.total, 1)
    assert.equal((await call(`/comunidad?q=${encodeURIComponent(teams[0].nombre)}`, users[0].id)).body.total, 1, "Retirada no reaparece por nombre del equipo autor")
    const categoryAfterModeration = await call(`/comunidad?q=${encodeURIComponent(categories[0])}`, users[0].id)
    assert.equal(categoryAfterModeration.body.total, 1, "La retirada no reaparece por categoría")
    assert.deepEqual(categoryAfterModeration.body.items.map((item: any) => item.id), [publicationIds[2]])
    assert.deepEqual((await call(`/comunidad?q=${run}`, users[0].id)).body.featuredTeams, [{ team: { nombre: teams[0].nombre, slug: teams[0].slug }, positiveCount: 1, adoptionCount: 0, publicationCount: 1 }])
    const hiddenOrigin = (await call(`/comunidad?q=${run}`, users[0].id)).body.items.find((x: any) => x.id === publicationIds[2])
    assert.equal(hiddenOrigin.variationOf.available, false)
    assert.equal(hiddenOrigin.variationOf.nombre, "Publicación retirada")
    assert.equal(hiddenOrigin.variationOf.signature, "Alias 1")
    assert.equal("id" in hiddenOrigin.variationOf, false)
    const notices = await call(`/equipos/${teams[1].slug}/avisos-comunidad`, users[0].id)
    assert.deepEqual(notices.body[0].affectedFields, ["NOMBRE"])
    assert.deepEqual((await blockedInheritedText(prisma, [copy])).get(copy.id), ["NOMBRE"])
    assert.equal((await call(`/equipos/${teams[2].slug}/avisos-comunidad`, users[0].id)).status, 403)
    const edited = await prisma.logro.update({ where: { id: copy.id }, data: { nombre: "Nombre corregido" } })
    assert.equal((await blockedInheritedText(prisma, [edited])).has(copy.id), false)
    assert.deepEqual((await call(`/equipos/${teams[1].slug}/avisos-comunidad`, users[0].id)).body, [])
    assert.equal((await call(`/equipos/${teams[1].slug}/avisos-comunidad/${notices.body[0].id}/reconocer`, users[0].id, "POST")).status, 204)
    assert.equal((await prisma.logro.findUniqueOrThrow({ where: { id: copy.id } })).puntos, 77)
    const same = await prisma.communityVersion.create({ data: { publicationId: publicationIds[0], version: 2, imageAssetId: asset.id, isGeneral: true, definition: sourceVersion.definition as any, categories: { create: [{ categoryId: categories[0] }] } } })
    await prisma.communityPublication.update({ where: { id: publicationIds[0] }, data: { status: "PUBLISHED" } })
    assert.equal((await call(`/comunidad?q=${run}`, users[0].id)).body.total, 1)
    const corrected = await prisma.communityVersion.create({ data: { publicationId: publicationIds[0], version: 3, imageAssetId: asset.id, isGeneral: true, definition: { ...(sourceVersion.definition as Record<string, unknown>), nombre: `Corregido ${run}` } as any, categories: { create: [{ categoryId: categories[0] }] } } })
    await prisma.communityPublication.update({ where: { id: publicationIds[0] }, data: { status: "REHABILITATION_PENDING" } })
    const decision = `/comunidad/moderacion/publicaciones/${publicationIds[0]}/rehabilitacion`
    assert.equal((await call(decision, users[2].id, "POST", { versionId: same.id, approve: true, reason: "Comprobado" })).status, 409)
    assert.equal((await call(decision, users[2].id, "POST", { versionId: corrected.id, approve: true, reason: "Comprobado" })).status, 204)
    assert.equal((await call(`/comunidad?q=${run}`, users[0].id)).body.total, 2)
    assert.equal(await prisma.communityContentBlock.count({ where: { versionId: sourceVersion.id, field: "NOMBRE" } }), 1)

    // 📚 Cada empate revela el siguiente criterio; versiones y copias no crean adopciones nuevas.
    await prisma.communityPublication.updateMany({ where: { id: { in: publicationIds } }, data: { status: "WITHDRAWN" } })
    const rankedTeams = await Promise.all(["a", "b", "c", "d", "e", "f"].map(s => prisma.team.create({ data: { slug: `${run}-rank-${s}`, nombre: `Ranking ${s}` } })))
    teamIds.push(...rankedTeams.map(t => t.id))
    for (let i = 0; i < rankedTeams.length; i++) {
      for (let n = 0; n < (i === 2 ? 2 : 1); n++) {
        const logro = await prisma.logro.create({ data: { teamId: rankedTeams[i].id, nombre: `Ranking ${i}-${n}`, puntos: 10, criterios: ["cumplir"] } }); logroIds.push(logro.id)
        const pub = await prisma.communityPublication.create({ data: { logroId: logro.id } }); publicationIds.push(pub.id)
        const version = await prisma.communityVersion.create({ data: { publicationId: pub.id, version: 1, imageAssetId: asset.id, isGeneral: true, definition: sourceVersion.definition as any, categories: { create: [{ categoryId: categories[0] }, { categoryId: categories[1] }] } } })
        if (n === 0) {
          if (i < 5) await prisma.communityVote.create({ data: { publicationId: pub.id, userId: users[0].id } })
          if (i === 0) await prisma.communityVote.create({ data: { publicationId: pub.id, userId: users[1].id } })
          if (i === 5) await prisma.communityVote.create({ data: { publicationId: pub.id, userId: users[1].id, active: false } })
          if (i >= 1 && i <= 4) {
            const adoption = await prisma.communityAdoption.create({ data: { publicationId: pub.id, teamId: teams[1].id } })
            if (i === 1) {
              await prisma.communityAdoption.create({ data: { publicationId: pub.id, teamId: teams[2].id } })
              await prisma.communityAdoption.create({ data: { publicationId: pub.id, teamId: rankedTeams[i].id } })
              const next = await prisma.communityVersion.create({ data: { publicationId: pub.id, version: 2, imageAssetId: asset.id, isGeneral: true, definition: sourceVersion.definition as any, categories: { create: [{ categoryId: categories[1] }] } } })
              for (const v of [version, next]) {
                const duplicate = await prisma.logro.create({ data: { teamId: teams[1].id, nombre: `Copia ${v.version}`, puntos: 10, criterios: ["cumplir"], originVersionId: v.id } }); logroIds.push(duplicate.id)
                await prisma.communityAdoptionCopy.create({ data: { adoptionId: adoption.id, versionId: v.id, logroId: duplicate.id, retiredAt: v.id === version.id ? new Date() : null } })
              }
            }
          }
        }
      }
    }
    const ranking = (await call(`/comunidad?q=${run}&category=${categories[0]}&limit=1`, users[0].id)).body
    assert.deepEqual(ranking.featuredTeams.map((x: any) => [x.team.slug, x.positiveCount, x.adoptionCount, x.publicationCount]), [
      [rankedTeams[0].slug, 2, 0, 1], [rankedTeams[1].slug, 1, 2, 1], [rankedTeams[2].slug, 1, 1, 2],
      [rankedTeams[3].slug, 1, 1, 1], [rankedTeams[4].slug, 1, 1, 1],
    ])
    assert.deepEqual(ranking.categoryCounts, [{ id: categories[0], count: 6 }, { id: categories[1], count: 7 }])
  } finally {
    await prisma.communityCopyNotice.deleteMany({ where: { copy: { adoption: { publicationId: { in: publicationIds } } } } })
    await prisma.communityAdoptionCopy.deleteMany({ where: { adoption: { publicationId: { in: publicationIds } } } })
    await prisma.communityContentBlock.deleteMany({ where: { version: { publicationId: { in: publicationIds } } } })
    await prisma.communityReview.deleteMany({ where: { publicationId: { in: publicationIds } } })
    await prisma.communityReport.deleteMany({ where: { publicationId: { in: publicationIds } } })
    await prisma.communityVote.deleteMany({ where: { publicationId: { in: publicationIds } } })
    await prisma.communityAdoption.deleteMany({ where: { publicationId: { in: publicationIds } } })
    await prisma.communityVersionCategory.deleteMany({ where: { version: { publicationId: { in: publicationIds } } } })
    await prisma.communityVersionSport.deleteMany({ where: { version: { publicationId: { in: publicationIds } } } })
    await prisma.communityPublication.updateMany({ where: { id: { in: publicationIds } }, data: { variationOfVersionId: null } })
    await prisma.logro.updateMany({ where: { id: { in: logroIds } }, data: { originVersionId: null } })
    await prisma.communityVersion.deleteMany({ where: { publicationId: { in: publicationIds } } })
    await prisma.communityPublication.deleteMany({ where: { id: { in: publicationIds } } })
    await prisma.logro.deleteMany({ where: { id: { in: logroIds } } })
    if (assetId) await prisma.mediaAsset.delete({ where: { id: assetId } }); if (jobId) await prisma.mediaJob.delete({ where: { id: jobId } })
    await prisma.communityCategory.deleteMany({ where: { id: { in: categories } } }); await prisma.communitySport.deleteMany({ where: { id: { in: sports } } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } }); await prisma.team.deleteMany({ where: { id: { in: teamIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
