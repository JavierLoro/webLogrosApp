import type { PlayerNotificationKind, Prisma } from "@prisma/client"
import prisma from "./prisma"
import { AppError } from "../errors/AppError"
import { blockedCopyFields, blockedInheritedText } from "./communityContent"
import { playerNotificationsReady } from "./playerNotificationEvents"

const titles: Record<PlayerNotificationKind, string> = {
  ACHIEVEMENT_GRANTED: "Has conseguido un logro",
  ACHIEVEMENT_REVOKED: "Se ha retirado un logro",
  POINTS_CORRECTED: "Se han corregido tus puntos",
  CLAIM_ACCEPTED: "Reclamación aprobada",
  CLAIM_REJECTED: "Reclamación rechazada",
  PROPOSAL_ACCEPTED: "Propuesta añadida al catálogo",
  PROPOSAL_REJECTED: "Propuesta rechazada",
  COMMUNITY_APPROVED: "Propuesta de Comunidad aprobada",
  COMMUNITY_REJECTED: "Propuesta de Comunidad rechazada",
  ADMIN_CLAIM_CREATED: "Nueva reclamación de un logro",
  ADMIN_PROPOSAL_CREATED: "Nueva propuesta de logro",
  ADMIN_COMMUNITY_CREATED: "Nueva propuesta de Comunidad",
  ADMIN_COPY_NOTICE: "Contenido heredado retirado",
}
const levels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }
export type NotificationScope = "PERSONAL" | "MANAGEMENT"
const personalKinds: PlayerNotificationKind[] = ["ACHIEVEMENT_GRANTED", "ACHIEVEMENT_REVOKED", "POINTS_CORRECTED", "CLAIM_ACCEPTED", "CLAIM_REJECTED", "PROPOSAL_ACCEPTED", "PROPOSAL_REJECTED", "COMMUNITY_APPROVED", "COMMUNITY_REJECTED"]
const scopeWhere = (scope: NotificationScope): Prisma.PlayerNotificationWhereInput => ({ kind: scope === "PERSONAL" ? { in: personalKinds } : { notIn: personalKinds } })
// 📚 Ser dueño del recibo no conserva privilegios: Gestión exige también el rol vigente del equipo.
const owned = (userId: number): Prisma.PlayerNotificationWhereInput => ({ membership: { userId, archivedAt: null }, OR: [{ kind: { in: personalKinds } }, { membership: { role: "TEAM_ADMIN" } }] })

async function requireReady(tx: Prisma.TransactionClient) {
  if (!await playerNotificationsReady(tx)) throw new AppError(503, "Las notificaciones todavía no están disponibles")
}

export async function notificationSummary(tx: Prisma.TransactionClient, userId: number) {
  const where = owned(userId)
  const [counts, latest, managers] = await Promise.all([
    tx.playerNotification.groupBy({ by: ["kind"], where: { ...where, readAt: null }, _count: { _all: true } }),
    tx.playerNotification.findFirst({ where, orderBy: { id: "desc" }, select: { id: true } }),
    tx.teamMembership.count({ where: { userId, archivedAt: null, role: "TEAM_ADMIN" } }),
  ])
  const unreadByScope = { PERSONAL: 0, MANAGEMENT: 0 }
  for (const row of counts) unreadByScope[personalKinds.includes(row.kind) ? "PERSONAL" : "MANAGEMENT"] += row._count._all
  return { unread: unreadByScope.PERSONAL + unreadByScope.MANAGEMENT, latestId: latest?.id ?? null, unreadByScope, canManage: managers > 0 }
}

export async function readNotificationSummary(userId: number) {
  return prisma.$transaction(async tx => { await requireReady(tx); return notificationSummary(tx, userId) }, { isolationLevel: "RepeatableRead" })
}

