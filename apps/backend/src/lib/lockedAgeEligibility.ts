import type { Prisma } from "@prisma/client"
import { AppError } from "../errors/AppError"
import { AGE_POLICY_VERSION } from "./ageEligibility"

// 📚 La lectura bloqueada conserva la política vigente hasta confirmar la escritura.
export async function lockEligibleActor(tx: Prisma.TransactionClient, actorId: number) {
  const rows = await tx.$queryRaw<Array<{ ageDeclaredAt: Date | null; agePolicyVersion: string | null }>>`SELECT "ageDeclaredAt", "agePolicyVersion" FROM "User" WHERE "id" = ${actorId} FOR SHARE`
  if (!rows[0]?.ageDeclaredAt || rows[0].agePolicyVersion !== AGE_POLICY_VERSION) throw new AppError(403, "Completa la comprobación de edad para continuar", "AGE_CHECK_REQUIRED")
}
