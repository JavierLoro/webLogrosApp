-- La referencia conserva la procedencia sin copiar objetos ni inventar orígenes históricos.
ALTER TABLE "Logro" ADD COLUMN "originVersionId" INTEGER;
ALTER TABLE "AchievementDraft" ADD COLUMN "originVersionId" INTEGER;
ALTER TABLE "PropuestaLogro" ADD COLUMN "originVersionId" INTEGER;

ALTER TABLE "Logro" ADD CONSTRAINT "Logro_originVersionId_fkey" FOREIGN KEY ("originVersionId") REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AchievementDraft" ADD CONSTRAINT "AchievementDraft_originVersionId_fkey" FOREIGN KEY ("originVersionId") REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PropuestaLogro" ADD CONSTRAINT "PropuestaLogro_originVersionId_fkey" FOREIGN KEY ("originVersionId") REFERENCES "CommunityVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
