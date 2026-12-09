BEGIN;
ALTER TYPE "PlayerNotificationKind" ADD VALUE 'ADMIN_CLAIM_CREATED';
ALTER TYPE "PlayerNotificationKind" ADD VALUE 'ADMIN_PROPOSAL_CREATED';
ALTER TYPE "PlayerNotificationKind" ADD VALUE 'ADMIN_COMMUNITY_CREATED';
ALTER TYPE "PlayerNotificationKind" ADD VALUE 'ADMIN_COPY_NOTICE';
-- 📚 Un evento llega a varios admins; cada ficha mantiene su lectura y su deduplicación.
CREATE UNIQUE INDEX "PlayerNotification_membershipId_kind_sourceId_key" ON "PlayerNotification"("membershipId", "kind", "sourceId");
DROP INDEX "PlayerNotification_kind_sourceId_key";
COMMIT;
