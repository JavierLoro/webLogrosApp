import type { ApiErrorBody } from "@/types/api"

export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
  }
}

type ApiFetchOptions = RequestInit

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { headers, ...request } = options
  const requestHeaders = new Headers(headers)

  if (request.body && !(request.body instanceof FormData) && !requestHeaders.has("Content-Type")) {
    requestHeaders.set("Content-Type", "application/json")
  }

  const response = await fetch(path, { ...request, headers: requestHeaders, credentials: "include" })
  if (!response.ok) {
    let body: ApiErrorBody = {}
    try {
      body = (await response.json()) as ApiErrorBody
    } catch {
      // Responses without JSON still become a consistent ApiError below.
    }

    if (response.status === 403 && body.code === "AGE_CHECK_REQUIRED") {
      try { localStorage.removeItem("teams"); localStorage.removeItem("isSuperAdmin") } catch {}
      window.dispatchEvent(new Event("auth-change"))
    }
    throw new ApiError(body.error ?? body.message ?? "No se pudo completar la petición", response.status, body.code)
  }

  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

