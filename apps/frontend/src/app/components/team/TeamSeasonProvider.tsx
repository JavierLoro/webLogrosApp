"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { ApiError, apiFetch } from "@/lib/api"
import type { Season } from "@/types/api"

const Context = createContext<{
  selected: string; readKey: string; seasonId: string | null; season: Season | null; seasons: Season[] | null;
  error: ApiError | null; readOnly: boolean; select: (id: string) => void; retry: () => void;
  withSeason: (path: string) => string;
} | null>(null)

export function TeamSeasonProvider({ identity, slug, children }: { identity: string; slug: string; children: ReactNode }) {
  const pathname = usePathname(), params = useSearchParams(), requested = params.get("seasonId")
  const [choice, setChoice] = useState({ identity, id: requested ?? "current" })
  const selected = choice.identity === identity ? requested ?? choice.id : requested ?? "current"
  // Los enlaces y el historial pueden cambiar el período sin pasar por el selector.
  if (choice.identity !== identity || choice.id !== selected) setChoice({ identity, id: selected })
  const [revision, setRevision] = useState(0)
  const retry = useCallback(() => setRevision(value => value + 1), [])
  const [loaded, setLoaded] = useState<{ identity: string; seasons?: Season[]; error?: ApiError } | null>(null)
  const current = loaded?.identity === identity ? loaded : null
  useEffect(() => {
    if (!identity || !slug) return
    const controller = new AbortController()
    apiFetch<Season[]>(`/api/equipos/${encodeURIComponent(slug)}/temporadas`, { signal: controller.signal })
      .then(seasons => { if (!controller.signal.aborted) setLoaded({ identity, seasons }) })
      .catch(cause => { if (!controller.signal.aborted) setLoaded({ identity, error: cause instanceof ApiError ? cause : new ApiError("No se pudieron cargar las temporadas", 500) }) })
    return () => controller.abort()
  }, [identity, slug, revision])
  useEffect(() => { window.addEventListener("focus", retry); return () => window.removeEventListener("focus", retry) }, [retry])
  useEffect(() => {
    if (!identity || !pathname.startsWith(`/equipos/${encodeURIComponent(slug)}`) || requested !== null) return
    const query = new URLSearchParams(params.toString()); query.set("seasonId", selected)
    window.history.replaceState(null, "", `${pathname}?${query}`)
  }, [identity, slug, pathname, params, requested, selected])
  const seasons = current?.seasons ?? null
  const season = seasons?.find(row => selected === "current" ? row.status === "ACTIVE" : String(row.id) === selected) ?? null
  const period = useMemo(() => ({ id: selected === "current" ? String(season?.id ?? "current") : selected, status: season?.status ?? null }), [selected, season?.id, season?.status])
  const readKey = JSON.stringify(period)
  const select = (id: string) => {
    setChoice({ identity, id })
    const query = new URLSearchParams(params.toString()); query.set("seasonId", id); query.delete("page")
    window.history.pushState(null, "", `${pathname}?${query}`)
  }
  const withSeason = useCallback((path: string) => {
    const [base, raw] = path.split("?"); const query = new URLSearchParams(raw); query.set("seasonId", period.id)
    return `${base}?${query}`
  }, [period])
  return <Context.Provider value={{ selected, readKey, seasonId: selected === "current" ? null : selected, season, seasons, error: current?.error ?? null,
    readOnly: selected !== "current" && season?.status !== "ACTIVE", select, retry, withSeason }}>{children}</Context.Provider>
}

export function useTeamSeason() {
  const value = useContext(Context)
  if (!value) throw new Error("Falta el contexto de temporada del equipo")
  return value
}
