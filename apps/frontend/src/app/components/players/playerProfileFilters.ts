import type { PlayerProfile } from "@/types/api"

export type ProfileFilters = { q: string; status: string; kind: string; category: string }
const statuses = new Set(["all", "earned", "NOT_STARTED", "IN_PROGRESS", "ELIGIBLE"])
const kinds = new Set(["all", "STANDARD", "PROGRESSIVE", "LEVELLED"])
export function normalizeProfileFilters(filters: Partial<ProfileFilters>): ProfileFilters {
  return {
    q: (filters.q ?? "").trim(),
    status: statuses.has(filters.status ?? "") ? filters.status ?? "all" : "all",
    kind: kinds.has(filters.kind ?? "") ? filters.kind ?? "all" : "all",
    category: (filters.category ?? "").trim() || "all",
  }
}
export function filterProfileAchievements(items: PlayerProfile["achievements"], filters: ProfileFilters) {
  const normalized = normalizeProfileFilters(filters)
  const q = normalized.q.toLocaleLowerCase()
  const { status, kind, category } = normalized
  return items.filter(item => (!q || item.nombre.toLocaleLowerCase().includes(q)) && (status === "all" || (status === "earned" ? item.earnedByPlayer : status === "NOT_STARTED" ? !item.earnedByPlayer && (item.kind === "STANDARD" || item.progressAvailable !== false) && (!item.progress || item.progress.status === "NOT_STARTED") : item.progress?.status === status)) && (kind === "all" || item.kind === kind) && (category === "all" || item.categoria === category))
}
export function profileFilterQuery(filters: Partial<ProfileFilters>, page = 0) {
  const normalized = normalizeProfileFilters(filters)
  const query = new URLSearchParams()
  if (normalized.q) query.set("q", normalized.q)
  if (normalized.status !== "all") query.set("status", normalized.status)
  if (normalized.kind !== "all") query.set("kind", normalized.kind)
  if (normalized.category !== "all") query.set("category", normalized.category)
  if (page > 0) query.set("page", String(Math.floor(page)))
  return query.toString()
}
export function pageCount(total: number, page: number, size = 20) { const max = Math.max(0, Math.ceil(total / size) - 1); return { page: Math.min(Math.max(0, page), max), max } }

export function profilePage(raw: string | null) {
  const value = Number(raw ?? "0")
  return /^\d+$/.test(raw ?? "0") && Number.isSafeInteger(value) && value <= 107374182 ? value : 0
}

export function updateProfileQuery(query: string, updates: Record<string, string | null>) {
  const params = new URLSearchParams(query)
  for (const [key, value] of Object.entries(updates)) value ? params.set(key, value) : params.delete(key)
  if (["q", "status", "kind", "category", "seasonId"].some(key => key in updates)) params.delete("page")
  const filters = profileFilterQuery({ q: params.get("q") ?? "", status: params.get("status") ?? "all", kind: params.get("kind") ?? "all", category: params.get("category") ?? "all" }, profilePage(params.get("page")))
  for (const key of ["q", "status", "kind", "category", "page"]) params.delete(key)
  new URLSearchParams(filters).forEach((value, key) => params.set(key, value))
  return params.toString()
}
