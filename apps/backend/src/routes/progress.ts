import express from "express"
import prisma from "../lib/prisma"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { requireTeamAdmin, requireTeamMember } from "../middleware/teamAccess"
import { readAchievementProgress, applyProgressDelta } from "../lib/achievementProgress"
import { validate } from "../middleware/validate"
import { progressDeltaSchema, achievementControlSchema } from "../schemas/logros"
import { controlAchievement } from "../lib/achievementControl"
import { activeLevelGrants } from "../lib/levelPoints"
import { routeCredit } from "../lib/achievementRoute"
import { publicName } from "../lib/teamRead"
import { isAchievementHidden, revealedAchievementIds } from "../lib/achievementVisibility"

const router = express.Router({ mergeParams: true })

// 📚 La selección histórica parte de relaciones de este equipo, nunca de una búsqueda global de cuentas.
router.get("/logros/:id/control-jugadores", authMiddleware, requireTeamAdmin, async (req, res) => {
  const logroId = positiveId(req.params.id)
  const teamId = req.team!.id
  const logro = await prisma.logro.findFirst({ where: { id: logroId, teamId }, select: { id: true } })
  if (!logro) throw new AppError(404, "Logro no encontrado")
  const [members, routes, awards, seasons] = await Promise.all([
    prisma.teamMembership.findMany({ where: { teamId }, include: { user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } } } }),
    prisma.achievementRoute.findMany({ where: { logroId }, select: { userId: true }, distinct: ["userId"] }),
    prisma.userLogro.findMany({ where: { logroId }, select: { userId: true }, distinct: ["userId"] }),
    prisma.season.findMany({ where: { teamId, status: "CLOSED" }, orderBy: { startsAt: "desc" }, select: { rankingSnapshot: true, revisions: { orderBy: { revision: "desc" }, select: { snapshot: true } } } }),
  ])
  const rows = members.map(member => {
    const fullName = [member.user.firstName, member.user.firstSurname, member.user.secondSurname].filter(Boolean).join(" ")
    return { id: member.userId, displayName: publicName({ displayName: member.displayName, user: member.user, mode: req.team!.identityDisplayMode, showSecondSurname: member.showSecondSurname }), historical: false, archived: member.archivedAt !== null, ...(fullName ? { fullName } : {}) }
  })
  const known = new Set(rows.map(row => row.id))
  const aliases = new Map<number, string>()
  for (const season of seasons) for (const snapshot of [...season.revisions.map(revision => revision.snapshot), season.rankingSnapshot]) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) continue
    const players = (snapshot as { players?: unknown }).players
    if (!Array.isArray(players)) continue
    for (const player of players) if (player && typeof player.id === "number" && typeof player.displayName === "string" && !aliases.has(player.id)) aliases.set(player.id, player.displayName)
  }
  for (const id of new Set([...routes, ...awards].map(row => row.userId))) {
    if (!known.has(id)) rows.push({ id, displayName: aliases.get(id) ?? `Miembro ${id}`, historical: true, archived: false })
  }
  res.setHeader("Cache-Control", "no-store")
  res.json(rows.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id - b.id))
})

// 📚 Tanto params como query son entrada no fiable: no aceptamos arrays, exponentes ni IDs fuera de PostgreSQL Int.
function positiveId(value: unknown) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new AppError(400, "ID no válido")
  const id = Number(value)
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new AppError(400, "ID no válido")
  return id
}

router.get("/logros/:id/progreso", authMiddleware, requireTeamMember, async (req, res) => {
  const logroId = positiveId(req.params.id)
  const userId = req.query.userId === undefined ? req.userId! : positiveId(req.query.userId)
  const seasonId = req.query.seasonId === undefined ? undefined : req.query.seasonId === "permanent" ? null : positiveId(req.query.seasonId)
  const admin = req.teamMembership!.role === "TEAM_ADMIN"
  if (userId !== req.userId && !admin) throw new AppError(403, "Solo puedes consultar tu propio progreso")
  const logro = await prisma.logro.findFirst({ where: { id: logroId, teamId: req.team!.id } })
  if (!logro) throw new AppError(404, "Logro no encontrado")
  // 📚 Censuramos antes de leer el contador: ni el objetivo ni el estado revelan criterios secretos.
  if (isAchievementHidden(logro, await revealedAchievementIds(req.team!.id), admin)) {
    res.json({ isHidden: true })
    return
  }
  res.json(await readAchievementProgress(req.team!.id, logroId, userId, seasonId))
})

// 📚 La lista solo revela recorridos propios, salvo al administrador del mismo equipo.
router.get("/logros/:id/recorridos", authMiddleware, requireTeamMember, async (req, res) => {
  const logroId = positiveId(req.params.id)
  const userId = req.query.userId === undefined ? req.userId! : positiveId(req.query.userId)
  const admin = req.teamMembership!.role === "TEAM_ADMIN"
  if (userId !== req.userId && !admin) throw new AppError(403, "Solo puedes consultar tus propios recorridos")
  const [logro, member] = await Promise.all([
    prisma.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, ...(admin ? {} : { retiredAt: null }) } }),
    prisma.teamMembership.findFirst({ where: { userId, teamId: req.team!.id, archivedAt: null } }),
  ])
  if (!logro || (!member && !admin)) throw new AppError(404, "Jugador o logro no encontrado")
  if (isAchievementHidden(logro, await revealedAchievementIds(req.team!.id), admin)) throw new AppError(404, "Logro no encontrado")
  const routes = await prisma.achievementRoute.findMany({ where: { logroId, userId }, include: { season: { select: { id: true, name: true, status: true } }, events: { where: { action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } } }, orderBy: { generation: "desc" } })
  if (!member && routes.length === 0) throw new AppError(404, "Jugador o logro no encontrado")
  res.json(await Promise.all(routes.map(async route => {
    const grants = activeLevelGrants(route.events)
    return { id: route.id, scope: route.scope, season: route.season, generation: route.generation, currentValue: route.currentValue, endedAt: route.endedAt, version: route.version, level: grants[grants.length - 1]?.level ?? null, effectivePoints: await routeCredit(prisma, route.id) }
  })))
})

router.patch("/logros/:id/progreso", authMiddleware, requireTeamAdmin, validate(progressDeltaSchema), async (req, res) => {
  res.json(await applyProgressDelta(req.team!.id, positiveId(req.params.id), req.body.userId, req.body.delta, req.userId!, req.body.reason))
})

router.post("/logros/:id/control", authMiddleware, requireTeamAdmin, validate(achievementControlSchema), async (req, res) => {
  res.json(await controlAchievement(req.team!.id, positiveId(req.params.id), req.userId!, req.body))
})

export default router
