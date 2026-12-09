// 📚 PUNTO DE ENTRADA del backend. El orden de las líneas importa mucho aquí.

// 📚 PRIMERA línea a propósito: importar config/env dispara la validación fail-fast
//    (y carga dotenv) ANTES que nada. Si falta una variable, el proceso muere aquí,
//    antes de montar rutas o escuchar. Explícito = a prueba de refactors.
import "./config/env"
import express from "express"
import equiposRouter from "./routes/equipos"
import { globalDraftsRouter } from "./routes/drafts"
import authRouter from "./routes/auth"
import teamsRouter from "./routes/teams"
import invitationsRouter from "./routes/invitations"
import notificationsRouter from "./routes/notifications"
import { errorHandler } from "./middleware/errorHandler"
import { requireWriteOrigin } from "./middleware/mediaOrigin"
import prisma from "./lib/prisma"
import cookieParser from "cookie-parser"
import { getMediaRuntime, startMediaRuntimeFromEnv } from "./lib/mediaRuntime"
import { createAvatarRouter } from "./routes/avatars"
import { createCommunityMediaRouter } from "./routes/communityMedia"
import { createCommunityDetailRouter, createCommunityRouter } from "./routes/community"
import { createCommunityDiscoveryRouter } from "./routes/communityDiscovery"
import { createCommunityModerationRouter } from "./routes/communityModeration"
import { prepareLegacyClosedRankings } from "./lib/legacyClosedRankings"

const app = express()
// 📚 trust proxy = 1: detrás de nginx TODAS las peticiones llegan con la IP interna del proxy.
//    Esto le dice a Express que confíe en 1 salto de proxy y lea la IP real del cliente desde
//    la cabecera X-Forwarded-For. Sin esto, el rate limiter contaría a todo el mundo como una
//    sola IP (bloquearía a usuarios legítimos) y express-rate-limit avisa del riesgo al arrancar.
//    Se pone 1 y no `true`: con `true` confiaríamos en CUALQUIER X-Forwarded-For y un atacante
//    podría falsear su IP para saltarse el límite.
app.set("trust proxy", 1)
const PORT: number = 3001



// 📚 CORS MANUAL (sin librería). El navegador bloquea peticiones entre orígenes distintos
//    salvo que el servidor devuelva estas cabeceras. Permite al frontend (:3000) llamar al
//    backend (:3001) en desarrollo. En producción, nginx sirve todo bajo el mismo origen y
//    esto deja de ser necesario.
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "http://localhost:3000")
  // 📚 Las cookies cross-origin requieren permiso explícito y un origen concreto;
  // 📚 el navegador rechaza combinar credenciales con Access-Control-Allow-Origin: *.
  res.header("Access-Control-Allow-Credentials", "true")
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization, If-None-Match")
  // 📚 El navegador puede inspeccionar el validador de la imagen sin conocer S3.
  res.header("Access-Control-Expose-Headers", "ETag, Location")
  // 📚 Preflight: antes de ciertas peticiones cross-origin el navegador manda un OPTIONS
  // 📚 para comprobar también la política de credenciales. Respondemos antes de las rutas.
  if (req.method === "OPTIONS") {
    res.sendStatus(200)
    return
  }
  next()
})
app.use(requireWriteOrigin())
// 📚 express.json(): middleware que parsea el body JSON y lo deja en req.body. Sin esto,
//    req.body sería undefined. Va antes de las rutas que lo necesitan.
app.use(express.json())
// 📚 cookieParser transforma la cabecera Cookie en req.cookies. Debe ejecutarse antes
// 📚 de los routers para que authMiddleware pueda leer la cookie HttpOnly de sesión.
app.use(cookieParser())

app.get("/health", async(_req, res) => {
  try {
    // 📚 Prisma hace ping a la BD para comprobar que está viva. Si falla, lanzará error.
    await prisma.$queryRaw`SELECT 1`
    // 📚 Una conexión viva de Prisma no prueba que el runtime conserve su lock.
    // 📚 Si perdió la propiedad de la cola, no anunciamos salud completa.
    if (process.env.MEDIA_ENABLED === "true" && !getMediaRuntime()) {
      res.status(503).json({ status: "error", message: "El procesamiento de imágenes no está disponible" })
      return
    }
    res.status(200).json({ status: "ok" })
  } catch (error) {
    console.error("Error de salud:", error)
    res.status(503).json({ status: "error", message: "Error de salud del servidor" })
  }
})

app.get("/", (_req, res) => {
  res.send("Servidor funcionando")
})

// 📚 Montaje de routers bajo su prefijo: todo lo de authRouter cuelga de /auth, etc.
//    El ORDEN de los app.use define la cadena de middlewares que atraviesa cada petición.
app.use("/auth", authRouter)
app.use(globalDraftsRouter)
app.use(createAvatarRouter({ global: true, getRuntime: getMediaRuntime }))
app.use(createCommunityMediaRouter({ getRuntime: getMediaRuntime }))
app.use(createCommunityDiscoveryRouter())
app.use(createCommunityModerationRouter({ getRuntime: getMediaRuntime }))
app.use(createCommunityDetailRouter({}))
app.use("/invitaciones", invitationsRouter)
app.use("/notificaciones", notificationsRouter)
app.use("/equipos", teamsRouter)
app.use("/equipos/:slug/comunidad", createCommunityRouter({ getRuntime: getMediaRuntime }))
app.use("/equipos/:slug", equiposRouter)


// 📚 EL ÚLTIMO de la cadena: la "red" que captura los errores lanzados en las rutas de
//    arriba. Si se pusiera antes, esas rutas aún no existirían en la cadena y sus errores
//    no llegarían aquí. En Express 5 los throw async de las rutas se reenvían solos.
app.use(errorHandler)

// 📚 El composition root crea infraestructura antes de escuchar. Si media está
// 📚 activado y falla su configuración, no publicamos rutas que aparenten funcionar.
async function main(): Promise<void> {
  // 📚 Las temporadas antiguas fijan su base histórica antes de aceptar cambios que afecten a sus puntos.
  await prepareLegacyClosedRankings()
  const media = await startMediaRuntimeFromEnv()
  const server = app.listen(PORT)
  // 📚 La petición HTTP también tiene límite: no basta con limitar el tiempo de Sharp
  // 📚 si un cliente puede mantener eternamente abierta la transferencia multipart.
  server.requestTimeout = 125_000
  let stopping = false
  const shutdown = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    let closeError: Error | undefined
    const closed = new Promise<void>((resolveClosed) => {
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") closeError = error
        resolveClosed()
      })
    })
    // 📚 Primero cesan nuevas peticiones y se cierran recepciones/workers; solo
    // 📚 después desconectamos Prisma, que aún necesitan para guardar sus terminales.
    await media?.stop(() => closed)
    await closed
    await prisma.$disconnect()
    if (closeError) throw closeError
  }
  server.once("listening", () => console.log(`Servidor escuchando en http://localhost:${PORT}`))
  server.once("error", () => {
    console.error("No se pudo abrir el puerto del backend")
    void shutdown().catch(() => {}).finally(() => { process.exitCode = 1 })
  })
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdown().catch(() => {
        console.error("No se pudo completar el cierre del backend")
        process.exitCode = 1
      })
    })
  }
}

void main().catch(async () => {
  console.error("No se pudo preparar el backend; revisa la configuración y los servicios locales")
  await prisma.$disconnect()
  process.exitCode = 1
})

