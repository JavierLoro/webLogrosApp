import { Prisma, PrismaClient } from "@prisma/client"
import prisma from "./prisma"
import { readTeam } from "./teamRead"

// 📚 El baseline fija lo que se veía al actualizar, sin afirmar que sea el resultado original del cierre.
export async function prepareLegacyClosedRankings(db: PrismaClient = prisma) {
  const seasons = await db.season.findMany({ where: { status: "CLOSED", rankingSnapshot: { equals: Prisma.DbNull } }, orderBy: { id: "asc" }, select: { id: true, teamId: true } })
  for (const season of seasons) await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Season" WHERE "id" = ${season.id} AND "teamId" = ${season.teamId} FOR UPDATE`
    const current = await tx.season.findFirst({ where: { id: season.id, teamId: season.teamId, status: "CLOSED" } })
    if (!current || current.rankingSnapshot || await tx.seasonRankingRevision.findFirst({ where: { seasonId: season.id } })) return
    const ranking = await readTeam(season.teamId, season.id, tx, true)
    if (!ranking) throw new Error("Temporada histórica no disponible")
    const snapshot = { players: ranking.players, totals: ranking.totals, awardIds: ranking.awardIds, awardPoints: ranking.awardPoints, activeMemberIds: ranking.activeMemberIds, baseline: "LEGACY_VISIBLE_AT_UPGRADE", capturedAt: new Date().toISOString() }
    await tx.seasonRankingRevision.create({ data: { seasonId: season.id, revision: 0, snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue } })
  })
}
