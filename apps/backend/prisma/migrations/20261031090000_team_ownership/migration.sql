ALTER TABLE "Team" ADD COLUMN "ownerUserId" INTEGER;
ALTER TABLE "Team" ADD CONSTRAINT "Team_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Team_ownerUserId_idx" ON "Team"("ownerUserId");
UPDATE "Team" t SET "ownerUserId" = a."userId"
FROM (SELECT "teamId", MIN("userId") AS "userId" FROM "TeamMembership" WHERE "role" = 'TEAM_ADMIN' AND "archivedAt" IS NULL GROUP BY "teamId" HAVING COUNT(*) = 1) a
WHERE t."id" = a."teamId";