// 📚 Paginamos en SQL antes de resolver fuentes; todas las consultas de la página comparten una instantánea.
export async function readPlayerNotifications(userId: number, before: number | undefined, limit: number, scope: NotificationScope = "PERSONAL") {
  return prisma.$transaction(async tx => {
    await requireReady(tx)
    const [summary, rows] = await Promise.all([
      notificationSummary(tx, userId),
      tx.playerNotification.findMany({ where: { ...owned(userId), ...scopeWhere(scope), ...(before ? { id: { lt: before } } : {}) }, orderBy: { id: "desc" }, take: limit + 1, include: { membership: { select: { teamId: true, team: { select: { slug: true, nombre: true } } } } } }),
    ])
    if (scope === "MANAGEMENT" && !summary.canManage) throw new AppError(403, "Ya no administras ningún equipo")
    const page = rows.slice(0, limit), ids = (prefix: string) => page.filter(row => row.kind.startsWith(prefix)).map(row => row.sourceId)
    const adminTeams = page.filter(row => row.kind.startsWith("ADMIN_")).map(row => row.membership.teamId)
    const [events, claims, proposals, community, adminClaims, adminProposals, adminCommunity, notices] = await Promise.all([
      tx.achievementEvent.findMany({ where: { id: { in: [...ids("ACHIEVEMENT"), ...ids("POINTS")] }, route: { userId } }, include: { route: true } }),
      tx.solicitudLogro.findMany({ where: { id: { in: ids("CLAIM") }, userId } }),
      tx.propuestaLogro.findMany({ where: { id: { in: ids("PROPOSAL") }, userId } }),
      tx.communityProposal.findMany({ where: { id: { in: ids("COMMUNITY") }, proposerId: userId } }),
      tx.solicitudLogro.findMany({ where: { id: { in: ids("ADMIN_CLAIM") }, logro: { teamId: { in: adminTeams } } } }),
      tx.propuestaLogro.findMany({ where: { id: { in: ids("ADMIN_PROPOSAL") }, teamId: { in: adminTeams } } }),
      tx.communityProposal.findMany({ where: { id: { in: ids("ADMIN_COMMUNITY") }, teamId: { in: adminTeams } } }),
      tx.communityCopyNotice.findMany({ where: { id: { in: ids("ADMIN_COPY") }, copy: { adoption: { teamId: { in: adminTeams } } } }, include: { copy: { include: { logro: true } } } }),
    ])
    const logroIds = [...events.map(row => row.route.logroId), ...claims.map(row => row.logroId), ...adminClaims.map(row => row.logroId), ...[...proposals, ...adminProposals].flatMap(row => row.logroId ? [row.logroId] : []), ...community.flatMap(row => [row.resultLogroId, row.logroId].filter((id): id is number => id !== null))]
    const logros = await tx.logro.findMany({ where: { id: { in: logroIds }, teamId: { in: page.map(row => row.membership.teamId) } }, include: { _count: { select: { obtenidos: true } } } })
    const [masks, proposalMasks, adminProposalMasks, noticeFields] = await Promise.all([
      blockedInheritedText(tx, logros), blockedInheritedText(tx, proposals), blockedInheritedText(tx, adminProposals),
      Promise.all(notices.map(async notice => {
        const blocked = await blockedCopyFields(tx, notice.copy.logro.teamId, notice.copy.logroId)
        return [notice.id, Array.isArray(notice.affectedFields) ? notice.affectedFields.filter(field => typeof field === "string" && blocked.includes(field as typeof blocked[number])) : []] as const
      })),
    ])
    const fieldsByNotice = new Map(noticeFields)
    const names = new Map(logros.map(row => [row.id, { teamId: row.teamId, adminName: masks.get(row.id)?.includes("NOMBRE") ? "Contenido retirado" : row.nombre, name: row.isSecret && !row._count.obtenidos ? "Logro secreto" : masks.get(row.id)?.includes("NOMBRE") ? "Contenido retirado" : row.nombre, available: row.retiredAt === null && (!row.isSecret || row._count.obtenidos > 0) }]))
    const items = page.map(row => {
      const base = `/equipos/${encodeURIComponent(row.membership.team.slug)}`
      let text = "", href: string | null = null
      let status: "PENDING" | "RESOLVED" | "UNAVAILABLE" | null = row.kind.startsWith("ADMIN_") ? "UNAVAILABLE" : null
      if (row.kind === "ADMIN_CLAIM_CREATED") {
        const claim = adminClaims.find(value => value.id === row.sourceId), achievement = claim ? names.get(claim.logroId) : null
        if (claim && achievement?.teamId === row.membership.teamId) {
          text = achievement.adminName; status = claim.status === "PENDING" ? "PENDING" : "RESOLVED"
          href = `${base}/admin/solicitudes/${claim.id}?seasonId=${claim.seasonId ?? "current"}`
        }
      } else if (row.kind === "ADMIN_PROPOSAL_CREATED") {
        const proposal = adminProposals.find(value => value.id === row.sourceId && value.teamId === row.membership.teamId)
        if (proposal) {
          text = adminProposalMasks.get(proposal.id)?.includes("NOMBRE") ? "Contenido retirado" : proposal.nombre
          status = proposal.status === "PENDING" ? "PENDING" : "RESOLVED"; href = `${base}/admin/propuestas/${proposal.id}`
        }
      } else if (row.kind === "ADMIN_COMMUNITY_CREATED") {
        const proposal = adminCommunity.find(value => value.id === row.sourceId && value.teamId === row.membership.teamId)
        if (proposal) {
          text = `${proposal.kind === "ADOPT" ? "Incorporación" : "Publicación"} · Propuesta #${proposal.id}`
          status = proposal.status === "PENDING" ? "PENDING" : "RESOLVED"; href = `${base}/admin#propuestas-comunidad`
        }
      } else if (row.kind === "ADMIN_COPY_NOTICE") {
        const notice = notices.find(value => value.id === row.sourceId && value.copy.logro.teamId === row.membership.teamId)
        if (notice) {
          const fields = fieldsByNotice.get(notice.id) ?? [], labels: Record<string, string> = { NOMBRE: "nombre", DESCRIPCION: "descripción", CRITERIOS: "criterios", IMAGEN: "imagen" }
          const pending = !notice.acknowledgedAt && !notice.copy.retiredAt && !notice.copy.logro.retiredAt && fields.length > 0
          text = fields.map(field => labels[String(field)] ?? "contenido").join(", ")
          status = pending ? "PENDING" : "RESOLVED"
          if (pending) href = `${base}/admin#avisos-comunidad`
          else if (!notice.copy.logro.retiredAt) href = `${base}/admin/logros/${notice.copy.logroId}/editar`
        }
      } else if (row.kind.startsWith("ACHIEVEMENT") || row.kind === "POINTS_CORRECTED") {
        const event = events.find(value => value.id === row.sourceId), achievement = event ? names.get(event.route.logroId) : null
        if (event && achievement?.teamId === row.membership.teamId) {
          text = achievement.name
          if (event.level && achievement.available) text += ` · ${levels[event.level]}`
          const delta = event.action === "GRANT" ? (event.afterValue ?? 0) - (event.beforeValue ?? 0) : event.pointsDelta
          if (achievement.available && delta !== 0) text += ` · ${delta > 0 ? "+" : ""}${delta} puntos`
          if (achievement.available) href = `${base}/logros?logro=${event.route.logroId}&seasonId=${event.route.seasonId ?? "current"}`
        }
      } else if (row.kind.startsWith("CLAIM")) {
        const claim = claims.find(value => value.id === row.sourceId), achievement = claim ? names.get(claim.logroId) : null
        if (claim && achievement?.teamId === row.membership.teamId) { text = achievement.name; href = `${base}/solicitudes?tipo=solicitud&detalle=${claim.id}&seasonId=${claim.seasonId ?? "current"}` }
      } else if (row.kind.startsWith("PROPOSAL")) {
        const proposal = proposals.find(value => value.id === row.sourceId && value.teamId === row.membership.teamId)
        // 📚 Resolvemos el texto ahora: una moderación o un cambio a secreto también protege avisos anteriores.
        if (proposal) { text = proposal.logroId ? names.get(proposal.logroId)?.name ?? "Propuesta de logro" : proposalMasks.get(proposal.id)?.includes("NOMBRE") ? "Contenido retirado" : proposal.nombre; href = `${base}/solicitudes?pestana=propuestas&tipo=propuesta&detalle=${proposal.id}` }
      } else if (community.some(value => value.id === row.sourceId && value.teamId === row.membership.teamId)) { text = `Propuesta #${row.sourceId}`; href = `${base}/solicitudes#propuestas-comunidad` }
      return { id: row.id, kind: row.kind, createdAt: row.createdAt, readAt: row.readAt, team: row.membership.team, title: titles[row.kind], text, href, status }
    })
    return { ...summary, scope, scopeUnread: summary.unreadByScope[scope], items, nextBefore: rows.length > limit ? page[page.length - 1].id : null }
  }, { isolationLevel: "RepeatableRead" })
}

