-- El logo es opcional; ningún equipo ni asset existente cambia de propietario.
ALTER TABLE "Team" ADD COLUMN "logoAssetId" UUID;
CREATE UNIQUE INDEX "Team_id_logoAssetId_key" ON "Team"("id", "logoAssetId");
ALTER TABLE "Team" ADD CONSTRAINT "Team_id_logoAssetId_fkey"
  FOREIGN KEY ("id", "logoAssetId") REFERENCES "MediaAsset"("teamId", "id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
