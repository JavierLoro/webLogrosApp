import express from "express"
import { recordAdminNotifications, recordPlayerNotification } from "../lib/playerNotificationEvents"
import { changeMembershipAccess, lockActiveAccess, removeMembership } from "../lib/membershipLifecycle"
import prisma from "../lib/prisma"
import { resolveTeam } from "../middleware/resolveTeam"
import { authMiddleware } from "../middleware/auth"
import { requireTeamAdmin, requireTeamMember } from "../middleware/teamAccess"
import { validate } from "../middleware/validate"
import { achievementConfigurationSchema, achievementEditSchema, achievementScopePreviewSchema } from "../schemas/logros"
import { editAchievement, previewAchievementScope } from "../lib/achievementEditing"
import { achievementDefinitionHash } from "../lib/achievementDefinition"
import { activeLevelGrants } from "../lib/levelPoints"
import { lockEligibleActor } from "../lib/lockedAgeEligibility"
import { AppError } from "../errors/AppError"
import { publicName, readCatalog, readTeam } from "../lib/teamRead"
import { readPlayerActivity, readPlayerProfile } from "../lib/playerProfile"
import { periodQueryId, readCatalogPeriod, readTeamPeriod, requestPeriodWhere } from "../lib/teamPeriod"
import { rejectAchievementRequestSchema, requestStatusSchema } from "../schemas/achievementRequests"
import draftsRouter from "./drafts"
import { draftSubmissionSchema } from "../schemas/drafts"
import { submitDraft } from "../lib/achievementDrafts"
import { requireMediaOrigin } from "../middleware/mediaOrigin"
import propuestasRouter from "./propuestas"
import seasonsRouter from "./seasons"
import statisticsRouter from "./statistics"
import progressRouter from "./progress"
import { awardSeasonId } from "../lib/seasonContext"
import { isAchievementHidden, maskInheritedText, presentAchievement, publicAchievement, revealedAchievementIds } from "../lib/achievementVisibility"
import { blockedInheritedText } from "../lib/communityContent"
import { grantAchievement, readAchievementProgress } from "../lib/achievementProgress"
import { teamAliasSchema, identityDisplaySchema, memberIdentitySchema } from "../schemas/profile"
import { createMediaRouter } from "./media"
import { createAvatarRouter } from "./avatars"
import { getMediaRuntime } from "../lib/mediaRuntime"
import { teamGovernance, changeMemberRole, transferOwnership } from "../lib/teamGovernance"
import { memberRoleSchema, ownershipSchema, memberRemovalSchema, membershipAccessSchema, memberListStatusSchema } from "../schemas/teamGovernance"
import { requireCommunitySport } from "../lib/communityCatalog"
import { z } from "zod"
import { recordParticipation } from "../lib/participation"
import { readRankingInsights, readRankingActivity } from "../lib/rankingInsights"

// 📚 ROUTER SCOPED POR EQUIPO. Se monta en server.ts como app.use("/equipos/:slug", router),
//    así que aquí las rutas son relativas: "/logros" = "/equipos/:slug/logros".
// 📚 mergeParams: true es OBLIGATORIO. El :slug lo captura el prefijo del PADRE (server.ts);
//    sin mergeParams, un router hijo NO ve los params del padre y req.params.slug sería
//    undefined → resolveTeam buscaría where:{slug:undefined} → 404 en todo. Con él, se heredan.
const router = express.Router({mergeParams: true})

function parsePositiveId(value: string | string[]) {
  // 📚 Array.isArray hace narrowing de la unión y rechaza parámetros repetidos antes
  //    de Number(), que convertiría sorprendentemente ["1"] en un identificador válido.
  if (Array.isArray(value)) throw new AppError(400, "ID no válido")
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) throw new AppError(400, "ID no válido")
  return id
}

// 📚 Los query params nuevos se validan como texto decimal estricto: Number("1e0")
// aceptaría formatos que no forman parte del contrato de paginación/temporadas.
function parseQueryDigits(value: unknown, name: string, { zero = false, max = 2147483647 } = {}) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new AppError(400, `${name} no válido`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > max || (!zero && parsed < 1)) throw new AppError(400, `${name} no válido`)
  return parsed
}

// 📚 Una lista permitida rechaza también claves anidadas literales del parser simple de Express.
function profileQueryKeys(query: object, allowed: readonly string[]) {
  if (Object.keys(query).some(key => !allowed.includes(key))) throw new AppError(400, "Consulta de perfil no válida")
}

// 📚 El getter resuelve el runtime cuando llega la petición: importar rutas no
// 📚 arranca Sharp/S3, y el servidor puede seguir funcionando con media desactivado.
router.use(createMediaRouter({ getRuntime: getMediaRuntime }))
router.use(createAvatarRouter({ getRuntime: getMediaRuntime }))
// 📚 Media resuelve su tenant después de autenticar; las demás rutas mantienen el resolver común.
router.use(resolveTeam)
router.use(seasonsRouter)
router.use(statisticsRouter)
router.use(draftsRouter)
router.use(propuestasRouter)
router.use(progressRouter)

