import type { RequestHandler } from "express"
import { AppError } from "../errors/AppError"
import { mediaAllowedOriginsFromProcess } from "../config/mediaEnv"

// 📚 Las cookies acreditan identidad y Origin impide que otra web provoque escrituras con esa sesión.
export function assertAllowedOrigin(originHeader: string | undefined, allowedOrigins: readonly string[]): void {
  if (!originHeader) throw new AppError(403, "Origen no permitido")
  try {
    const parsed = new URL(originHeader)
    if (parsed.origin !== originHeader || parsed.username || parsed.password || parsed.pathname !== "/" || !allowedOrigins.includes(parsed.origin)) throw new Error("ORIGIN")
  } catch { throw new AppError(403, "Origen no permitido") }
}

const writeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"])

export function requireWriteOrigin(allowedOrigins = mediaAllowedOriginsFromProcess()): RequestHandler {
  return (req, res, next) => {
    if (writeMethods.has(req.method)) {
      // 📚 Antes de leer JSON o multipart, comparamos con una lista fija independiente de las cabeceras del proxy.
      try {
        assertAllowedOrigin(req.get("origin"), allowedOrigins)
      } catch (error) {
        res.setHeader("Connection", "close")
        throw error
      }
    }
    next()
  }
}

export const requireMediaOrigin: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "no-store")
  assertAllowedOrigin(req.get("origin"), mediaAllowedOriginsFromProcess())
  next()
}
