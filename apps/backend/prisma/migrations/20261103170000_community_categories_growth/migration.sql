-- 📚 Migración aditiva: el catálogo global crece sin modificar ni borrar categorías ya usadas.
INSERT INTO "CommunityCategory" ("id", "nombre") VALUES
  ('comunidad', 'Comunidad'),
  ('crecimiento-equipo', 'Crecimiento de equipo'),
  ('participacion', 'Participación');