router.get("/admin/gobierno", authMiddleware, requireTeamAdmin, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  res.json(await teamGovernance(req.team!.id, req.userId!))
})
router.patch("/admin/miembros/:userId/rol", authMiddleware, requireTeamAdmin, validate(memberRoleSchema), async (req, res) => {
  res.json(await changeMemberRole(req.team!.id, req.userId!, parsePositiveId(req.params.userId), req.body.role))
})
router.post("/admin/propiedad", authMiddleware, requireTeamAdmin, validate(ownershipSchema), async (req, res) => {
  res.json(await transferOwnership(req.team!.id, req.userId!, req.body.userId, req.body.leaveAdministration))
})

// 📚 Salida y archivo cambian acceso, no identidad: los resultados siguen referidos a la misma ficha.
router.post("/salir", authMiddleware, requireTeamMember, async (req, res) => {
  const result = await changeMembershipAccess(req.team!.id, req.userId!, req.userId!, "leave")
  getMediaRuntime()?.wake()
  res.json(result)
})
router.post("/admin/jugadores/:userId/archivar", authMiddleware, requireTeamAdmin, async (req, res) => {
  const parsed = membershipAccessSchema.safeParse(req.body ?? {})
  if (!parsed.success) throw new AppError(400, "Cuerpo de acceso no válido")
  const result = await changeMembershipAccess(req.team!.id, req.userId!, parsePositiveId(req.params.userId), "archive", prisma, parsed.data.expectedMembershipId)
  getMediaRuntime()?.wake()
  res.json(result)
})
router.post("/admin/jugadores/:userId/reactivar", authMiddleware, requireTeamAdmin, async (req, res) => {
  const parsed = membershipAccessSchema.safeParse(req.body ?? {})
  if (!parsed.success) throw new AppError(400, "Cuerpo de acceso no válido")
  res.json(await changeMembershipAccess(req.team!.id, req.userId!, parsePositiveId(req.params.userId), "reactivate", prisma, parsed.data.expectedMembershipId))
})
router.post("/admin/jugadores/:userId/eliminar", authMiddleware, requireTeamAdmin, requireMediaOrigin, validate(memberRemovalSchema), async (req, res) => {
  const result = await removeMembership(req.team!.id, req.userId!, parsePositiveId(req.params.userId), req.body.confirm, req.body.expectedMembershipId)
  getMediaRuntime()?.wake()
  res.json(result)
})

// 📚 Autorización contextual: ser miembro permite editar el alias propio, no el de
// 📚 otro jugador. Tanto userId como teamId proceden de los middleware, nunca del body.
router.patch("/mi-alias", authMiddleware, requireTeamMember, validate(teamAliasSchema), async (req, res) => {
  const { displayName } = req.body
  // 📚 El filtro sigue presente al escribir: si se revocó la membresía después del
  // 📚 middleware, no se recrea ni se modifica ninguna pertenencia ajena.
  const updated = await prisma.teamMembership.updateMany({
    where: { userId: req.userId!, teamId: req.team!.id, archivedAt: null },
    data: { displayName },
  })
  if (updated.count !== 1) throw new AppError(403, "No perteneces a este equipo")
  res.json({ displayName })
})

// 📚 La presentación pertenece al equipo; no cambia la identidad privada de su plantilla.
router.get("/admin/identidad", authMiddleware, requireTeamAdmin, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  res.json({ identityDisplayMode: req.team!.identityDisplayMode })
})
// 📚 El bloqueo vuelve a comprobar el rol al escribir para evitar cambios tras una revocación.
router.patch("/admin/deporte", authMiddleware, requireTeamAdmin, validate(z.object({ deporteId: z.string().min(1).max(80) }).strict()), async (req, res) => {
  const deporte = await requireCommunitySport(req.body.deporteId)
  await prisma.$transaction(async tx => {
    await lockActiveAccess(tx, req.team!.id, req.userId!, true)
    await tx.team.update({ where: { id: req.team!.id }, data: { deporteId: deporte.id } })
  })
  res.json({ deporte })
})
router.patch("/admin/identidad", authMiddleware, requireTeamAdmin, validate(identityDisplaySchema), async (req, res) => {
  // 📚 Revalidar bajo lock impide que un administrador revocado escriba tras el middleware.
  await prisma.$transaction(async tx => {
    await lockActiveAccess(tx, req.team!.id, req.userId!, true)
    const updated = await tx.team.updateMany({ where: { id: req.team!.id }, data: { identityDisplayMode: req.body.identityDisplayMode } })
    if (updated.count !== 1) throw new AppError(404, "Equipo no encontrado")
  })
  res.json({ identityDisplayMode: req.body.identityDisplayMode })
})
router.patch("/admin/miembros/:userId/identidad", authMiddleware, requireTeamAdmin, validate(memberIdentitySchema), async (req, res) => {
  const userId = parsePositiveId(req.params.userId)
  // 📚 La excepción vive en la membresía: mostrar un apellido aquí no lo publica en otro equipo.
  await prisma.$transaction(async tx => {
    await lockActiveAccess(tx, req.team!.id, req.userId!, true, userId)
    const updated = await tx.teamMembership.updateMany({ where: { teamId: req.team!.id, userId, archivedAt: null }, data: { showSecondSurname: req.body.showSecondSurname } })
    if (updated.count !== 1) throw new AppError(404, "Miembro no encontrado")
  })
  res.json({ userId, showSecondSurname: req.body.showSecondSurname })
})

