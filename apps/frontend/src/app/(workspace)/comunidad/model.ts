import type { AchievementLevel, LoginResponse, TeamContext, TeamRole } from "@/types/api"

export type Classification = { isGeneral: boolean; sportIds: string[]; categoryIds: string[] }
export type CommunityItem = { id: number; versionId: number; version: number; definition: { nombre: string; descripcion: string | null; criterios: string[]; puntos: number; kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED"; targetValue: number | null; levels: AchievementLevel[] | null; scope: "PERMANENT" | "SEASONAL" }; classification: Classification; team: { nombre: string; slug: string }; signature: string | null; imageUrl: string; positiveCount: number; adoptionCount: number; positiveByMe: boolean; ownCopy?: { logroId: number } | null; variationOf: { available: boolean; id?: number; nombre: string; team: { nombre: string }; signature: string | null } | null }
export type CommunityList = { items: CommunityItem[]; total: number; limit: number; offset: number; categoryCounts: { id: string; count: number }[]; featuredTeams: { team: { nombre: string; slug: string }; positiveCount: number; adoptionCount: number; publicationCount: number }[] }
export function teamSelectionUrl(pathname: string, query: string, slug: string) {
  const params = new URLSearchParams(query)
  if (slug) params.set("team", slug); else params.delete("team")
  return `${pathname}${params.size ? `?${params}` : ""}`
}
export function verifiedTeamContext(profileId: number, context: TeamContext, role: TeamRole) { return context.me.id === profileId && context.me.role === role }
export function currentTeamState<T extends { slug: string; session: LoginResponse }>(state: T | null, slug: string, session: LoginResponse | null, loading: boolean): T | null {
  return !loading && !!session && !!slug && state?.slug === slug && state.session === session ? state : null
}
export function classificationValid(value: Classification) { return value.categoryIds.length >= 1 && value.categoryIds.length <= 5 && new Set(value.categoryIds).size === value.categoryIds.length && (value.isGeneral ? value.sportIds.length === 0 : value.sportIds.length >= 1 && value.sportIds.length <= 4 && new Set(value.sportIds).size === value.sportIds.length) }
export function publicationAllowed(classification: Classification, imageAvailable: boolean, secret: boolean, role: "PLAYER" | "TEAM_ADMIN", confirmSecret: boolean) {
  return classificationValid(classification) && imageAvailable && (!secret || role === "PLAYER" || confirmSecret)
}
export function discoveryQuery(input: { team?: string; q: string; sports: string[]; categories: string[]; kind?: string; order: string; offset: number }) {
  const params = new URLSearchParams({ order: input.order, limit: "20", offset: String(input.offset) })
  if (input.team) params.set("team", input.team)
  if (input.q.trim()) params.set("q", input.q.trim())
  if (input.kind) params.set("kind", input.kind)
  input.sports.forEach(sport => params.append("sport", sport))
  input.categories.forEach(category => params.append("category", category))
  return params.toString()
}
