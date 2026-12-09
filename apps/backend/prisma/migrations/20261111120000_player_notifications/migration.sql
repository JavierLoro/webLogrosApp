CREATE TYPE "PlayerNotificationKind" AS ENUM (
  'ACHIEVEMENT_GRANTED', 'ACHIEVEMENT_REVOKED', 'POINTS_CORRECTED',
  'CLAIM_ACCEPTED', 'CLAIM_REJECTED', 'PROPOSAL_ACCEPTED', 'PROPOSAL_REJECTED',
  'COMMUNITY_APPROVED', 'COMMUNITY_REJECTED'
);

-- 📚 El aviso se confirma con su operación; eliminar una ficha elimina sus avisos, sin alterar el dominio.
CREATE TABLE "PlayerNotification" (
  "id" SERIAL PRIMARY KEY,
  "membershipId" INTEGER NOT NULL REFERENCES "TeamMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind" "PlayerNotificationKind" NOT NULL,
  "sourceId" INTEGER NOT NULL CHECK ("sourceId" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "PlayerNotification_kind_sourceId_key" ON "PlayerNotification"("kind", "sourceId");
CREATE INDEX "PlayerNotification_membershipId_id_idx" ON "PlayerNotification"("membershipId", "id");
CREATE INDEX "PlayerNotification_membershipId_readAt_idx" ON "PlayerNotification"("membershipId", "readAt");