// 📚 Contexto fiable del shell sin cambiar JWT ni confiar en un nombre derivado del slug.
router.get("/contexto", authMiddleware, requireTeamMember, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } })
  const deporte = req.team!.deporteId ? await prisma.communitySport.findUnique({ where: { id: req.team!.deporteId } }) : null
  res.json({ team: { id: req.team!.id, slug: req.team!.slug, nombre: req.team!.nombre, deporte, identityDisplayMode: req.team!.identityDisplayMode }, me: { id: user.id, displayName: publicName({ displayName: req.teamMembership!.displayName, user, mode: req.team!.identityDisplayMode, showSecondSurname: req.teamMembership!.showSecondSurname }), role: req.teamMembership!.role } })
})

// 📚 Ambas vistas comparten el mismo orden y la misma definición de puntos.
router.get("/jugadores", authMiddleware, requireTeamMember, async (req, res) => {
  const { players, activeUserIds } = (await readTeam(req.team!.id))!
  const period = await readTeamPeriod(req.team!.id, periodQueryId(req.query.seasonId))
  const results = new Map(period.players.map(player => [player.id, player]))
  // 📚 El directorio conserva miembros actuales; su aportación puede proceder de otra edición.
  res.setHeader("Cache-Control", "no-store")
  res.json(players.filter(player => activeUserIds.has(player.id)).map(player => {
    const row = results.get(player.id)
    return { ...player, puntos: row?.puntos ?? 0, logrosCount: row?.logrosCount ?? 0, position: row?.position ?? 0, ultimoLogro: row?.ultimoLogro ?? null }
  }))
})
// 📚 La ficha mantiene el permiso contextual y no se guarda en cachés compartidas.
router.get("/jugadores/:userId", authMiddleware, requireTeamMember, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  profileQueryKeys(req.query, ["seasonId"])
  const seasonId = periodQueryId(req.query.seasonId)
  res.json(await readPlayerProfile(req.team!.id, parseQueryDigits(req.params.userId, "Jugador"), seasonId))
})
router.get("/jugadores/:userId/actividad", authMiddleware, requireTeamMember, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  profileQueryKeys(req.query, ["seasonId", "offset", "limit"])
  const seasonId = periodQueryId(req.query.seasonId)
  const offsetValue = req.query.offset === undefined ? "0" : req.query.offset
  const offset = parseQueryDigits(offsetValue, "Offset", { zero: true })
  const limit = req.query.limit === undefined ? 20 : parseQueryDigits(req.query.limit, "Límite", { max: 100 })
  res.json(await readPlayerActivity(req.team!.id, parseQueryDigits(req.params.userId, "Jugador"), seasonId, offset, limit))
})
router.get("/ranking/actividad", authMiddleware, requireTeamMember, async (req, res) => {
  profileQueryKeys(req.query, ["seasonId", "offset", "limit"])
  const offset = req.query.offset === undefined ? 0 : parseQueryDigits(req.query.offset, "Página", { zero: true })
  const limit = req.query.limit === undefined ? 20 : parseQueryDigits(req.query.limit, "Límite", { max: 50 })
  res.setHeader("Cache-Control", "no-store")
  res.json(await readRankingActivity(req.team!.id, periodQueryId(req.query.seasonId), offset, limit))
})

router.get("/ranking/insights", authMiddleware, requireTeamMember, async (req, res) => {
  profileQueryKeys(req.query, ["seasonId", "weeks"])
  const weeks = req.query.weeks === undefined ? 8 : parseQueryDigits(req.query.weeks, "Semanas", { max: 8 })
  if (weeks !== 4 && weeks !== 8) throw new AppError(400, "Semanas no válidas")
  res.setHeader("Cache-Control", "no-store")
  res.json(await readRankingInsights(req.team!.id, req.userId!, periodQueryId(req.query.seasonId), weeks))
})

