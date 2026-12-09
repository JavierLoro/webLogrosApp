import type { Prisma } from "@prisma/client"
import prisma from "./prisma"
import { publicName } from "./teamRead"

const weekMilliseconds = 7 * 86400000
const mondayEpoch = Date.UTC(1970, 0, 5)
const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" })

// 📚 Agrupar por fecha local evita semanas de 167/169 horas durante el cambio de horario.
export function participationWeek(now: Date) {
  const parts = localDate.formatToParts(now)
  const part = (type: string) => Number(parts.find(value => value.type === type)!.value)
  return Math.floor((Date.UTC(part("year"), part("month") - 1, part("day")) - mondayEpoch) / weekMilliseconds)
}

export function weekLabel(week: number) { return new Date(mondayEpoch + week * weekMilliseconds).toISOString().slice(0, 10) }

// 📚 El HMR puede llegar antes de la migración aditiva; no romper consultas ni envíos anteriores.
export async function participationReady(db: Prisma.TransactionClient = prisma) {
  const [row] = await db.$queryRaw<Array<{ ready: boolean }>>`SELECT to_regclass('public."TeamParticipation"') IS NOT NULL AS ready`
  return row.ready
}

// 📚 INSERT…ON CONFLICT hace la semana idempotente incluso con dos pestañas; no acepta fecha/usuario del cliente.
export async function recordParticipation(db: Prisma.TransactionClient, teamId: number, userId: number, now = new Date()) {
  if (!await participationReady(db)) return
  const week = participationWeek(now)
  await db.$executeRaw`INSERT INTO "TeamParticipation" ("membershipId", "lastWeek", "current", "best")
    SELECT "id", ${week}, 1, 1 FROM "TeamMembership" WHERE "teamId" = ${teamId} AND "userId" = ${userId} AND "archivedAt" IS NULL
    ON CONFLICT ("membershipId") DO UPDATE SET
      "current" = CASE WHEN "TeamParticipation"."lastWeek" = EXCLUDED."lastWeek" - 1 THEN "TeamParticipation"."current" + 1 ELSE 1 END,
      "best" = GREATEST("TeamParticipation"."best", CASE WHEN "TeamParticipation"."lastWeek" = EXCLUDED."lastWeek" - 1 THEN "TeamParticipation"."current" + 1 ELSE 1 END),
      "lastWeek" = EXCLUDED."lastWeek"
    WHERE "TeamParticipation"."lastWeek" < EXCLUDED."lastWeek"`
}

// 📚 Una semana abierta mantiene la racha anterior; cambiar temporada no altera esta constancia global del equipo.
export async function readParticipation(teamId: number, now = new Date()) {
  if (!await participationReady()) return { available: false, players: [] as Array<{ id: number; displayName: string; current: number; best: number }> }
  const rows = await prisma.$queryRaw<Array<{ id: number; lastWeek: number; current: number; best: number }>>`
    SELECT m."userId" AS id, p."lastWeek", p."current", p."best" FROM "TeamParticipation" p
    JOIN "TeamMembership" m ON m.id = p."membershipId" WHERE m."teamId" = ${teamId}`
  const week = participationWeek(now)
  const members = await prisma.teamMembership.findMany({ where: { teamId }, select: { userId: true, displayName: true, showSecondSurname: true, team: { select: { identityDisplayMode: true } }, user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } } } })
  const values = new Map(rows.map(row => [row.id, row]))
  return { available: true, players: members.map(member => {
    const row = values.get(member.userId)
    return { id: member.userId, displayName: publicName({ ...member, mode: member.team.identityDisplayMode }), current: row && row.lastWeek >= week - 1 ? row.current : 0, best: row?.best ?? 0 }
  }) }
}
