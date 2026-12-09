import { apiFetch, ApiError } from "@/lib/api"
import type { LoginResponse } from "@/types/api"
import { clearStoredMedia } from "./browserStorage"

export async function getAuthSession(): Promise<LoginResponse | null> {
  try {
    return await apiFetch<LoginResponse>("/api/auth/session", { cache: "no-store" })
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

export function clearAuthCache() {
  try { localStorage.removeItem("teams"); localStorage.removeItem("isSuperAdmin") } catch { /* storage bloqueado: la cookie sigue siendo la fuente de verdad */ }
}

export function authDestination(session: LoginResponse): string {
  if (session.ageCheckRequired !== false) return "/age-check"
  if (session.identitySetupRequired !== false) return "/perfil"
  return session.teams.length === 1 ? `/equipos/${session.teams[0].slug}` : "/equipos"
}

export async function logoutAuthSession(): Promise<void> {
  await apiFetch<void>("/api/auth/logout", { method: "POST" })
  clearAuthCache()
  clearStoredMedia()
  window.dispatchEvent(new Event("auth-change"))
}
