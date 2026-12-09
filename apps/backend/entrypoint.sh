#!/bin/sh
# 📚 Si una migración falla, no arrancamos código que espera otro esquema de datos.
set -eu
npx prisma migrate deploy
exec node dist/server.js
