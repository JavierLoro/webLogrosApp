import { z } from "zod"

// 📚 ESQUEMA DE VALIDACIÓN (Zod). Contrato único, ejecutable en runtime, de cómo es una
//    entrada de registro válida. Sustituye a los `if (!email...)` manuales: valida FORMA
//    (tipo + formato + longitud), no solo presencia. z.object descarta claves extra por
//    defecto (mata el mass assignment). Al fallar, .parse() lanza un ZodError.
export const registerSchema = z.object({
    // 📚 trim elimina espacios accidentales antes de persistir; los límites evitan tanto
    //    nombres vacíos como entradas desproporcionadas en una ruta pública.
    firstName: z.string().trim().min(1).max(80),
    globalAlias: z.string().trim().min(1).max(80),
    firstSurname: z.string().trim().min(1).max(120),
    secondSurname: z.union([z.string().trim().max(120).transform(value => value || null), z.null()]).optional(),
    // 📚 z.email() (v4): string con formato de email (atrapa 12345 y "noesunemail"). En Zod 4
    //    los formatos son top-level; el antiguo z.string().email() está deprecado.
    email: z.email(),
    // 📚 Contamos puntos de código Unicode; bcrypt solo procesa los primeros 72 bytes UTF-8.
    password: z.string()
        .refine(value => [...value].length >= 15, "La contraseña debe tener al menos 15 caracteres.")
        .refine(value => Buffer.byteLength(value, "utf8") <= 72, "La contraseña debe ocupar como máximo 72 bytes UTF-8."),
    birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "La fecha debe usar YYYY-MM-DD"),
})

export const ageCheckSchema = z.object({
    birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "La fecha debe usar YYYY-MM-DD"),
})


// 📚 Esquema de LOGIN: más laxo que el de registro a propósito. Solo exige email con formato
//    y password no vacío: un usuario ya registrado puede tener cualquier
//    contraseña; aquí solo comprobamos que llega algo, no imponemos reglas de creación.
export const loginSchema = z.object({
    email: z.email(),
    password: z.string().nonempty(),
})
