-- Los assets previos conservan su equipo; ningún avatar necesita un tenant ficticio.
ALTER TABLE "MediaAsset" ALTER COLUMN "teamId" DROP NOT NULL;
ALTER TABLE "MediaAsset" ADD COLUMN "globalOwnerId" INTEGER;
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_scope_exclusive" CHECK (("teamId" IS NULL) <> ("globalOwnerId" IS NULL));
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_globalOwnerId_fkey" FOREIGN KEY ("globalOwnerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "MediaAsset_globalOwnerId_id_key" ON "MediaAsset"("globalOwnerId", "id");
ALTER TABLE "User" ADD COLUMN "avatarAssetId" UUID;
CREATE UNIQUE INDEX "User_id_avatarAssetId_key" ON "User"("id", "avatarAssetId");
ALTER TABLE "User" ADD CONSTRAINT "User_id_avatarAssetId_fkey" FOREIGN KEY ("id", "avatarAssetId") REFERENCES "MediaAsset"("globalOwnerId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "TeamMembership" ADD COLUMN "avatarAssetId" UUID;
CREATE UNIQUE INDEX "TeamMembership_teamId_avatarAssetId_key" ON "TeamMembership"("teamId", "avatarAssetId");
ALTER TABLE "TeamMembership" ADD CONSTRAINT "TeamMembership_teamId_avatarAssetId_fkey" FOREIGN KEY ("teamId", "avatarAssetId") REFERENCES "MediaAsset"("teamId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