router.get("/ranking", authMiddleware, requireTeamMember, async (req, res) => {
  const { season, players, totals } = await readTeamPeriod(req.team!.id, periodQueryId(req.query.seasonId))
  res.json({ season, players, totals })
})

// 📚 El feed solo representa otorgamientos persistidos; no inventa retos, niveles ni actividad social.
router.get("/dashboard", authMiddleware, requireTeamMember, async (req, res) => {
  const seasonId = periodQueryId(req.query.seasonId)
  const { season, players, totals, catalog, allAchievements, awards, holderCounts } = await readTeamPeriod(req.team!.id, seasonId)
  res.setHeader("Cache-Control", "no-store")
  // 📚 El panel personal usa la visibilidad de jugador incluso para un administrador:
  // 📚 conocer un secreto para gestionarlo no lo añade a su denominador de progreso.
  const personalCatalog = (await readCatalogPeriod(req.team!.id, req.userId!, undefined, false, seasonId)).filter(logro => !logro.isHidden)
  const progressCounts = { notStarted: 0, inProgress: 0, eligible: 0, awarded: 0, unavailable: 0 }
  for (const logro of personalCatalog) {
    if (logro.earnedByMe) progressCounts.awarded++
    else if (logro.progress?.status === "ELIGIBLE") progressCounts.eligible++
    else if (logro.progress?.status === "IN_PROGRESS") progressCounts.inProgress++
    else if (!logro.progressAvailable && logro.kind !== "STANDARD") progressCounts.unavailable++
    else progressCounts.notStarted++
  }
  const counted = catalog.map(logro => ({ ...publicAchievement(logro), holdersCount: holderCounts.get(logro.id) ?? 0 }))
  const earned = counted.filter(logro => logro.holdersCount > 0)
  const me = players.find(player => player.id === req.userId)
  const users = new Map(players.map(player => [player.id, { id: player.id, displayName: player.displayName, historical: player.historical }]))
  const logros = new Map(allAchievements.map(logro => [logro.id, publicAchievement(logro)]))
  res.json({ season, totals, me: { puntos: me?.puntos ?? 0, logrosCount: me?.logrosCount ?? 0, position: me?.position ?? null, visibleCatalog: personalCatalog.length, progressCounts },
    topPlayers: players.slice(0, 3), recentAchievements: counted.slice(0, 3),
    recentAwards: awards.filter(award => users.has(award.userId) && logros.has(award.logroId)).slice(0, 6).map(award => ({ id: award.id, fecha: award.fecha, user: users.get(award.userId), logro: logros.get(award.logroId) })),
    mostEarned: [...earned].sort((a, b) => b.holdersCount - a.holdersCount || a.id - b.id)[0] ?? null,
    rarestEarned: [...earned].sort((a, b) => a.holdersCount - b.holdersCount || a.id - b.id)[0] ?? null })
})



