-- Las concesiones antiguas son hechos reales; solo un marcador nuevo de nivel usa true.
ALTER TABLE "UserLogro" ADD COLUMN "isLevelMarker" BOOLEAN NOT NULL DEFAULT false;
