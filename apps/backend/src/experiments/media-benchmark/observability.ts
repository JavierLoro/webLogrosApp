export type SafeUploadError = { status: number; category: string }
const safeErrorClasses = new Set(["TimeoutError", "AbortError", "RequestTimeout", "NetworkingError"])

// 📚 Un nombre arbitrario también puede contener secretos; solo salen los conocidos.
export function safeErrorClass(error: unknown): string {
  return error instanceof Error && safeErrorClasses.has(error.name) ? error.name : "unknown"
}

const publicErrors = new Map([
  ["La cola de imágenes está completa", "capacity_rejected"],
  ["El directorio temporal contiene archivos desconocidos o inválidos", "temporary_scan_rejected"],
  ["No se pudo medir el directorio temporal de imágenes", "temporary_measure_failed"],
  ["La recepción de imágenes está detenida", "runtime_stopped"],
])

// 📚 El informe solo conserva categorías decididas por nosotros: nunca copiamos
// 📚 mensajes de SDK, JWT, conexión o claves que puedan llegar en un body de error.
export function classifyUploadError(status: number, body: unknown): SafeUploadError | undefined {
  if (status < 400) return undefined
  const message = typeof body === "object" && body !== null && "error" in body
    ? (body as { error?: unknown }).error : undefined
  const category = typeof message === "string" ? publicErrors.get(message) : undefined
  return { status, category: category ?? `http_${status}` }
}

export async function drainPromises<T>(pending: Set<Promise<T>>): Promise<void> {
  let firstError: unknown
  let rejectedOnce = false
  while (pending.size) {
    // 📚 Capturamos el lote actual y esperamos todas sus promesas: así un primer
    // 📚 rechazo no deja peticiones hermanas escribiendo durante el cleanup.
    const settled = await Promise.allSettled([...pending])
    const rejected = settled.find((result): result is PromiseRejectedResult => result.status === "rejected")
    if (rejected && !rejectedOnce) { firstError = rejected.reason; rejectedOnce = true }
  }
  if (rejectedOnce) throw firstError instanceof Error ? firstError : new Error("PENDING_OPERATION_FAILED")
}
