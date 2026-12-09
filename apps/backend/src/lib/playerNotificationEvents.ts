import type { PlayerNotificationKind, Prisma } from "@prisma/client"

// 📚 HMR puede preceder a la migración; sin tabla no interrumpimos las operaciones anteriores.
export async function playerNotificationsReady(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<Array<{ ready: boolean }>>`SELECT to_regclass('public."PlayerNotification"') IS NOT NULL AS ready`
  return row.ready
}

// 📚 INSERT…SELECT ata el aviso a la ficha vigente; la unicidad evita duplicar un reintento.
export async function recordPlayerNotification(tx: Prisma.TransactionClient, teamId: number, userId: number, kind: PlayerNotificationKind, sourceId: number, sourceCreatedAt: Date) {
  if (!await playerNotificationsReady(tx)) return
  await tx.$executeRaw`INSERT INTO "PlayerNotification" ("membershipId", "kind", "sourceId")
    SELECT "id", ${kind}::"PlayerNotificationKind", ${sourceId} FROM "TeamMembership"
    WHERE "teamId" = ${teamId} AND "userId" = ${userId} AND "archivedAt" IS NULL AND "joinedAt" <= ${sourceCreatedAt}
    ON CONFLICT DO NOTHING`
}

// 📚 La guarda de enum permite preparar HMR antes de migrar sin interrumpir los envíos existentes.
export async function recordAdminNotifications(tx: Prisma.TransactionClient, teamId: number, actorId: number, kind: Extract<PlayerNotificationKind, `ADMIN_${string}`>, sourceId: number, sourceCreatedAt: Date) {
  const [schema] = await tx.$queryRaw<Array<{ ready: boolean }>>`SELECT EXISTS (
    SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'PlayerNotificationKind' AND e.enumlabel = 'ADMIN_COPY_NOTICE'
  ) AND to_regclass('public."PlayerNotification_membershipId_kind_sourceId_key"') IS NOT NULL
    AND to_regclass('public."PlayerNotification_kind_sourceId_key"') IS NULL AS ready`
  if (!schema.ready) return
  // 📚 Cada destinatario conserva su recibo; rol/acceso también se revalidan al leer y marcar.
  await tx.$executeRaw`INSERT INTO "PlayerNotification" ("membershipId", "kind", "sourceId")
    SELECT "id", ${kind}::"PlayerNotificationKind", ${sourceId} FROM "TeamMembership"
    WHERE "teamId" = ${teamId} AND "userId" <> ${actorId} AND "archivedAt" IS NULL
      AND "role" = 'TEAM_ADMIN' AND "joinedAt" <= ${sourceCreatedAt}
    ON CONFLICT DO NOTHING`
}

// 📚 Centralizar junto al evento cubre premios manuales, niveles y automatismos sin otro canal de puntos.
export async function createNotifiedAchievementEvent(tx: Prisma.TransactionClient, args: { data: Prisma.AchievementEventUncheckedCreateInput }, notify = true) {
  const event = await tx.achievementEvent.create(args)
  if (!notify || event.action === "CORRECT_PROGRESS" || (event.action === "CORRECT_POINTS" && event.pointsDelta === 0)) return event
  const route = await tx.achievementRoute.findUniqueOrThrow({ where: { id: event.routeId }, select: { userId: true, createdAt: true, endedAt: true, logro: { select: { teamId: true } } } })
  if (route.endedAt !== null) return event
  const kind = event.action === "GRANT" ? "ACHIEVEMENT_GRANTED" : event.action === "REVOKE" ? "ACHIEVEMENT_REVOKED" : "POINTS_CORRECTED"
  await recordPlayerNotification(tx, route.logro.teamId, route.userId, kind, event.id, route.createdAt)
  return event
}
