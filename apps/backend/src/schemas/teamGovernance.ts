import { z } from "zod"

// 📚 La confirmación incluye la ficha vista: un reintento anterior al reingreso no puede borrar su nueva generación.
export const memberRemovalSchema = z.object({ confirm: z.literal(true), expectedMembershipId: z.number().int().positive().max(2147483647) }).strict()
// 📚 El cuerpo de archivo/reactivación es opcional para conservar clientes antiguos, pero
// 📚 cuando llega debe ser cerrado: así un guard inesperado no se ignora silenciosamente.
export const membershipAccessSchema = z.object({ expectedMembershipId: z.number().int().positive().max(2147483647).optional() }).strict()
export const memberListStatusSchema = z.object({ estado: z.enum(["active", "archived", "all"]).default("active") }).strict()
export const memberRoleSchema = z.object({ role: z.enum(["TEAM_ADMIN", "PLAYER"]) }).strict()
const userId = z.number().int().positive().max(2147483647)
export const ownershipSchema = z.object({ userId, leaveAdministration: z.boolean() }).strict()
