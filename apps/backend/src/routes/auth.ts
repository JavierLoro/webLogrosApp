import express, { Request, Response } from "express"
// 📚 bcryptjs: hashing de contraseñas. NUNCA se guarda la contraseña en claro.
import bcrypt from "bcryptjs"
// 📚 jsonwebtoken: crea y verifica JWT (el "carnet" firmado que prueba la sesión).
import jwt from "jsonwebtoken"
import prisma from "../lib/prisma"
import { JWT_SECRET } from "../config/env"
import { validate } from "../middleware/validate"
import { registerSchema, loginSchema, ageCheckSchema } from "../schemas/auth"
import { registerLimiter, loginLimiter } from "../middleware/rateLimit"
import { clearAuthCookie, setAuthCookie } from "../lib/authCookie"
import { authMiddleware, authOnlyMiddleware } from "../middleware/auth"
import { Prisma } from "@prisma/client"
import { profileSchema } from "../schemas/profile"
import { AppError } from "../errors/AppError"
import { assertEligibleBirthDate, AGE_POLICY_VERSION } from "../lib/ageEligibility"


// 📚 Router de Express: mini-app con sus rutas, que server.ts monta bajo el prefijo /auth.
const router = express.Router()
const SECRET = JWT_SECRET

// 📚 Proyección explícita: el perfil privado incluye identidad y membresías propias,
// 📚 pero nunca hash, permisos globales ni el displayName antiguo de User.
const profileSelect = {
  id: true, email: true, firstName: true, lastName: true, globalAlias: true, firstSurname: true, secondSurname: true,
  memberships: {
    where: { archivedAt: null },
    select: { role: true, displayName: true, showSecondSurname: true, team: { select: { slug: true, nombre: true, identityDisplayMode: true } } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.UserSelect

// 📚 La cuenta se obtiene del JWT, no de un ID enviado por el navegador: esta ruta
// 📚 sirve al propietario incluso si todavía no pertenece a ningún equipo.
router.get("/profile", authMiddleware, async (req: Request, res: Response) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId! }, select: profileSelect })
  if (!user) throw new AppError(401, "Sesión no válida")
  res.json({ ...user, identitySetupRequired: !user.firstName?.trim() || !user.globalAlias || !user.firstSurname })
})

// 📚 Esta ruta es una precondición informativa: no elimina ni promete eliminar cuentas.
router.get("/account-deletion-check", authMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  // 📚 La titularidad impide borrar la cuenta, no el rol de administrador. Consultar Team
  // 📚 también protege una propiedad aunque su membresía esté ausente o sea inconsistente.
  const teams = await prisma.team.findMany({ where: { ownerUserId: req.userId! }, select: { slug: true, nombre: true }, orderBy: { id: "asc" } })
  res.json({ handoverRequired: teams.length > 0, teams: teams.map(team => ({ ...team, isOwner: true })) })
})

// 📚 PATCH modifica solo la identidad global. Los alias pertenecen a TeamMembership
// 📚 y permanecen intactos; reenviar los mismos nombres produce el mismo estado.
router.patch("/profile", authMiddleware, validate(profileSchema), async (req: Request, res: Response) => {
  const { firstName, globalAlias, firstSurname, secondSurname } = req.body
  const user = await prisma.$transaction(async tx => {
    // 📚 updateMany devuelve count=0 si la cuenta desapareció, sin convertir un JWT
    // 📚 de una cuenta eliminada en un error interno de Prisma.
    const current = await tx.user.findUnique({ where: { id: req.userId! }, select: { secondSurname: true } })
    if (!current) throw new AppError(401, "Sesión no válida")
    const nextSecond = secondSurname === undefined ? current.secondSurname : secondSurname
    const lastName = [firstSurname, nextSecond].filter(Boolean).join(" ")
    const updated = await tx.user.updateMany({ where: { id: req.userId! }, data: { firstName, lastName, globalAlias, firstSurname, secondSurname: nextSecond } })
    if (updated.count !== 1) throw new AppError(401, "Sesión no válida")
    return tx.user.findUniqueOrThrow({ where: { id: req.userId! }, select: profileSelect })
  })
  res.json({ ...user, identitySetupRequired: !user.firstName?.trim() || !user.globalAlias || !user.firstSurname })
})

