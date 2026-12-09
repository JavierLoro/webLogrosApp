-- Estadísticas propias por equipo/temporada. La migración no crea filas de datos.
CREATE TYPE "StatisticAchievementMode" AS ENUM ('THRESHOLD', 'MAXIMUM');

CREATE TABLE "TeamStatistic" (
  "id" SERIAL NOT NULL,
  "teamId" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamStatistic_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TeamStatistic_teamId_name_key" ON "TeamStatistic"("teamId", "name");
CREATE UNIQUE INDEX "TeamStatistic_teamId_id_key" ON "TeamStatistic"("teamId", "id");
CREATE INDEX "TeamStatistic_teamId_archivedAt_sortOrder_idx" ON "TeamStatistic"("teamId", "archivedAt", "sortOrder");
ALTER TABLE "TeamStatistic" ADD CONSTRAINT "TeamStatistic_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TeamStatisticValue" (
  "id" SERIAL NOT NULL,
  "teamId" INTEGER NOT NULL,
  "statisticId" INTEGER NOT NULL,
  "userId" INTEGER NOT NULL,
  "membershipId" INTEGER,
  "seasonId" INTEGER NOT NULL,
  "value" DECIMAL(20,4) NOT NULL,
  "previousValue" DECIMAL(20,4),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "updatedById" INTEGER NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "TeamStatisticValue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TeamStatisticValue_statisticId_userId_seasonId_membershipId_key" ON "TeamStatisticValue"("statisticId", "userId", "seasonId", "membershipId");
CREATE INDEX "TeamStatisticValue_userId_seasonId_idx" ON "TeamStatisticValue"("userId", "seasonId");
CREATE INDEX "TeamStatisticValue_statisticId_seasonId_value_idx" ON "TeamStatisticValue"("statisticId", "seasonId", "value");
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_statisticId_fkey" FOREIGN KEY ("statisticId") REFERENCES "TeamStatistic"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "TeamMembership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "AchievementStatisticLink" (
  "id" SERIAL NOT NULL,
  "teamId" INTEGER NOT NULL,
  "logroId" INTEGER NOT NULL,
  "statisticId" INTEGER NOT NULL,
  "mode" "StatisticAchievementMode" NOT NULL,
  "threshold" DECIMAL(20,4),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AchievementStatisticLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AchievementStatisticLink_logroId_key" ON "AchievementStatisticLink"("logroId");
CREATE UNIQUE INDEX "AchievementStatisticLink_teamId_id_key" ON "AchievementStatisticLink"("teamId", "id");
CREATE INDEX "AchievementStatisticLink_statisticId_mode_idx" ON "AchievementStatisticLink"("statisticId", "mode");
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_logroId_fkey" FOREIGN KEY ("logroId") REFERENCES "Logro"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_statisticId_fkey" FOREIGN KEY ("statisticId") REFERENCES "TeamStatistic"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 📚 Estas claves compuestas también impiden cruces de tenant en escrituras SQL fuera del servidor.
CREATE UNIQUE INDEX "Season_teamId_id_key" ON "Season"("teamId", "id");
CREATE UNIQUE INDEX "Logro_teamId_id_key" ON "Logro"("teamId", "id");
CREATE UNIQUE INDEX "TeamMembership_teamId_userId_id_key" ON "TeamMembership"("teamId", "userId", "id");
CREATE UNIQUE INDEX "TeamStatisticValue_teamId_id_key" ON "TeamStatisticValue"("teamId", "id");
CREATE INDEX "TeamStatisticValue_membershipId_statisticId_seasonId_idx" ON "TeamStatisticValue"("membershipId", "statisticId", "seasonId");
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_tenant_statistic_fkey" FOREIGN KEY ("teamId", "statisticId") REFERENCES "TeamStatistic"("teamId", "id") ON DELETE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_tenant_season_fkey" FOREIGN KEY ("teamId", "seasonId") REFERENCES "Season"("teamId", "id") ON DELETE RESTRICT;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_tenant_member_fkey" FOREIGN KEY ("teamId", "userId", "membershipId") REFERENCES "TeamMembership"("teamId", "userId", "id") ON DELETE SET NULL ("membershipId");
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_tenant_statistic_fkey" FOREIGN KEY ("teamId", "statisticId") REFERENCES "TeamStatistic"("teamId", "id") ON DELETE CASCADE;
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_tenant_logro_fkey" FOREIGN KEY ("teamId", "logroId") REFERENCES "Logro"("teamId", "id") ON DELETE CASCADE;
ALTER TABLE "TeamStatisticValue" ADD CONSTRAINT "TeamStatisticValue_nonnegative_check" CHECK ("value" >= 0 AND ("previousValue" IS NULL OR "previousValue" >= 0));
ALTER TABLE "AchievementStatisticLink" ADD CONSTRAINT "AchievementStatisticLink_threshold_check" CHECK (("mode" = 'MAXIMUM' AND "threshold" IS NULL) OR ("mode" = 'THRESHOLD' AND ("threshold" IS NULL OR "threshold" > 0)));
