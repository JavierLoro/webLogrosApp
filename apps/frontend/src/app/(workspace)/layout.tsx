"use client"

import { Suspense, useEffect, useState, type ReactNode } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { ApiError, apiFetch } from "@/lib/api"
import type { TeamContext } from "@/types/api"
import { TeamNavigation } from "@/app/components/team/TeamNavigation"
import { TeamIdentity } from "@/app/components/team/TeamIdentity"
import { TeamContextError } from "@/app/components/team/TeamShell"
import { MediaProvider } from "@/app/components/media/MediaProvider"
import { useSessionGate } from "@/app/components/auth/SessionEligibilityGate"
import { WorkspaceSectionTitleContext, WorkspaceTeamContext } from "./WorkspaceContext"
import { TeamSeasonProvider } from "@/app/components/team/TeamSeasonProvider"
import { workspaceSection } from "@/app/components/team/workspaceSection"
import { PlayerNotifications } from "@/app/components/notifications/PlayerNotifications"

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <Suspense fallback={<p role="status">Cargando espacio…</p>}><WorkspaceFrame>{children}</WorkspaceFrame></Suspense>
}

function WorkspaceFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const params = useSearchParams()
  const match = pathname.match(/^\/equipos\/([^/]+)/)
  const slug = match ? decodeURIComponent(match[1]) : params.get("team") ?? ""
  const community = !match
  const gate = useSessionGate()
  const [revision, setRevision] = useState(0)
  const membership = gate.session?.teams.find(team => team.slug === slug)
  const key = JSON.stringify([slug, gate.revision, revision, membership?.role])
  const [loaded, setLoaded] = useState<{ key: string; value?: TeamContext; error?: ApiError } | null>(null)
  const eligible = gate.status === "eligible"
  useEffect(() => {
    if (!eligible || !slug || loaded?.key === key || !membership) return
    const controller = new AbortController()
    Promise.all([
      apiFetch<{ id: number }>("/api/auth/profile", { signal: controller.signal }),
      apiFetch<TeamContext>(`/api/equipos/${encodeURIComponent(slug)}/contexto`, { signal: controller.signal }),
    ]).then(([profile, value]) => {
      if (controller.signal.aborted) return
      if (value.me.id !== profile.id || value.me.role !== membership.role || value.team.slug !== slug) throw new ApiError("La identidad o el acceso han cambiado. Vuelve a comprobar el equipo.", 403)
      setLoaded({ key, value })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setLoaded({ key, error: cause instanceof ApiError ? cause : new ApiError("No pudimos cargar el equipo", 500) })
    })
    return () => controller.abort()
    // La clave identifica equipo, sesión y rol; una respuesta antigua nunca satisface la nueva clave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, key])
  const current = gate.session && loaded?.key === key ? loaded : null
  const context = current?.value ?? null
  const error = slug && gate.session && !membership ? new ApiError("No tienes acceso a este equipo", 403) : current?.error
  const retry = () => setRevision(value => value + 1)
  const value = context ? { ...context, refreshIdentity: retry } : null
  const pathReady = eligible && gate.validatedPath === pathname
  const section = workspaceSection(pathname, !!params.get("detalle"))
  section.primaryHeading = section.primaryHeading && pathReady && !error
  let content: ReactNode = children
  if (!pathReady) content = gate.status === "error"
    ? <div className="p-6"><p role="alert">{gate.error ?? "No se pudo comprobar la sesión."}</p><button className="min-h-11 underline" onClick={gate.retry}>Reintentar</button></div>
    : <p role="status" className="p-6">Comprobando tu sesión…</p>
  else if (error) content = <><TeamContextError error={error} onRetry={retry} />{community ? <button className="mx-6 min-h-11 underline" onClick={() => { const query = new URLSearchParams(params.toString()); query.delete("team"); window.history.pushState(null, "", `${pathname}${query.size ? `?${query}` : ""}`) }}>Continuar sin equipo</button> : null}</>
  else if (slug && !context) content = <p role="status" className="p-6">Comprobando equipo…</p>
  return <WorkspaceTeamContext.Provider value={value}><WorkspaceSectionTitleContext.Provider value={section.primaryHeading ? section.title : null}><TeamSeasonProvider identity={context ? `${context.team.slug}:${context.me.id}` : ""} slug={context?.team.slug ?? ""}><div className="team-theme min-h-dvh bg-[var(--team-surface-lowest)] text-[var(--team-text)]">
    <a href="#workspace-main-content" className="fixed left-3 top-3 z-50 -translate-y-24 rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white focus:translate-y-0">Saltar al contenido</a>
    <TeamNavigation slug={context?.team.slug} teamName={context?.team.nombre ?? (community ? "Comunidad" : "Equipo")} role={context?.me.role} loading={!!slug && !context} />
    <div className="min-w-0 md:pl-[var(--lb-sidebar-width)]">
      <div className="sticky top-16 z-20 md:top-0"><TeamIdentity section={section} slug={context?.team.slug} teamName={context?.team.nombre ?? (community ? "Comunidad" : "Equipo")} userName={context?.me.displayName} userId={context?.me.id} role={context?.me.role} loading={!!slug && !context} seasonControls={pathReady && !error && !!context && !community} notifications={pathReady && !error && context ? <PlayerNotifications key={`${context.me.id}:${gate.revision}`} /> : null} /></div>
      {context ? <MediaProvider key={`${context.team.slug}:${context.me.id}`} slug={context.team.slug} userId={context.me.id} manageLogos={context.me.role === "TEAM_ADMIN"}><main id="workspace-main-content" tabIndex={-1} className="min-w-0 scroll-mt-64">{content}</main></MediaProvider> : <main id="workspace-main-content" tabIndex={-1} className="min-w-0 scroll-mt-64">{content}</main>}
    </div>
  </div></TeamSeasonProvider></WorkspaceSectionTitleContext.Provider></WorkspaceTeamContext.Provider>
}