// POST /auth/register — crear cuenta
// 📚 CADENA: registerLimiter → validate(registerSchema) → handler. El limiter va PRIMERO
//    (filtro más barato: solo mira IP + contador) para no gastar Zod/bcrypt en abuso.
// 📚 validate(registerSchema) va ANTES del handler: valida req.body contra el esquema y, si
//    falla, lanza AppError(400) → nunca se ejecuta el handler. Sustituye al if manual de
//    presencia por validación de FORMA. Al pasar, req.body ya viene limpio y tipado.
router.post("/register", registerLimiter, validate(registerSchema), async (req: Request, res: Response) => {
  // 📚 La fecha se usa solo para decidir; el objeto data de Prisma enumera los campos persistibles.
  const { email, password, firstName, globalAlias, firstSurname, secondSurname, birthDate }: { email: string; password: string; firstName: string; globalAlias: string; firstSurname: string; secondSurname?: string; birthDate: string } = req.body ?? {}
  const lastName = [firstSurname, secondSurname].filter(Boolean).join(" ")
  assertEligibleBirthDate(birthDate)

  // 📚 bcrypt calcula el mismo trabajo principal para cada alta válida, aunque el correo ya exista.
  const hash = await bcrypt.hash(password, 10)
  try {
    await prisma.user.create({
      data: { email, password: hash, firstName, lastName, globalAlias, firstSurname, secondSurname, ageDeclaredAt: new Date(), agePolicyVersion: AGE_POLICY_VERSION },
      select: { id: true },
    })
  } catch (error) {
    // 📚 UNIQUE resuelve la carrera en la base. Solo el conflicto del correo tiene una respuesta neutra.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error
    const target = error.meta?.target
    const adapter = error.meta?.driverAdapterError as { cause?: { constraint?: { fields?: unknown } } } | undefined
    const fields = adapter?.cause?.constraint?.fields
    const emailConflict = target === "User_email_key"
      || [target, fields].some(value => Array.isArray(value) && value.length === 1 && (value[0] === "email" || value[0] === '"email"'))
    if (!emailConflict) throw error
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(204).send()
})

// POST /auth/login — iniciar sesión
// 📚 loginLimiter (5/15min, estricto) primero: es el objetivo típico de fuerza bruta.
// 📚 validate(loginSchema): mismo patrón que register, con el esquema laxo de login.
router.post("/login", loginLimiter, validate(loginSchema), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store")
  const { email, password }: { email: string; password: string } = req.body ?? {}

  const user = await prisma.user.findUnique({
    where: { email },
    include: {
      memberships: {
        where: { archivedAt: null },
        include: { team: { select: { slug: true, nombre: true } } },
        orderBy: { joinedAt: "asc" },
      },
    },
  })
  if (!user) {
    // 📚 401 y mensaje genérico "Credenciales incorrectas": no revelamos si falló el email
    //    o la contraseña (no dar pistas a un atacante sobre qué emails existen).
    res.status(401).json({ error: "Credenciales incorrectas" })
    return
  }

  // 📚 bcrypt.compare re-hashea la contraseña recibida con el mismo salt y compara. No se
  //    puede "des-hashear" el guardado; solo comparar.
  const esValido = await bcrypt.compare(password, user.password)
  if (!esValido) {
    res.status(401).json({ error: "Credenciales incorrectas" })
    return
  }


  // 📚 jwt.sign crea la credencial de sesión, pero ya no la exponemos en el JSON:
  // 📚 una cookie HttpOnly permite que el navegador la transporte sin que JavaScript la lea.
  const token = jwt.sign({ userId: user.id }, SECRET, { expiresIn: "7d" })
  // 📚 Debe ejecutarse antes de res.json(): res.cookie añade la cabecera Set-Cookie a
  // 📚 esta misma respuesta; después res.json envía el cuerpo y finaliza la petición.
  setAuthCookie(res, token)
  // 📚 El usuario puede tener 0, 1 o N membresías; devolvemos una colección para que el
  //    frontend pueda mostrar un selector sin convertir el dominio en un teamSlug singular.
  res.json({
    teams: user.ageDeclaredAt && user.agePolicyVersion === AGE_POLICY_VERSION
      ? user.memberships.map(({ role, team }) => ({ slug: team.slug, nombre: team.nombre, role }))
      : [],
    // 📚 Este valor solo orienta la interfaz; nunca concede permisos. Los endpoints de
    //    SUPER_ADMIN volverán a comprobar el dato fiable en la BD mediante middleware.
    isSuperAdmin: user.ageDeclaredAt !== null && user.agePolicyVersion === AGE_POLICY_VERSION && user.isSuperAdmin,
    ageCheckRequired: !user.ageDeclaredAt || user.agePolicyVersion !== AGE_POLICY_VERSION,
    identitySetupRequired: !user.firstName?.trim() || !user.globalAlias || !user.firstSurname,
  })
})

// 📚 authMiddleware es la barrera de esta ruta: valida la cookie antes del handler e
// 📚 inyecta req.userId. La BD aporta roles y membresías actuales, no datos congelados del JWT.
router.get("/session", authOnlyMiddleware, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store")
  const user = await prisma.user.findUnique({
    // 📚 Non-null assertion legítima: el handler solo se alcanza después de que
    // 📚 authMiddleware haya establecido userId o haya terminado con un 401.
    where: { id: req.userId! },
    include: {
      memberships: {
        where: { archivedAt: null },
        include: { team: { select: { slug: true, nombre: true } } },
        orderBy: { joinedAt: "asc" },
      },
    },
  })
  if (!user) {
    // 📚 Un JWT válido de un usuario ya eliminado tampoco representa una sesión vigente.
    res.status(401).json({ error: "Sesión no válida" })
    return
  }

  const ageCheckRequired = !user.ageDeclaredAt || user.agePolicyVersion !== AGE_POLICY_VERSION
  res.json({
    teams: ageCheckRequired ? [] : user.memberships.map(({ role, team }) => ({ slug: team.slug, nombre: team.nombre, role })),
    isSuperAdmin: ageCheckRequired ? false : user.isSuperAdmin,
    ageCheckRequired,
    identitySetupRequired: !user.firstName?.trim() || !user.globalAlias || !user.firstSurname,
  })
})

// 📚 Esta excepción permite resolver la política sin abrir el perfil ni perder los datos previos.
router.post("/age-check", authOnlyMiddleware, validate(ageCheckSchema), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store")
  assertEligibleBirthDate(req.body.birthDate)
  const updated = await prisma.user.updateMany({ where: { id: req.userId! }, data: { ageDeclaredAt: new Date(), agePolicyVersion: AGE_POLICY_VERSION } })
  if (updated.count !== 1) throw new AppError(401, "Sesión no válida")
  res.status(204).send()
})

// 📚 Logout es idempotente y no exige authMiddleware: incluso una cookie caducada,
// 📚 inválida o ausente debe poder recibir la instrucción de borrado sin responder 401.
router.post("/logout", (_req: Request, res: Response) => {
  clearAuthCookie(res)
  // 📚 204 confirma la operación sin inventar un cuerpo JSON que el cliente no necesita.
  res.status(204).send()
})


export default router
