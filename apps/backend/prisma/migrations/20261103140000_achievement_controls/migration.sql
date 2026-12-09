-- 📚 La versión detecta escritura obsoleta; la huella vincula reintentos al mismo contenido.
ALTER TABLE "AchievementRoute" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AchievementEvent" ADD COLUMN "requestFingerprint" TEXT;
ALTER TABLE "Logro" ADD COLUMN "retiredAt" TIMESTAMP(3);
CREATE TYPE "CommunityProposalKind" AS ENUM ('PUBLISH', 'ADOPT');
CREATE TYPE "CommunityProposalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELED');
-- 📚 La fotografía de una propuesta no cambia cuando se actualiza la publicación original.
CREATE TABLE "CommunityProposal" (
  "id" SERIAL PRIMARY KEY,
  "teamId" INTEGER NOT NULL REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "proposerId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "kind" "CommunityProposalKind" NOT NULL, "status" "CommunityProposalStatus" NOT NULL DEFAULT 'PENDING',
  "logroId" INTEGER REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "versionId" INTEGER REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "definition" JSONB, "classification" JSONB,
  "imageAssetId" UUID REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "expectedPublicationVersion" INTEGER,
  "resultPublicationId" INTEGER REFERENCES "CommunityPublication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "resultLogroId" INTEGER REFERENCES "Logro"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reviewedAt" TIMESTAMP(3),
  "reviewerId" INTEGER REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CommunityProposal_kind_check" CHECK (
    ("kind" = 'PUBLISH' AND "logroId" IS NOT NULL AND "definition" IS NOT NULL AND "classification" IS NOT NULL AND ("status" <> 'PENDING' OR "imageAssetId" IS NOT NULL) AND "versionId" IS NULL) OR
    ("kind" = 'ADOPT' AND "versionId" IS NOT NULL AND "logroId" IS NULL AND "definition" IS NULL AND "classification" IS NULL AND "imageAssetId" IS NULL AND "expectedPublicationVersion" IS NULL)
  ),
  CONSTRAINT "CommunityProposal_status_check" CHECK (
    ("status" = 'PENDING' AND "reviewerId" IS NULL AND "reviewedAt" IS NULL AND "resultPublicationId" IS NULL AND "resultLogroId" IS NULL) OR
    ("status" = 'APPROVED' AND "reviewerId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND (("kind" = 'PUBLISH' AND "resultPublicationId" IS NOT NULL AND "resultLogroId" IS NULL) OR ("kind" = 'ADOPT' AND "resultLogroId" IS NOT NULL AND "resultPublicationId" IS NULL))) OR
    ("status" = 'REJECTED' AND "reviewerId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "resultPublicationId" IS NULL AND "resultLogroId" IS NULL) OR
    ("status" = 'CANCELED' AND "reviewedAt" IS NOT NULL AND "resultPublicationId" IS NULL AND "resultLogroId" IS NULL)
  )
);
CREATE INDEX "CommunityProposal_teamId_status_idx" ON "CommunityProposal" ("teamId", "status");
CREATE INDEX "CommunityProposal_proposerId_idx" ON "CommunityProposal" ("proposerId");
CREATE INDEX "CommunityProposal_imageAssetId_idx" ON "CommunityProposal" ("imageAssetId");
