import { AppError } from "../errors/AppError"
import prisma from "./prisma"
import { readCatalog, readTeam } from "./teamRead"
import { readPlayerProfile } from "./playerProfile"

// 📚 Validación en el límite HTTP: no aceptar arrays, exponentes o IDs ambiguos como período.
export function periodQueryId(value: unknown): number | undefined {
  if (value === undefined || value === "current") return undefined
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new AppError(400, "Temporada no válida")
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw new AppError(400, "Temporada no válida")
  return id
}

// 📚 La URL elige una lectura del tenant, nunca activa la temporada ni cambia concesiones.
export async function readTeamPeriod(teamId: number, seasonId?: number) {
  if (seasonId !== undefined && (!Number.isInteger(seasonId) || seasonId < 1 || seasonId > 2147483647)) throw new AppError(400, "Temporada no válida")
  if (seasonId !== undefined) {
    const selected = await prisma.season.findFirst({ where: { id: seasonId, teamId }, select: { status: true, rankingSnapshot: true, revisions: { take: 1, select: { id: true } } } })
    if (!selected) throw new AppError(404, "Temporada no encontrada")
    if (selected.status === "PLANNED") throw new AppError(409, "La temporada aún no está disponible")
    if (selected.status === "CLOSED" && !selected.rankingSnapshot && !selected.revisions.length) throw new AppError(409, "Esta temporada no conserva un ranking histórico consultable")
  }
  const team = await readTeam(teamId, seasonId)
  if (!team) throw new AppError(404, "Temporada no encontrada")
  const players = team.players.map(player => ({ ...player, historical: !team.activeUserIds.has(player.id) }))
  if (team.season?.status !== "CLOSED") return { ...team, players }
  // 📚 Los IDs congelados incluyen recorridos terminados y miembros eliminados; no sustituirlos por el estado vivo.
  const awards = await prisma.userLogro.findMany({ where: { id: { in: team.awardIds }, logro: { teamId } },
    select: { id: true, userId: true, logroId: true, seasonId: true, fecha: true, awardedPoints: true, routeId: true }, orderBy: [{ fecha: "desc" }, { id: "desc" }] })
  const holderCounts = new Map<number, number>()
  for (const award of awards) holderCounts.set(award.logroId, (holderCounts.get(award.logroId) ?? 0) + 1)
  return { ...team, players, awards, holderCounts }
}

// 📚 Reutilizar la proyección histórica de la ficha evita inventar avances permanentes al cierre.
// El catálogo sigue mostrando definiciones visibles actuales, con resultados del período solicitado.
export async function readCatalogPeriod(teamId: number, userId: number, id?: number, admin = false, seasonId?: number) {
  if (seasonId === undefined) return readCatalog(teamId, userId, id, admin)
  const period = await readTeamPeriod(teamId, seasonId)
  if (period.season?.status !== "CLOSED") return readCatalog(teamId, userId, id, admin)
  const [catalog, profile] = await Promise.all([readCatalog(teamId, userId, id, admin), readPlayerProfile(teamId, userId, seasonId, false)])
  const own = new Map(profile.achievements.map(item => [item.id, item]))
  const earned = new Set(period.awards.filter(award => award.userId === userId).map(award => award.logroId))
  return catalog.map(item => {
    if (item.isHidden) return item
    const achievement = own.get(item.id)
    return { ...item, earnedByMe: earned.has(item.id), holdersCount: period.holderCounts.get(item.id) ?? 0,
      progress: achievement?.progress ?? null, progressAvailable: achievement?.progressAvailable ?? false,
      statisticLink: achievement?.statisticLink ?? null }
  })
}

// 📚 Filtrar solicitudes no cambia su temporada congelada: incluso una revisión tardía conserva su destino.
export async function requestPeriodWhere(teamId: number, value: unknown) {
  if (value === undefined) return {}
  const period = await readTeamPeriod(teamId, periodQueryId(value))
  return { OR: [{ seasonId: null }, ...(period.season ? [{ seasonId: period.season.id }] : [])] }
}
