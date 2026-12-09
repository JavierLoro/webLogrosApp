import { Prisma } from "@prisma/client"
import prisma from "./prisma"
import { progressState, type ProgressStatus } from "./achievementProgressState"
import { statisticsReady } from "./statisticsAvailability"

type StatisticLink = { statisticId: number; name: string; mode: "THRESHOLD" | "MAXIMUM"; threshold: string | null; sourceValue: string | null; provisional: boolean }

// 📚 El progreso visible usa la fuente exacta del vínculo, no un contador entero que podría haber quedado atrasado.
export function linkedStatisticProgress<T extends { currentValue: number; targetValue: number; status: ProgressStatus }>(progress: T, link: { sourceValue: string | null; threshold: string | null; mode: string } | undefined): T {
  if (!link) return progress
  const currentValue = Number(link.sourceValue ?? 0)
  const targetValue = link.mode === "THRESHOLD" && link.threshold !== null ? Number(link.threshold) : progress.targetValue
  return { ...progress, currentValue, targetValue, status: progressState(currentValue, targetValue, progress.status === "AWARDED") }
}

// 📚 El DTO muestra la fuente decimal exacta, aunque el contador manual legado solo admita enteros.
export async function statisticLinksForPlayer(teamId: number, userId: number, seasonId: number | null, db: Prisma.TransactionClient = prisma): Promise<Map<number, StatisticLink>> {
  if (!await statisticsReady(db)) return new Map()
  const [links, member, season] = await Promise.all([
    db.achievementStatisticLink.findMany({ where: { teamId }, include: { statistic: true, logro: { select: { scope: true } } } }),
    db.teamMembership.findUnique({ where: { userId_teamId: { userId, teamId } }, select: { id: true } }),
    seasonId === null ? null : db.season.findFirst({ where: { id: seasonId, teamId }, select: { status: true } }),
  ])
  const values = member && links.length ? await db.teamStatisticValue.findMany({ where: { teamId, membershipId: member.id, statisticId: { in: links.map(row => row.statisticId) }, season: { status: { in: ["ACTIVE", "CLOSED"] } } } }) : []
  return new Map(links.map(link => {
    const rows = values.filter(row => row.statisticId === link.statisticId && (link.logro.scope === "PERMANENT" || row.seasonId === seasonId))
    return [link.logroId, { statisticId: link.statisticId, name: link.statistic.name, mode: link.mode,
      threshold: link.threshold?.toString() ?? null,
      sourceValue: rows.length && !(link.logro.scope === "PERMANENT" && season?.status === "CLOSED") ? rows.reduce((sum, row) => sum.add(row.value), new Prisma.Decimal(0)).toString() : null,
      provisional: link.mode === "MAXIMUM" && season?.status === "ACTIVE" }]
  }))
}
