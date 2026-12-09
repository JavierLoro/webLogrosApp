import { z } from "zod"
import { registerSchema } from "./auth"

// 📚 Una lista cerrada de campos evita mass assignment: editar identidad no permite
// 📚 cambiar email, contraseña ni permisos. Reutilizar el registro mantiene sus límites.
export const profileSchema = registerSchema.pick({ firstName: true, globalAlias: true, firstSurname: true, secondSurname: true }).strict()

// 📚 null representa «sin alias». Normalizar también el texto vacío conserva una sola
// 📚 representación y deja que publicName aplique el nombre global como alternativa.
export const teamAliasSchema = z.object({
  displayName: z.string().trim().max(80).nullable().transform(value => value || null),
}).strict()

// 📚 Un contrato cerrado permite cambiar presentación sin convertirlo en edición de roles o identidad ajena.
export const identityDisplaySchema = z.object({ identityDisplayMode: z.enum(["ALIAS", "NAMES"]) }).strict()
export const memberIdentitySchema = z.object({ showSecondSurname: z.boolean() }).strict()