// 📚 La aceptación es una única transacción: cambiar el estado y otorgar el logro se
//    confirman juntos. Si falla una escritura, Prisma revierte ambas y evita datos incoherentes.
router.post("/admin/solicitudes/:id/aceptar", authMiddleware, requireTeamAdmin, async (req, res) => {
  const id = parsePositiveId(req.params.id)
  const level = z.enum(["BRONZE", "SILVER", "GOLD", "PLATINUM"]).optional().safeParse(req.body?.level)
  if (!level.success) throw new AppError(400, "Nivel no válido")
  const solicitud = await prisma.$transaction(async (tx) => {
    const pending = await tx.solicitudLogro.findFirst({
      where: { id, status: "PENDING", logro: { teamId: req.team!.id } },
    })
    if (!pending) throw new AppError(404, "Solicitud pendiente no encontrada")
    await lockEligibleActor(tx, req.userId!)
    await lockActiveAccess(tx, req.team!.id, req.userId!, true, pending.userId)
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${pending.logroId} AND "teamId" = ${req.team!.id} FOR UPDATE`

    // 📚 updateMany incluye status=PENDING como compare-and-set: dos revisiones simultáneas
    //    no pueden procesar la misma solicitud dos veces.
    const updated = await tx.solicitudLogro.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "ACCEPTED", reviewedAt: new Date() },
    })
    if (updated.count !== 1) throw new AppError(409, "La solicitud ya fue procesada")

    // 📚 Una reclamación aprobada reemplaza el aviso genérico de concesión, sin duplicar la bandeja.
    await grantAchievement(tx, req.team!.id, pending.logroId, pending.userId, pending.seasonId, req.userId!, level.data, false)
    await recordPlayerNotification(tx, req.team!.id, pending.userId, "CLAIM_ACCEPTED", id, pending.createdAt)
    return tx.solicitudLogro.findUniqueOrThrow({ where: { id } })
  })
  res.json(solicitud)
})

// 📚 Rechazar no crea relaciones: la condición PENDING hace atómica la transición y
//    evita sobrescribir una decisión tomada por otra petición concurrente.
router.post("/admin/solicitudes/:id/rechazar", authMiddleware, requireTeamAdmin, validate(rejectAchievementRequestSchema), async (req, res) => {
  const id = parsePositiveId(req.params.id)
  const updated = await prisma.$transaction(async tx => {
    await lockActiveAccess(tx, req.team!.id, req.userId!, true)
    const pending = await tx.solicitudLogro.findFirst({ where: { id, status: "PENDING", logro: { teamId: req.team!.id } } })
    if (!pending) throw new AppError(404, "Solicitud pendiente no encontrada")
    const changed = await tx.solicitudLogro.updateMany({
    where: { id, status: "PENDING", logro: { teamId: req.team!.id } },
    data: { status: "REJECTED", reviewedAt: new Date(), rejectionReason: req.body.reason },
    })
    if (changed.count === 1) await recordPlayerNotification(tx, req.team!.id, pending.userId, "CLAIM_REJECTED", id, pending.createdAt)
    return changed
  })
  if (updated.count !== 1) throw new AppError(404, "Solicitud pendiente no encontrada")
  res.json(await prisma.solicitudLogro.findUniqueOrThrow({ where: { id } }))
})


// 📚 GET lista: EL scoping. where:{ teamId } filtra por ESTE equipo → un equipo nunca ve los
//    logros de otro. Antes (routes/logros.ts, borrado) era findMany() sin filtro = todos mezclados.
router.get("/logros", authMiddleware, requireTeamMember, async (req, res) => {
    // 📚 req.team!.id: "!" (non-null assertion) legítimo — resolveTeam garantiza que req.team existe
    //    (o ya lanzó 404 y no llegamos aquí). TS lo ve como Team|undefined por el "?" del .d.ts; el
    //    "!" cierra el hueco entre lo que sabemos y lo que el compilador puede probar. Distinto del
    //    "!" que quitamos de JWT_SECRET, que tapaba un fallo real.
    const logros = await readCatalogPeriod(req.team!.id, req.userId!, undefined, req.teamMembership!.role === "TEAM_ADMIN", periodQueryId(req.query.seasonId))
    res.setHeader("Cache-Control", "no-store")
    res.json(logros)
})

// 📚 Una lectura GET/prefetch no acredita participación; el detalle visible confirma una acción explícita.
router.post("/logros/:id/consulta", authMiddleware, requireTeamMember, requireMediaOrigin, async (req, res) => {
  const [logro] = await readCatalog(req.team!.id, req.userId!, parsePositiveId(req.params.id), req.teamMembership!.role === "TEAM_ADMIN")
  if (!logro || logro.isHidden) throw new AppError(404, "Logro no encontrado")
  await prisma.$transaction(async tx => {
    await lockActiveAccess(tx, req.team!.id, req.userId!)
    await recordParticipation(tx, req.team!.id, req.userId!)
  })
  res.sendStatus(204)
})

router.get("/logros/:id", authMiddleware, requireTeamMember, async (req, res) => {
    // 📚 Los params llegan como string → Number() para consultar la BD con un int.
    const id = parsePositiveId(req.params.id)
    // 📚 El helper conserva id Y teamId en la consulta al enriquecer el catálogo.
    // 📚 El teamId en el where es un CANDADO anti-fuga: sin él, /equipos/lobos/logros/1 devolvería
    //    un logro de Halcones. Con él, un logro de otro equipo cae al 404 de abajo (verificado).
    const [logro] = await readCatalogPeriod(req.team!.id, req.userId!, id, req.teamMembership!.role === "TEAM_ADMIN", periodQueryId(req.query.seasonId))
    res.setHeader("Cache-Control", "no-store")

    if (!logro) {
        res.status(404).json({ error: "Logro no encontrado" })
        return
    }
    res.json(logro)
})

// 📚 Solo la configuración de secreto cambia en V1: no reinterpretamos avances guardados
// 📚 alterando tipo/objetivo; el filtro tenant sigue siendo obligatorio también al escribir.
router.patch("/logros/:id/configuracion", authMiddleware, requireTeamAdmin, validate(achievementConfigurationSchema), async (req, res) => {
  const id = parsePositiveId(req.params.id)
  const updated = await prisma.$transaction(async tx => {
    await lockEligibleActor(tx, req.userId!)
    await lockActiveAccess(tx, req.team!.id, req.userId!, true)
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${id} AND "teamId" = ${req.team!.id} FOR UPDATE`
    return tx.logro.updateMany({ where: { id, teamId: req.team!.id, retiredAt: null }, data: { isSecret: req.body.isSecret } })
  })
  if (updated.count !== 1) throw new AppError(404, "Logro no encontrado")
  res.json((await readCatalog(req.team!.id, req.userId!, id, true))[0])
})

