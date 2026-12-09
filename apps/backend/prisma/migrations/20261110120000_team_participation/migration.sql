-- 📚 Una fila por ficha, sin diario de visitas; el FK conserva el aislamiento y reinicia al eliminar la membresía.
CREATE TABLE "TeamParticipation" (
  "membershipId" INTEGER PRIMARY KEY REFERENCES "TeamMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "lastWeek" INTEGER NOT NULL,
  "current" INTEGER NOT NULL CHECK ("current" > 0),
  "best" INTEGER NOT NULL CHECK ("best" >= "current"),
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