// 📚 El dueño se filtra en la escritura: adivinar un ID ajeno no confirma su existencia ni modifica su lectura.
export async function markPlayerNotifications(userId: number, id: number, all: boolean, scope: NotificationScope = "PERSONAL") {
  await prisma.$transaction(async tx => {
    await requireReady(tx)
    if (all && scope === "MANAGEMENT" && !await tx.teamMembership.count({ where: { userId, role: "TEAM_ADMIN", archivedAt: null } })) throw new AppError(403, "Ya no administras ningún equipo")
    if (!all && !await tx.playerNotification.findFirst({ where: { ...owned(userId), id }, select: { id: true } })) throw new AppError(404, "Notificación no encontrada")
    await tx.playerNotification.updateMany({ where: { ...owned(userId), ...(all ? scopeWhere(scope) : {}), id: all ? { lte: id } : id, readAt: null }, data: { readAt: new Date() } })
  })
}

// 📚 Solo borramos recibos propios autorizados hasta el corte: limpiar no modifica fuentes ni avisos de otros destinatarios.
export async function clearPlayerNotifications(userId: number, throughId: number, scope: NotificationScope = "PERSONAL") {
  await prisma.$transaction(async tx => {
    await requireReady(tx)
    if (scope === "MANAGEMENT" && !await tx.teamMembership.count({ where: { userId, role: "TEAM_ADMIN", archivedAt: null } })) throw new AppError(403, "Ya no administras ningún equipo")
    await tx.playerNotification.deleteMany({ where: { ...owned(userId), ...scopeWhere(scope), id: { lte: throughId } } })
  })
}
