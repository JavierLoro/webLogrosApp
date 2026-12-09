import { NextFunction, Request, Response } from "express"
import prisma from "../lib/prisma"
import { AppError } from "../errors/AppError"
import { AGE_POLICY_VERSION } from "../lib/ageEligibility"

// 📚 Este middleware se ejecuta tras JWT en cada ruta privada: así también quedan
//    cubiertas las sesiones antiguas y no se confía en un estado guardado en el navegador.
export async function requireAgeCheck(req: Request, _res: Response, next: NextFunction) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId! }, select: { ageDeclaredAt: true, agePolicyVersion: true } })
    if (!user) throw new AppError(401, "Sesión no válida")
    if (!user.ageDeclaredAt || user.agePolicyVersion !== AGE_POLICY_VERSION) {
      throw new AppError(403, "Completa la comprobación de edad para continuar", "AGE_CHECK_REQUIRED")
    }
    next()
  } catch (error) { next(error) }
}
