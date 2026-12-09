import express from "express"
import { draftSubmissionSchema } from "../schemas/drafts"
import { assertReadyImage, submitDraft } from "../lib/achievementDrafts"
import { getMediaRuntime } from "../lib/mediaRuntime"
import { requireMediaOrigin } from "../middleware/mediaOrigin"
import { cancelActiveTargetJobs } from "../lib/mediaJobCancellation"
import { lockMediaJobCoordination } from "../lib/mediaJobCoordination"
import { imageTargetKey } from "../lib/mediaTargets"
import prisma from "../lib/prisma"
import { authMiddleware } from "../middleware/auth"
import { requireTeamAdmin, requireTeamMember } from "../middleware/teamAccess"
import { validate } from "../middleware/validate"
import { AppError } from "../errors/AppError"
import { aceptarPropuestaSchema } from "../schemas/propuestas"
import { rejectAchievementRequestSchema, requestStatusSchema } from "../schemas/achievementRequests"
import { publicName } from "../lib/teamRead"
import { hiddenAchievement, isAchievementHidden, maskInheritedText, presentAchievement, publicAchievement, revealedAchievementIds } from "../lib/achievementVisibility"
import { blockedInheritedText } from "../lib/communityContent"
import { communitySourceConfigurations } from "../lib/communitySourceConfiguration"
import { assertReadyVariationImage, lockCommunityLineage } from "../lib/communityMedia"
import { assertCommunityDefinitionAllowed } from "../lib/communityContent"
import { recordPlayerNotification } from "../lib/playerNotificationEvents"

// 📚 Inyectar el runtime permite comprobar el mismo router con almacenamiento temporal real.
export function createPropuestasRouter(options: { getRuntime?: typeof getMediaRuntime } = {}) {
const getRuntime = options.getRuntime ?? getMediaRuntime
const router = express.Router({ mergeParams: true })
// 📚 La membresía se filtra por el tenant ya autorizado: así el alias de otro equipo nunca
//    puede aparecer por accidente en una respuesta administrativa.
// 📚 No seleccionar email protege también listas, detalles y resoluciones que reutilizan esta consulta.
const adminInclude = (teamId: number) => ({ user: { select: { id: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true, memberships: { where: { teamId }, select: { displayName: true, showSecondSurname: true }, take: 1 } } }, logro: true }) as const

// 📚 La cola usa la misma presentación que ranking y jugadores, sin serializar el User completo.
function withContextualUser<T extends { nombre: string; descripcion: string | null; criterios: string[]; rejectionReason: string | null; originVersionId: number | null; authorAlias?: string | null; logro: import("@prisma/client").Logro | null; user: { id: number; firstName: string | null; lastName: string | null; globalAlias: string | null; firstSurname: string | null; secondSurname: string | null; memberships: Array<{ displayName: string | null; showSecondSurname: boolean }> } }>(row: T, mode: "ALIAS" | "NAMES", fields: readonly string[] = [], logroFields: readonly string[] = [], configuration: unknown = null) {
  const { user, ...proposal } = row
  return { ...publicAchievement(maskInheritedText(proposal, fields)), hasCommunitySource: row.originVersionId !== null, sourceConfiguration: configuration, rejectionReason: fields.length ? null : proposal.rejectionReason, logro: proposal.logro ? publicAchievement(maskInheritedText(proposal.logro, logroFields)) : null, user: { id: user.id, displayName: row.authorAlias ?? publicName({ displayName: user.memberships[0]?.displayName ?? null, user, mode, showSecondSurname: user.memberships[0]?.showSecondSurname }), ...(row.authorAlias != null ? { historical: true } : {}) } }
}

async function proposalMasks(rows: Array<{ id: number; originVersionId: number | null; nombre: string; descripcion: string; criterios: string[]; logro: import("@prisma/client").Logro | null }>) {
  const [fields, logroFields, configurations] = await Promise.all([
    blockedInheritedText(prisma, rows),
    blockedInheritedText(prisma, rows.flatMap(row => row.logro ? [row.logro] : [])),
    communitySourceConfigurations(prisma, rows.map(row => row.originVersionId)),
  ])
  return { fields, logroFields, configurations }
}

// 📚 IDs positivos evitan consultas ambiguas; los filtros de tenant/autor se aplican además del ID.
function proposalId(value: string | string[]) {
  if (Array.isArray(value) || !/^\d+$/.test(value)) throw new AppError(400, "ID no válido")
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id < 1) throw new AppError(400, "ID no válido")
  return id
}

