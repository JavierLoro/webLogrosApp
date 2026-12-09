import express from "express"
import { periodQueryId } from "../lib/teamPeriod"
import { AppError } from "../errors/AppError"
import { authMiddleware } from "../middleware/auth"
import { requireTeamAdmin, requireTeamMember } from "../middleware/teamAccess"
import { validate } from "../middleware/validate"
import { createStatisticSchema, playerStatisticValuesSchema, statisticLinkSchema, statisticValuesSchema, updateStatisticSchema } from "../schemas/statistics"
import { createTeamStatistic, linkAchievementStatistic, listAdminStatistics, listTeamStatistics, unlinkAchievementStatistic, updatePlayerStatisticValues, updateStatisticValues, updateTeamStatistic } from "../lib/statistics"

const router = express.Router({ mergeParams: true })
function id(value: unknown) { if (typeof value !== "string" || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2147483647) throw new AppError(400, "ID no válido"); return Number(value) }
function season(req: express.Request) { if (Object.keys(req.query).some(key => key !== "seasonId")) throw new AppError(400, "Consulta no válida"); return periodQueryId(req.query.seasonId) }

router.get("/estadisticas", authMiddleware, requireTeamMember, async (req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(await listTeamStatistics(req.team!.id, season(req), undefined, req.teamMembership!.role === "TEAM_ADMIN")) })
router.get("/admin/estadisticas", authMiddleware, requireTeamAdmin, async (req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(await listAdminStatistics(req.team!.id)) })
router.get("/jugadores/:userId/estadisticas", authMiddleware, requireTeamMember, async (req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(await listTeamStatistics(req.team!.id, season(req), id(req.params.userId), req.teamMembership!.role === "TEAM_ADMIN")) })
router.post("/admin/estadisticas", authMiddleware, requireTeamAdmin, validate(createStatisticSchema), async (req, res) => { res.status(201).json(await createTeamStatistic(req.team!.id, req.userId!, req.body)) })
router.patch("/admin/estadisticas/:id", authMiddleware, requireTeamAdmin, validate(updateStatisticSchema), async (req, res) => { res.json(await updateTeamStatistic(req.team!.id, id(req.params.id), req.userId!, req.body)) })
router.patch("/admin/estadisticas/:id/valores", authMiddleware, requireTeamAdmin, validate(statisticValuesSchema), async (req, res) => { res.json(await updateStatisticValues(req.team!.id, id(req.params.id), req.userId!, req.body.seasonId, req.body.values)) })
router.patch("/admin/jugadores/:userId/estadisticas", authMiddleware, requireTeamAdmin, validate(playerStatisticValuesSchema), async (req, res) => {
  const userId = id(req.params.userId)
  const updated = await updatePlayerStatisticValues(req.team!.id, userId, req.userId!, req.body.seasonId, req.body.values)
  res.json({ seasonId: req.body.seasonId, userId, updated })
})
router.post("/admin/estadisticas/vinculos", authMiddleware, requireTeamAdmin, validate(statisticLinkSchema), async (req, res) => { res.status(201).json(await linkAchievementStatistic(req.team!.id, req.userId!, req.body)) })
router.delete("/admin/estadisticas/vinculos/:logroId", authMiddleware, requireTeamAdmin, async (req, res) => { await unlinkAchievementStatistic(req.team!.id, req.userId!, id(req.params.logroId)); res.sendStatus(204) })

export default router