router.patch("/logros/:id/definicion", authMiddleware, requireTeamAdmin, validate(achievementEditSchema), async (req, res) => {
  const logro = await editAchievement(req.team!.id, parsePositiveId(req.params.id), req.userId!, req.body)
  const blocked = await blockedInheritedText(prisma, [logro])
  res.json(publicAchievement(maskInheritedText(logro, blocked.get(logro.id))))
})
router.post("/logros/:id/alcance/preview", authMiddleware, requireTeamAdmin, validate(achievementScopePreviewSchema), async (req, res) => {
  res.json(await previewAchievementScope(req.team!.id, parsePositiveId(req.params.id), req.body.scope, req.body.sourceSeasonId))
})

// 📚 Retirar oculta el catálogo, pero conserva concesiones y procedencia para el historial.
router.post("/logros/:id/retirar", authMiddleware, requireTeamAdmin, async (req, res) => {
  const id = parsePositiveId(req.params.id)
  const retiredAt = await prisma.$transaction(async tx => {
    await lockEligibleActor(tx, req.userId!)
    await lockActiveAccess(tx, req.team!.id, req.userId!, true)
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${id} AND "teamId" = ${req.team!.id} FOR UPDATE`
    const logro = await tx.logro.findFirst({ where: { id, teamId: req.team!.id } })
    if (!logro) throw new AppError(404, "Logro no encontrado")
    if (logro.retiredAt) return logro.retiredAt
    const now = new Date()
    await tx.logro.update({ where: { id }, data: { retiredAt: now } })
    await tx.communityAdoptionCopy.updateMany({ where: { logroId: id, retiredAt: null }, data: { retiredAt: now } })
    return now
  })
  res.json({ retiredAt })
})

// 📚 El servidor toma userId del JWT y teamId del logro ya scoped; el cliente solo elige
//    qué logro reclama, por lo que no puede crear solicitudes en nombre de otra persona o tenant.
router.post("/logros/:id/solicitudes", authMiddleware, requireTeamMember, async (req, res) => {
  const logroId = parsePositiveId(req.params.id)
  const logro = await prisma.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, retiredAt: null }, include: { levels: { orderBy: { level: "asc" } } } })
  if (!logro) throw new AppError(404, "Logro no encontrado")

  if (isAchievementHidden(logro, await revealedAchievementIds(req.team!.id), req.teamMembership!.role === "TEAM_ADMIN")) {
    throw new AppError(409, "Este logro todavía es secreto")
  }

  const seasonId = await awardSeasonId(prisma, req.team!.id, logro.scope)

  const alreadyEarned = await prisma.userLogro.findFirst({
    where: { userId: req.userId!, logroId, seasonId, retiredAt: null, OR: [{ routeId: null }, { route: { endedAt: null } }] },
  })
  if (alreadyEarned && logro.kind !== "LEVELLED") throw new AppError(409, "Ya tienes este logro")
  if (logro.kind === "LEVELLED") {
    const progress = await readAchievementProgress(req.team!.id, logroId, req.userId!)
    if (!progress || progress.level === "PLATINUM" || progress.targetValue === null || progress.currentValue < progress.targetValue) throw new AppError(409, "No hay un nivel pendiente alcanzado")
  }

  const pending = await prisma.solicitudLogro.findFirst({
    where: { userId: req.userId, logroId, seasonId, status: "PENDING" },
  })
  if (pending) throw new AppError(409, "Ya tienes una solicitud pendiente para este logro")

  const solicitud = await prisma.$transaction(async tx => {
    await lockEligibleActor(tx, req.userId!)
    await lockActiveAccess(tx, req.team!.id, req.userId!)
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${req.team!.id} FOR UPDATE`
    const current = await tx.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, retiredAt: null }, include: { levels: { orderBy: { level: "asc" } } } })
    if (!current || achievementDefinitionHash(current) !== achievementDefinitionHash(logro)) throw new AppError(409, "La definición cambió; vuelve a revisar la solicitud")
    if (await awardSeasonId(tx, req.team!.id, current.scope) !== seasonId) throw new AppError(409, "La temporada cambió")
    if (await tx.solicitudLogro.findFirst({ where: { userId: req.userId!, logroId, seasonId, status: "PENDING" } })) throw new AppError(409, "Ya tienes una solicitud pendiente para este logro")
    if (current.kind !== "LEVELLED" && await tx.userLogro.findFirst({ where: { userId: req.userId!, logroId, seasonId, retiredAt: null, OR: [{ routeId: null }, { route: { endedAt: null } }] } })) throw new AppError(409, "Ya tienes este logro")
    if (current.kind === "LEVELLED") {
      const route = await tx.achievementRoute.findFirst({ where: { logroId, userId: req.userId!, seasonId, scope: current.scope, endedAt: null }, include: { events: { where: { action: { in: ["GRANT", "REVOKE"] } }, orderBy: { id: "asc" } } } })
      const legacy = route ? null : await tx.achievementProgress.findFirst({ where: { logroId, userId: req.userId!, seasonId } })
      const grants = activeLevelGrants(route?.events ?? [])
      const level = grants[grants.length - 1]?.level ?? null
      const next = current.levels[current.levels.findIndex(item => item.level === level) + 1]
      if (!next || (route?.currentValue ?? legacy?.currentValue ?? 0) < next.targetValue) throw new AppError(409, "No hay un nivel pendiente alcanzado")
    }
    const created = await tx.solicitudLogro.create({ data: { userId: req.userId!, logroId, seasonId } })
    await recordAdminNotifications(tx, req.team!.id, req.userId!, "ADMIN_CLAIM_CREATED", created.id, created.createdAt)
    await recordParticipation(tx, req.team!.id, req.userId!)
    return created
  })
  res.status(201).json(solicitud)
})

