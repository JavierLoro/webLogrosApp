CREATE TYPE "TeamIdentityDisplayMode" AS ENUM ('ALIAS', 'NAMES');
ALTER TABLE "User" ADD COLUMN "globalAlias" TEXT, ADD COLUMN "firstSurname" TEXT, ADD COLUMN "secondSurname" TEXT;
ALTER TABLE "Team" ADD COLUMN "identityDisplayMode" "TeamIdentityDisplayMode" NOT NULL DEFAULT 'ALIAS';
ALTER TABLE "TeamMembership" ADD COLUMN "showSecondSurname" BOOLEAN NOT NULL DEFAULT false;
