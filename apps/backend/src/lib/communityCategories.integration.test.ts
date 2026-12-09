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
import teamsRouter from "../routes/teams"
import prisma from "./prisma"
import { validateClassification } from "./communityPublications"

// 📚 Esta prueba usa PostgreSQL y los routers reales para demostrar que la migración persistió
// 📚 el catálogo, la validación usada al publicar y los filtros sin listas duplicadas en frontend.
test("categorías editoriales nuevas persisten y filtran publicaciones reales", { skip: process.env.COMMUNITY_CATEGORIES_TEST !== "1", timeout: 90_000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.equal(database.hostname, "127.0.0.1")
  assert.equal(database.port, "5432")
  assert.match(database.pathname, /^\/communityqa_[a-f0-9]+$/, "base aislada obligatoria")
  const run = randomUUID().replace(/-/g, "")
  const userIds: number[] = [], teamIds: number[] = [], logroIds: number[] = [], publicationIds: number[] = [], versionIds: number[] = []
  let jobId = "", assetId = ""
  const app = express()
  app.use(express.json(), cookieParser())
  app.use("/equipos", teamsRouter)
  app.use(createCommunityDiscoveryRouter({ db: prisma }))
  app.use(errorHandler)
  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const call = async (path: string, userId: number) => {
    const response = await fetch("http://127.0.0.1:" + address.port + path, {
      headers: { Cookie: "auth_token=" + jwt.sign({ userId }, JWT_SECRET) },
    })
    return { status: response.status, body: await response.json() as any }
  }
  try {
    const user = await prisma.user.create({ data: { email: run + "@example.invalid", password: "test", ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } })
    userIds.push(user.id)
    const team = await prisma.team.create({ data: { slug: "categories-" + run, nombre: "Prueba categorías", miembros: { create: { userId: user.id, role: "TEAM_ADMIN" } } } })
    teamIds.push(team.id)
    const catalog = await call("/equipos/catalogos", user.id)
    assert.equal(catalog.status, 200)
    assert.equal(catalog.body.categorias.length, 8)
    assert.deepEqual(catalog.body.categorias.filter((x: { id: string }) => ["equipo", "tecnica", "esfuerzo", "competicion", "constancia"].includes(x.id)).map((x: { id: string }) => x.id).sort(), ["competicion", "constancia", "equipo", "esfuerzo", "tecnica"])
    assert.deepEqual(catalog.body.categorias.filter((x: { id: string }) => ["comunidad", "crecimiento-equipo", "participacion"].includes(x.id)).map((x: { id: string }) => x.id).sort(), ["comunidad", "crecimiento-equipo", "participacion"])
    const sport = await prisma.communitySport.findUniqueOrThrow({ where: { id: "ultimate" } })
    for (const categoryId of ["comunidad", "crecimiento-equipo", "participacion"]) {
      await prisma.$transaction(tx => validateClassification(tx, { isGeneral: false, sportIds: [sport.id], categoryIds: [categoryId] }))
    }
    const job = await prisma.mediaJob.create({ data: { ownerId: user.id, teamId: team.id, resourceKey: "categories-" + run, status: "SUCCEEDED", completedAt: new Date() } })
    jobId = job.id
    const asset = await prisma.mediaAsset.create({ data: { jobId, teamId: team.id, state: "READY", variants: [] } })
    assetId = asset.id
    const entries = [
      { categoryId: "comunidad", isGeneral: false },
      { categoryId: "participacion", isGeneral: true },
      { categoryId: "tecnica", isGeneral: false },
      { categoryId: "crecimiento-equipo", isGeneral: false },
    ]
    for (const [index, entry] of entries.entries()) {
      const logro = await prisma.logro.create({ data: { teamId: team.id, nombre: "Categoría " + run + " " + index, puntos: 10, criterios: ["prueba"] } })
      logroIds.push(logro.id)
      const publication = await prisma.communityPublication.create({ data: { logroId: logro.id } })
      publicationIds.push(publication.id)
      const version = await prisma.communityVersion.create({
        data: {
          publicationId: publication.id,
          version: 1,
          imageAssetId: asset.id,
          isGeneral: entry.isGeneral,
          definition: { nombre: logro.nombre, descripcion: null, criterios: ["prueba"], puntos: 10, scope: "PERMANENT", isSecret: false, kind: "STANDARD", targetValue: null, levels: null },
          sports: entry.isGeneral ? undefined : { create: [{ sportId: sport.id }] },
          categories: { create: [{ categoryId: entry.categoryId }] },
        },
      })
      versionIds.push(version.id)
    }
    const category = await call("/comunidad?category=comunidad&q=" + run, user.id)
    assert.equal(category.status, 200)
    assert.deepEqual(category.body.items.map((item: { id: number }) => item.id), [publicationIds[0]])
    const sportResults = await call("/comunidad?sport=ultimate&q=" + run, user.id)
    assert.equal(sportResults.status, 200)
    assert.deepEqual(sportResults.body.items.map((item: { id: number }) => item.id).sort(), [...publicationIds].sort())
    const combined = await call("/comunidad?category=comunidad&category=participacion&q=" + run, user.id)
    assert.equal(combined.status, 200)
    assert.deepEqual(combined.body.items.map((item: { id: number }) => item.id).sort(), [publicationIds[0], publicationIds[1]].sort())
    const growth = await call("/comunidad?category=crecimiento-equipo&q=" + run, user.id)
    assert.equal(growth.status, 200)
    assert.deepEqual(growth.body.items.map((item: { id: number }) => item.id), [publicationIds[3]])
    const crossFilter = await call("/comunidad?sport=ultimate&category=comunidad&category=participacion&category=crecimiento-equipo&q=" + run, user.id)
    assert.equal(crossFilter.status, 200)
    assert.deepEqual(crossFilter.body.items.map((item: { id: number }) => item.id).sort(), [publicationIds[0], publicationIds[1], publicationIds[3]].sort())
    assert.equal((await call("/comunidad?category=comunidad&category=participacion&category=tecnica&category=equipo&category=constancia&q=" + run, user.id)).status, 200)
    assert.equal((await call("/comunidad?category=comunidad&category=participacion&category=tecnica&category=equipo&category=constancia&category=esfuerzo&q=" + run, user.id)).status, 400)
    assert.equal(await prisma.communityVersionCategory.count({ where: { versionId: { in: versionIds }, categoryId: { in: ["comunidad", "participacion", "crecimiento-equipo"] } } }), 3)
  } finally {
    await prisma.communityVersionCategory.deleteMany({ where: { versionId: { in: versionIds } } })
    await prisma.communityVersionSport.deleteMany({ where: { versionId: { in: versionIds } } })
    await prisma.communityVersion.deleteMany({ where: { id: { in: versionIds } } })
    await prisma.communityPublication.deleteMany({ where: { id: { in: publicationIds } } })
    await prisma.logro.deleteMany({ where: { id: { in: logroIds } } })
    if (assetId) await prisma.mediaAsset.delete({ where: { id: assetId } })
    if (jobId) await prisma.mediaJob.delete({ where: { id: jobId } })
    await prisma.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await prisma.$disconnect()
  }
})
