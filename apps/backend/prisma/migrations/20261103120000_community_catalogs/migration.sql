-- Los equipos y solicitudes anteriores quedan sin deporte hasta su elección explícita.
CREATE TABLE "CommunitySport" ("id" TEXT PRIMARY KEY, "nombre" TEXT NOT NULL UNIQUE);
CREATE TABLE "CommunityCategory" ("id" TEXT PRIMARY KEY, "nombre" TEXT NOT NULL UNIQUE);
INSERT INTO "CommunitySport" ("id", "nombre") VALUES
  ('futbol', 'Fútbol'), ('baloncesto', 'Baloncesto'), ('voleibol', 'Voleibol'),
  ('balonmano', 'Balonmano'), ('rugby', 'Rugby'), ('ultimate', 'Ultimate');
INSERT INTO "CommunityCategory" ("id", "nombre") VALUES
  ('equipo', 'Equipo'), ('tecnica', 'Técnica'), ('esfuerzo', 'Esfuerzo'),
  ('competicion', 'Competición'), ('constancia', 'Constancia');
ALTER TABLE "Team" ADD COLUMN "deporteId" TEXT;
ALTER TABLE "TeamRequest" ADD COLUMN "deporteId" TEXT;
ALTER TABLE "Team" ADD CONSTRAINT "Team_deporteId_fkey" FOREIGN KEY ("deporteId") REFERENCES "CommunitySport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamRequest" ADD CONSTRAINT "TeamRequest_deporteId_fkey" FOREIGN KEY ("deporteId") REFERENCES "CommunitySport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