// 📚 El filtro atraviesa la relación logro → teamId: aunque un usuario pertenezca a varios
//    equipos, cada URL devuelve únicamente su historial dentro del tenant actual.
router.get("/solicitudes", authMiddleware, requireTeamMember, async (req, res) => {
  const period = await requestPeriodWhere(req.team!.id, req.query.seasonId)
  const solicitudes = await prisma.solicitudLogro.findMany({
    where: { userId: req.userId, logro: { teamId: req.team!.id }, ...period },
    include: { logro: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })
  const revealed = await revealedAchievementIds(req.team!.id)
  const admin = req.teamMembership!.role === "TEAM_ADMIN"
  const blocked = await blockedInheritedText(prisma, solicitudes.map(row => row.logro))
  res.json(solicitudes.map(row => ({ ...row,
    // 📚 El motivo libre podría citar criterios: se censura junto con la definición oculta.
    rejectionReason: isAchievementHidden(row.logro, revealed, admin) || blocked.get(row.logro.id)?.length ? null : row.rejectionReason,
    logro: presentAchievement(maskInheritedText(row.logro, blocked.get(row.logro.id)), revealed, admin),
  })))
})

// 📚 La cola administrativa usa el mismo candado de tenant, pero incluye el usuario y el
//    logro necesarios para que TEAM_ADMIN pueda revisar una solicitud sin exponer contraseñas.
// 📚 Minimización: el correo de acceso no se selecciona ni se serializa, tampoco para administradores.
router.get("/admin/solicitudes", authMiddleware, requireTeamAdmin, async (req, res) => {
  // 📚 safeParse rechaza arrays/objetos y valores desconocidos sin mutar req.query de Express 5.
  const parsed = requestStatusSchema.safeParse(req.query.status)
  if (!parsed.success) throw new AppError(400, "Estado de solicitud no válido")
  const period = await requestPeriodWhere(req.team!.id, req.query.seasonId)
  const solicitudes = await prisma.solicitudLogro.findMany({
    where: { ...(parsed.data === "all" ? {} : { status: parsed.data }), logro: { teamId: req.team!.id }, ...period },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true, memberships: { where: { teamId: req.team!.id }, select: { displayName: true, showSecondSurname: true }, take: 1 } } },
      logro: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  const blocked = await blockedInheritedText(prisma, solicitudes.map(row => row.logro))
  res.json(solicitudes.map(({ user, ...solicitud }) => ({
    ...solicitud,
    rejectionReason: blocked.get(solicitud.logro.id)?.length ? null : solicitud.rejectionReason,
    logro: publicAchievement(maskInheritedText(solicitud.logro, blocked.get(solicitud.logro.id))),
    user: { id: user.id, displayName: solicitud.authorAlias ?? publicName({ displayName: user.memberships[0]?.displayName ?? null, user, mode: req.team!.identityDisplayMode, showSecondSurname: user.memberships[0]?.showSecondSurname }), ...(solicitud.authorAlias != null ? { historical: true } : {}) },
  })))
})

// 📚 El ID no basta: cruzarlo con el tenant evita revelar solicitudes de otro equipo.
router.get("/admin/solicitudes/:id", authMiddleware, requireTeamAdmin, async (req, res) => {
  const solicitud = await prisma.solicitudLogro.findFirst({
    where: { id: parsePositiveId(req.params.id), logro: { teamId: req.team!.id } },
    include: { logro: true, user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true, memberships: { where: { teamId: req.team!.id }, select: { displayName: true, showSecondSurname: true }, take: 1 } } } },
  })
  if (!solicitud) throw new AppError(404, "Solicitud no encontrada")
  const blocked = await blockedInheritedText(prisma, [solicitud.logro])
  const { user, ...data } = solicitud
  // 📚 La solicitud guarda su periodo: consultar la temporada activa mezclaría dos ediciones.
  // 📚 Esta lectura es solo administrativa; conserva el filtro tenant del detalle y no concede nada.
  const [progress, season] = await Promise.all([
    solicitud.authorAlias === null && solicitud.logro.kind !== "STANDARD"
      ? readAchievementProgress(req.team!.id, solicitud.logroId, solicitud.userId, solicitud.seasonId)
      : null,
    solicitud.seasonId === null ? null : prisma.season.findFirst({ where: { id: solicitud.seasonId, teamId: req.team!.id }, select: { id: true, name: true, status: true } }),
  ])
  res.json({ ...data, rejectionReason: blocked.get(data.logro.id)?.length ? null : data.rejectionReason, logro: publicAchievement(maskInheritedText(data.logro, blocked.get(data.logro.id))), progress, season, user: { id: user.id, displayName: solicitud.authorAlias ?? publicName({ displayName: user.memberships[0]?.displayName ?? null, user, mode: req.team!.identityDisplayMode, showSecondSurname: user.memberships[0]?.showSecondSurname }), ...(solicitud.authorAlias != null ? { historical: true } : {}) } })
})