router.post("/propuestas", authMiddleware, requireTeamMember, requireMediaOrigin, validate(draftSubmissionSchema), async (req, res) => {
  const runtime = getRuntime()
  if (!runtime) throw new AppError(503, "La gestión de imágenes no está disponible")
  const result = await submitDraft(req.userId!, req.team!.id, req.body.borradorId, req.body.version, "PROPOSAL", runtime.store)
  const row = await prisma.propuestaLogro.findFirstOrThrow({ where: { id: result.id, teamId: req.team!.id, userId: req.userId! }, include: { logro: true } })
  const masks = await proposalMasks([row])
  res.status(201).json(presentProposal(row, await revealedAchievementIds(req.team!.id), req.teamMembership!.role === "TEAM_ADMIN", masks.fields.get(row.id), row.logro ? masks.logroFields.get(row.logro.id) : undefined, row.originVersionId === null ? null : masks.configurations.get(row.originVersionId) ?? null))
})

router.get("/propuestas", authMiddleware, requireTeamMember, async (req, res) => {
  const rows = await prisma.propuestaLogro.findMany({ where: { teamId: req.team!.id, userId: req.userId }, include: { logro: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })
  const revealed = await revealedAchievementIds(req.team!.id)
  const masks = await proposalMasks(rows)
  res.json(rows.map(row => presentProposal(row, revealed, req.teamMembership!.role === "TEAM_ADMIN", masks.fields.get(row.id), row.logro ? masks.logroFields.get(row.logro.id) : undefined, row.originVersionId === null ? null : masks.configurations.get(row.originVersionId) ?? null)))
})

// 📚 La propuesta conserva una copia del texto: censurar solo su relación logro dejaría
// 📚 escapar nombre y criterios por ese duplicado cuando el administrador lo convierte en secreto.
function presentProposal<T extends { id: number; nombre: string; descripcion: string | null; criterios: string[]; originVersionId: number | null; rejectionReason: string | null; logro: import("@prisma/client").Logro | null }>(row: T, revealed: Set<number>, admin: boolean, fields: readonly string[] = [], logroFields: readonly string[] = [], configuration: unknown = null) {
  if (row.logro && isAchievementHidden(row.logro, revealed, admin)) {
    return { id: row.id, isHidden: true, logro: hiddenAchievement(row.logro.id) }
  }
  return { ...publicAchievement(maskInheritedText(row, fields)), hasCommunitySource: row.originVersionId !== null, sourceConfiguration: configuration, rejectionReason: fields.length ? null : row.rejectionReason, logro: row.logro ? presentAchievement(maskInheritedText(row.logro, logroFields), revealed, admin) : null }
}

// 📚 El detalle personal devuelve 404 también para otro autor: no revela su propuesta.
router.get("/propuestas/:id", authMiddleware, requireTeamMember, async (req, res) => {
  const proposal = await prisma.propuestaLogro.findFirst({ where: { id: proposalId(req.params.id), teamId: req.team!.id, userId: req.userId }, include: { logro: true } })
  if (!proposal) throw new AppError(404, "Propuesta no encontrada")
  const masks = await proposalMasks([proposal])
  res.json(presentProposal(proposal, await revealedAchievementIds(req.team!.id), req.teamMembership!.role === "TEAM_ADMIN", masks.fields.get(proposal.id), proposal.logro ? masks.logroFields.get(proposal.logro.id) : undefined, proposal.originVersionId === null ? null : masks.configurations.get(proposal.originVersionId) ?? null))
})

router.get("/admin/propuestas", authMiddleware, requireTeamAdmin, async (req, res) => {
  const status = requestStatusSchema.safeParse(req.query.status)
  if (!status.success) throw new AppError(400, "Estado de propuesta no válido")
  const proposals = await prisma.propuestaLogro.findMany({ where: { teamId: req.team!.id, ...(status.data === "all" ? {} : { status: status.data }) }, include: adminInclude(req.team!.id), orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
  const masks = await proposalMasks(proposals)
  res.json(proposals.map(proposal => withContextualUser(proposal, req.team!.identityDisplayMode, masks.fields.get(proposal.id), proposal.logro ? masks.logroFields.get(proposal.logro.id) : undefined, proposal.originVersionId === null ? null : masks.configurations.get(proposal.originVersionId) ?? null)))
})

router.get("/admin/propuestas/:id", authMiddleware, requireTeamAdmin, async (req, res) => {
  const proposal = await prisma.propuestaLogro.findFirst({ where: { id: proposalId(req.params.id), teamId: req.team!.id }, include: adminInclude(req.team!.id) })
  if (!proposal) throw new AppError(404, "Propuesta no encontrada")
  const masks = await proposalMasks([proposal])
  res.json(withContextualUser(proposal, req.team!.identityDisplayMode, masks.fields.get(proposal.id), proposal.logro ? masks.logroFields.get(proposal.logro.id) : undefined, proposal.originVersionId === null ? null : masks.configurations.get(proposal.originVersionId) ?? null))
})

router.post("/admin/propuestas/:id/aceptar", authMiddleware, requireTeamAdmin, requireMediaOrigin, validate(aceptarPropuestaSchema), async (req, res) => {
  const id = proposalId(req.params.id)
  const runtime = getRuntime()
  if (!runtime) throw new AppError(503, "La gestión de imágenes no está disponible")
  const snapshot = await prisma.propuestaLogro.findFirst({ where: { id, teamId: req.team!.id } })
  if (!snapshot) throw new AppError(404, "Propuesta no encontrada")
  if (snapshot.status !== "PENDING") throw new AppError(409, "La propuesta ya fue procesada")
  if (snapshot.imageAssetId) await assertReadyImage(snapshot.imageAssetId, req.team!.id, runtime.store)
  // 📚 La transición y el catálogo se confirman juntos. Si falla crear el logro, PENDING se restaura.
  const proposal = await prisma.$transaction(async tx => {
    const members = await tx.$queryRaw<Array<{ role: string }>>`SELECT "role" FROM "TeamMembership" WHERE "userId" = ${req.userId!} AND "teamId" = ${req.team!.id} AND "archivedAt" IS NULL FOR UPDATE`
    if (members[0]?.role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede aprobar")
    await tx.$queryRaw`SELECT "id" FROM "PropuestaLogro" WHERE "id" = ${id} AND "teamId" = ${req.team!.id} FOR UPDATE`
    const pending = await tx.propuestaLogro.findFirst({ where: { id, teamId: req.team!.id } })
    if (!pending) throw new AppError(404, "Propuesta no encontrada")
    if (pending.status !== "PENDING") throw new AppError(409, "La propuesta ya fue procesada")
    if (pending.originVersionId) await lockCommunityLineage(tx, pending.originVersionId)
    await lockMediaJobCoordination(tx)
    if (await tx.mediaJob.count({ where: { activeResourceKey: imageTargetKey({ kind: "proposal", teamId: req.team!.id, id }) } })) throw new AppError(409, "Hay un trabajo de imagen activo")
    if (pending.imageAssetId !== snapshot.imageAssetId || pending.originVersionId !== snapshot.originVersionId || (pending.imageAssetId && !await tx.mediaAsset.findFirst({ where: { id: pending.imageAssetId, teamId: req.team!.id, state: "READY" } }))) throw new AppError(409, "La imagen cambió o no está lista")
    // 📚 El pin heredado se vuelve a comprobar con el lock multimedia antes de transferirlo.
    const inherited = !pending.imageAssetId && pending.originVersionId ? await assertReadyVariationImage(tx, pending.originVersionId, runtime.store, false) : null
    if (!pending.imageAssetId && !inherited) throw new AppError(409, "Se requiere una imagen lista")
    if (pending.originVersionId) await assertCommunityDefinitionAllowed(tx, null, { nombre: pending.nombre, descripcion: pending.descripcion, criterios: pending.criterios }, pending.imageAssetId ?? inherited!.id, pending.originVersionId)
    // 📚 Compare-and-set bloquea la doble aprobación concurrente antes de crear el catálogo.
    const claimed = await tx.propuestaLogro.updateMany({ where: { id, teamId: req.team!.id, status: "PENDING" }, data: { status: "ACCEPTED", reviewedAt: new Date(), rejectionReason: null, imageAssetId: null, imageRepairAllowed: false } })
    if (claimed.count !== 1) throw new AppError(409, "La propuesta ya fue procesada")
    const logro = await tx.logro.create({ data: { teamId: pending.teamId, authorUserId: pending.userId, imageAssetId: pending.imageAssetId, originVersionId: pending.originVersionId, sharedImageAssetId: inherited?.id, nombre: pending.nombre, descripcion: pending.descripcion, criterios: pending.criterios, puntos: req.body.puntos, categoria: req.body.categoria, scope: req.body.scope, kind: req.body.kind, targetValue: req.body.targetValue, isSecret: req.body.isSecret, ...(req.body.levels ? { levels: { create: req.body.levels } } : {}) } })
    // 📚 No se escribe UserLogro ni SolicitudLogro: la autoría no equivale a haber obtenido el logro.
    await recordPlayerNotification(tx, pending.teamId, pending.userId, "PROPOSAL_ACCEPTED", id, pending.createdAt)
    return tx.propuestaLogro.update({ where: { id }, data: { logroId: logro.id }, include: adminInclude(req.team!.id) })
  })
  const masks = await proposalMasks([proposal])
  res.json(withContextualUser(proposal, req.team!.identityDisplayMode, masks.fields.get(proposal.id), proposal.logro ? masks.logroFields.get(proposal.logro.id) : undefined, proposal.originVersionId === null ? null : masks.configurations.get(proposal.originVersionId) ?? null))
})

router.post("/admin/propuestas/:id/rechazar", authMiddleware, requireTeamAdmin, requireMediaOrigin, validate(rejectAchievementRequestSchema), async (req, res) => {
  const id = proposalId(req.params.id)
  const proposal = await prisma.$transaction(async tx => {
    const members = await tx.$queryRaw<Array<{ role: string }>>`SELECT "role" FROM "TeamMembership" WHERE "userId" = ${req.userId!} AND "teamId" = ${req.team!.id} AND "archivedAt" IS NULL FOR UPDATE`
    if (members[0]?.role !== "TEAM_ADMIN") throw new AppError(403, "Solo un administrador puede rechazar")
    await tx.$queryRaw`SELECT "id" FROM "PropuestaLogro" WHERE "id" = ${id} AND "teamId" = ${req.team!.id} FOR UPDATE`
    const existing = await tx.propuestaLogro.findFirst({ where: { id, teamId: req.team!.id } })
    if (!existing) throw new AppError(404, "Propuesta no encontrada")
    if (existing.status !== "PENDING") throw new AppError(409, "La propuesta ya fue procesada")
    await lockMediaJobCoordination(tx)
    await cancelActiveTargetJobs(tx, imageTargetKey({ kind: "proposal", teamId: req.team!.id, id }))
    await tx.propuestaLogro.update({ where: { id }, data: { status: "REJECTED", reviewedAt: new Date(), rejectionReason: req.body.reason, imageRepairAllowed: false } })
    await recordPlayerNotification(tx, existing.teamId, existing.userId, "PROPOSAL_REJECTED", id, existing.createdAt)
    return tx.propuestaLogro.findUniqueOrThrow({ where: { id }, include: adminInclude(req.team!.id) })
  })
  getRuntime()?.wake()
  const masks = await proposalMasks([proposal])
  res.json(withContextualUser(proposal, req.team!.identityDisplayMode, masks.fields.get(proposal.id), proposal.logro ? masks.logroFields.get(proposal.logro.id) : undefined, proposal.originVersionId === null ? null : masks.configurations.get(proposal.originVersionId) ?? null))
})

return router
}

export default createPropuestasRouter()
