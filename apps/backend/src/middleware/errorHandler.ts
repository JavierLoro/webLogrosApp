import { Request, Response, NextFunction } from "express"
import { AppError } from "../errors/AppError"

// 📚 ERROR HANDLER GLOBAL. Un único sitio donde se decide el formato de TODAS las respuestas
//    de error. Se monta el último en server.ts (app.use(errorHandler)), tras las rutas.
// 📚 Firma de 4 argumentos (err, req, res, next): así Express lo reconoce como manejador de
//    errores y solo lo invoca cuando algo lanzó. En Express 5, los throw de rutas async se
//    reenvían aquí automáticamente (en Express 4 había que llamar next(err) a mano).
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
    // 📚 Si el stream ya empezó, cerramos la conexión sin pasar el error al
    // 📚 manejador por defecto de Express, que podría registrar la entrada original.
    if (res.headersSent || res.destroyed) {
        console.error({ event: "response_interrupted" })
        res.destroy()
        return
    }
    // 📚 Un handler puede haber preparado cabeceras de imagen sin enviar bytes:
    // 📚 el JSON de error necesita su propio tipo, longitud y validador.
    res.removeHeader("Content-Type")
    res.removeHeader("Content-Length")
    res.removeHeader("ETag")
    // 📚 Ningún error de sesión, permisos o almacenamiento debe quedar reutilizable
    // 📚 por una caché que antes hubiera visto una imagen con el mismo URL.
    res.setHeader("Cache-Control", "no-store")
    // 📚 err es `unknown`, no `any`: en JS se puede lanzar cualquier cosa (string, número...),
    //    así que TS nos OBLIGA a comprobar antes de tocar .statusCode. Mueve el error a
    //    tiempo de compilación en vez de runtime.
    if (err instanceof AppError) {
        // 📚 Error ESPERADO (lo lanzamos nosotros): dentro del if, TS ya sabe que es AppError
        //    (narrowing) → su statusCode y message son seguros de mostrar al cliente.
        res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
        return
    }

    // 📚 El parser conserva datos de la petición en el error. Solo usamos su categoría
    // 📚 para elegir mensajes fijos y construimos el diagnóstico con campos permitidos.
    if (typeof err === "object" && err !== null && "type" in err) {
        if (err.type === "entity.parse.failed") {
            res.status(400).json({ error: "Invalid JSON" })
            return
        }
        if (err.type === "entity.too.large") {
            res.status(413).json({ error: "Request body too large" })
            return
        }
    }

    console.error({ event: "unexpected_request_error", status: 500 })
    res.status(500).json({ error: "Internal server error" })
}