// 📚 Esta lista devuelve solo identidad y rol de miembros del tenant; nunca expone hashes
//    ni permite que el cliente elija usuarios pertenecientes a otro equipo.
// 📚 El select cerrado conserva nombres autorizados de la plantilla y excluye el correo privado.
router.get("/admin/miembros", authMiddleware, requireTeamAdmin, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  const parsed = memberListStatusSchema.safeParse(req.query)
  if (!parsed.success) throw new AppError(400, "Estado de miembros no válido")
  const archivedAt = parsed.data.estado === "active" ? null : parsed.data.estado === "archived" ? { not: null } : undefined
  const memberships = await prisma.teamMembership.findMany({
    where: { teamId: req.team!.id, ...(archivedAt === undefined ? {} : { archivedAt }) },
    select: { id: true, displayName: true, showSecondSurname: true, role: true, joinedAt: true, archivedAt: true, user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true } } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
  })
  res.json(memberships.map(({ id: membershipId, displayName, showSecondSurname, role, joinedAt, archivedAt, user }) => ({ ...user, membershipId, archivedAt, displayName: publicName({ displayName, user, mode: req.team!.identityDisplayMode, showSecondSurname }), showSecondSurname, role, joinedAt })))
})

// 📚 La asignación directa valida ambos IDs y vuelve a comprobar en BD que usuario y logro
//    pertenecen al tenant de la URL; el @@unique evita otorgar dos veces el mismo logro.
router.post("/admin/asignaciones", authMiddleware, requireTeamAdmin, async (req, res) => {
  const userId = parsePositiveId(String(req.body?.userId ?? ""))
  const logroId = parsePositiveId(String(req.body?.logroId ?? ""))
  const level = z.enum(["BRONZE", "SILVER", "GOLD", "PLATINUM"]).optional().safeParse(req.body?.level)
  if (!level.success) throw new AppError(400, "Nivel no válido")
  const [membership, logro] = await Promise.all([
    prisma.teamMembership.findUnique({ where: { userId_teamId: { userId, teamId: req.team!.id } } }),
    prisma.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, retiredAt: null } }),
  ])
  if (!membership || membership.archivedAt !== null || !logro) throw new AppError(404, "Jugador o logro no encontrado en este equipo")

  const award = await prisma.$transaction(async tx => {
    await lockEligibleActor(tx, req.userId!)
    await lockActiveAccess(tx, req.team!.id, req.userId!, true, userId)
    await tx.$queryRaw`SELECT "id" FROM "Logro" WHERE "id" = ${logroId} AND "teamId" = ${req.team!.id} FOR UPDATE`
    const current = await tx.logro.findFirst({ where: { id: logroId, teamId: req.team!.id, retiredAt: null } })
    if (!current) throw new AppError(404, "Logro no encontrado")
    const seasonId = await awardSeasonId(tx, req.team!.id, current.scope)
    return grantAchievement(tx, req.team!.id, logroId, userId, seasonId, req.userId!, level.data)
  })
  res.status(201).json(award)
})


// 📚 POST (escritura): cadena authMiddleware → validate → handler. Orden intencionado: primero auth
//    (sin token, 401 y no gastamos esfuerzo), luego validar el body, y solo entonces crear.
router.post("/logros", authMiddleware, requireTeamAdmin, requireMediaOrigin, validate(draftSubmissionSchema), async (req, res) => {
  const runtime = getMediaRuntime()
  if (!runtime) throw new AppError(503, "La gestión de imágenes no está disponible")
  const result = await submitDraft(req.userId!, req.team!.id, req.body.borradorId, req.body.version, "DIRECT", runtime.store)
  const blocked = await blockedInheritedText(prisma, [result])
  res.status(201).json(publicAchievement(maskInheritedText(result, blocked.get(result.id))))
})



export default router
