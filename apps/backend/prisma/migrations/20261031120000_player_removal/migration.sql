-- Las filas previas siguen siendo actuales; no se transforma ni elimina ningún dato de negocio.
ALTER TABLE "Season" ADD COLUMN "rankingSnapshot" JSONB;
ALTER TABLE "UserLogro" ADD COLUMN "retiredAt" TIMESTAMP(3);
ALTER TABLE "SolicitudLogro" ADD COLUMN "authorAlias" TEXT;
ALTER TABLE "PropuestaLogro" ADD COLUMN "authorAlias" TEXT;
-- Unicidad de la generación vigente: las concesiones retiradas permanecen auditables.
DROP INDEX "UserLogro_permanent_award_key";
DROP INDEX "UserLogro_seasonal_award_key";
CREATE UNIQUE INDEX "UserLogro_permanent_award_key" ON "UserLogro"("userId", "logroId")
  WHERE "seasonId" IS NULL AND "retiredAt" IS NULL;
CREATE UNIQUE INDEX "UserLogro_seasonal_award_key" ON "UserLogro"("userId", "logroId", "seasonId")
  WHERE "seasonId" IS NOT NULL AND "retiredAt" IS NULL;
ALTER TYPE "SolicitudLogroStatus" ADD VALUE 'CANCELED';
ALTER TYPE "PropuestaLogroStatus" ADD VALUE 'CANCELED';
