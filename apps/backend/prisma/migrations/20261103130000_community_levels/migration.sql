-- 📚 Solo se reconstruye el valor visible actual; no se inventa un nivel ni un actor.
ALTER TYPE "AchievementKind" ADD VALUE IF NOT EXISTS 'LEVELLED';
ALTER TABLE "Logro" DROP CONSTRAINT "Logro_kind_target_check";
ALTER TABLE "Logro" ADD CONSTRAINT "Logro_kind_target_check" CHECK (
  ("kind"::text = 'STANDARD' AND "targetValue" IS NULL) OR
  ("kind"::text = 'PROGRESSIVE' AND "targetValue" IS NOT NULL AND "targetValue" > 0) OR
  ("kind"::text = 'LEVELLED' AND "targetValue" IS NULL)
);
ALTER TABLE "Logro" ADD COLUMN "authorUserId" INTEGER, ADD COLUMN "sharedImageAssetId" UUID;
ALTER TABLE "Logro" ADD CONSTRAINT "Logro_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Logro" ADD CONSTRAINT "Logro_sharedImageAssetId_fkey" FOREIGN KEY ("sharedImageAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
UPDATE "Logro" l SET "authorUserId" = p."userId" FROM "PropuestaLogro" p WHERE p."logroId" = l."id";
UPDATE "Logro" l SET "authorUserId" = d."userId" FROM "AchievementDraft" d
WHERE d."purpose" = 'DIRECT' AND d."status" = 'PUBLISHED' AND d."resultId" = l."id" AND d."teamId" = l."teamId"
  AND l."authorUserId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "AchievementDraft" other WHERE other."purpose" = 'DIRECT' AND other."status" = 'PUBLISHED' AND other."resultId" = l."id" AND other."teamId" = l."teamId" AND other."userId" <> d."userId");
ALTER TABLE "UserLogro" ADD COLUMN "awardedPoints" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "routeId" INTEGER;
UPDATE "UserLogro" u SET "awardedPoints" = l."puntos" FROM "Logro" l WHERE l."id" = u."logroId";
CREATE TYPE "AchievementLevelName" AS ENUM ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM');
CREATE TYPE "AchievementEventAction" AS ENUM ('GRANT', 'REVOKE', 'CORRECT_POINTS', 'CORRECT_PROGRESS');
CREATE TYPE "CommunityPublicationStatus" AS ENUM ('PUBLISHED', 'WITHDRAWN', 'MODERATED', 'REHABILITATION_PENDING');
CREATE TYPE "CommunityReportStatus" AS ENUM ('PENDING', 'DISMISSED', 'WITHDRAWN');
CREATE TYPE "CommunityReviewAction" AS ENUM ('WITHDRAW', 'REHABILITATION_REQUEST', 'REHABILITATE', 'REJECT_REHABILITATION');
CREATE TYPE "CommunityContentField" AS ENUM ('NOMBRE', 'DESCRIPCION', 'CRITERIOS', 'IMAGEN');

CREATE TABLE "AchievementLevel" (
  "logroId" INTEGER NOT NULL REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "level" "AchievementLevelName" NOT NULL, "targetValue" INTEGER NOT NULL CHECK ("targetValue" > 0),
  "totalPoints" INTEGER NOT NULL CHECK ("totalPoints" >= 0), PRIMARY KEY ("logroId", "level")
);
CREATE TABLE "AchievementRoute" (
  "id" SERIAL PRIMARY KEY, "logroId" INTEGER NOT NULL REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "seasonId" INTEGER REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "scope" "AchievementScope" NOT NULL, "generation" INTEGER NOT NULL, "currentValue" INTEGER NOT NULL DEFAULT 0 CHECK ("currentValue" >= 0),
  "sourceRouteId" INTEGER REFERENCES "AchievementRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "endedAt" TIMESTAMP(3),
  CONSTRAINT "AchievementRoute_scope_check" CHECK (("scope" = 'PERMANENT' AND "seasonId" IS NULL) OR ("scope" = 'SEASONAL' AND "seasonId" IS NOT NULL)),
  UNIQUE ("logroId", "userId", "generation")
);
CREATE UNIQUE INDEX "AchievementRoute_active_permanent_key" ON "AchievementRoute" ("logroId", "userId") WHERE "seasonId" IS NULL AND "endedAt" IS NULL;
CREATE UNIQUE INDEX "AchievementRoute_active_seasonal_key" ON "AchievementRoute" ("logroId", "userId", "seasonId") WHERE "seasonId" IS NOT NULL AND "endedAt" IS NULL;
ALTER TABLE "UserLogro" ADD CONSTRAINT "UserLogro_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "AchievementRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DROP INDEX "UserLogro_permanent_award_key";
DROP INDEX "UserLogro_seasonal_award_key";
CREATE UNIQUE INDEX "UserLogro_permanent_award_key" ON "UserLogro" ("userId", "logroId") WHERE "seasonId" IS NULL AND "retiredAt" IS NULL AND "routeId" IS NULL;
CREATE UNIQUE INDEX "UserLogro_seasonal_award_key" ON "UserLogro" ("userId", "logroId", "seasonId") WHERE "seasonId" IS NOT NULL AND "retiredAt" IS NULL AND "routeId" IS NULL;
CREATE UNIQUE INDEX "UserLogro_route_award_key" ON "UserLogro" ("routeId") WHERE "routeId" IS NOT NULL AND "retiredAt" IS NULL;
CREATE TABLE "AchievementEvent" (
  "id" SERIAL PRIMARY KEY, "routeId" INTEGER NOT NULL REFERENCES "AchievementRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "action" "AchievementEventAction" NOT NULL, "level" "AchievementLevelName", "pointsDelta" INTEGER NOT NULL DEFAULT 0,
  "beforeValue" INTEGER, "afterValue" INTEGER, "reason" TEXT, "operationKey" TEXT NOT NULL UNIQUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AchievementEvent_routeId_createdAt_idx" ON "AchievementEvent" ("routeId", "createdAt");
CREATE TABLE "SeasonRankingRevision" (
  "id" SERIAL PRIMARY KEY, "seasonId" INTEGER NOT NULL REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL, "snapshot" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("seasonId", "revision")
);

CREATE TABLE "CommunityPublication" (
  "id" SERIAL PRIMARY KEY, "logroId" INTEGER NOT NULL UNIQUE REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "status" "CommunityPublicationStatus" NOT NULL DEFAULT 'PUBLISHED', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "signatureOptIn" BOOLEAN NOT NULL DEFAULT false, "variationOfVersionId" INTEGER
);
CREATE TABLE "CommunityVersion" (
  "id" SERIAL PRIMARY KEY, "publicationId" INTEGER NOT NULL REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "version" INTEGER NOT NULL, "definition" JSONB NOT NULL, "imageAssetId" UUID NOT NULL REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "isGeneral" BOOLEAN NOT NULL DEFAULT false, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("publicationId", "version")
);
ALTER TABLE "CommunityPublication" ADD CONSTRAINT "CommunityPublication_variationOfVersionId_fkey" FOREIGN KEY ("variationOfVersionId") REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TABLE "CommunityVersionSport" (
  "versionId" INTEGER NOT NULL REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "sportId" TEXT NOT NULL REFERENCES "CommunitySport"("id") ON DELETE RESTRICT ON UPDATE CASCADE, PRIMARY KEY ("versionId", "sportId")
);
CREATE TABLE "CommunityVersionCategory" (
  "versionId" INTEGER NOT NULL REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "categoryId" TEXT NOT NULL REFERENCES "CommunityCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE, PRIMARY KEY ("versionId", "categoryId")
);
CREATE TABLE "CommunityAdoption" (
  "id" SERIAL PRIMARY KEY, "publicationId" INTEGER NOT NULL REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "teamId" INTEGER NOT NULL REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "firstAdoptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE ("publicationId", "teamId")
);
CREATE TABLE "CommunityAdoptionCopy" (
  "id" SERIAL PRIMARY KEY, "adoptionId" INTEGER NOT NULL REFERENCES "CommunityAdoption"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "versionId" INTEGER NOT NULL REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "logroId" INTEGER NOT NULL UNIQUE REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "retiredAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "CommunityAdoptionCopy_active_key" ON "CommunityAdoptionCopy" ("adoptionId") WHERE "retiredAt" IS NULL;
CREATE TABLE "CommunityVote" (
  "publicationId" INTEGER NOT NULL REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "active" BOOLEAN NOT NULL DEFAULT true, "firstVotedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("publicationId", "userId")
);
CREATE TABLE "CommunityReport" (
  "id" SERIAL PRIMARY KEY, "publicationId" INTEGER NOT NULL REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "reason" TEXT NOT NULL, "comment" TEXT, "status" "CommunityReportStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reviewedAt" TIMESTAMP(3)
);
CREATE TABLE "CommunityReview" (
  "id" SERIAL PRIMARY KEY, "publicationId" INTEGER NOT NULL REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "action" "CommunityReviewAction" NOT NULL, "reason" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "CommunityCopyNotice" (
  "id" SERIAL PRIMARY KEY, "copyId" INTEGER NOT NULL REFERENCES "CommunityAdoptionCopy"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "affectedFields" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "acknowledgedAt" TIMESTAMP(3)
);
-- 📚 El contenido bloqueado sobrevive a la rehabilitación y conserva su procedencia.
CREATE TABLE "CommunityContentBlock" (
  "id" SERIAL PRIMARY KEY, "versionId" INTEGER NOT NULL REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "field" "CommunityContentField" NOT NULL, "contentHash" TEXT,
  "assetId" UUID REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommunityContentBlock_content_check" CHECK (
    ("field" = 'IMAGEN' AND "assetId" IS NOT NULL AND "contentHash" IS NULL) OR
    ("field" <> 'IMAGEN' AND "assetId" IS NULL AND "contentHash" IS NOT NULL AND length("contentHash") > 0)
  )
);
CREATE INDEX "CommunityContentBlock_versionId_field_idx" ON "CommunityContentBlock" ("versionId", "field");
CREATE INDEX "CommunityContentBlock_assetId_idx" ON "CommunityContentBlock" ("assetId");
