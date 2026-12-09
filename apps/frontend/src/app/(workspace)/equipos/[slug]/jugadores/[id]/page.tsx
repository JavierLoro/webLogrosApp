"use client"

import Link from "next/link"
import { useParams } from "next/navigation"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import { useEffect, useState } from "react"
import { PlayerProfileView } from "@/app/components/players/PlayerProfileView"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { useTeamContext } from "@/app/components/team/TeamShell"
import { Skeleton } from "@/app/components/ui/Skeleton"
import { ApiError, apiFetch } from "@/lib/api"
import type { PlayerProfile } from "@/types/api"

export default function JugadorDetallePage() {
  const { slug, id } = useParams<{ slug: string; id: string }>()
  const { team, me } = useTeamContext()
  const { seasonId, readKey, withSeason } = useTeamSeason()
  const [version, setVersion] = useState(0)
  const key = `${slug}:${id}:${readKey}:${version}`
  const [state, setState] = useState<{ key: string; data?: PlayerProfile; error?: ApiError } | null>(null)
  const current = state?.key === key ? state : null

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<PlayerProfile>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/jugadores/${encodeURIComponent(id)}`), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ key, data }) })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setState({ key, error: cause instanceof ApiError ? cause : new ApiError("No se pudo cargar el perfil", 500) }) })
    return () => controller.abort()
  }, [slug, id, withSeason, key])

  return <div className="w-full min-w-0 px-[var(--lb-page-gutter)] py-[var(--lb-page-gutter)]">
    {current?.data ? <PlayerProfileView key={readKey} profile={current.data} slug={slug} teamName={team.nombre} currentUserId={me.id} playerId={Number(id)} /> : current?.error ? <TeamSurface role="alert">
      <h1 className="team-display text-2xl font-bold">{current.error.status === 401 ? "Tu sesión ha caducado" : current.error.status === 403 ? "No tienes acceso a este equipo" : current.error.status === 404 ? "No encontramos este perfil" : "No pudimos cargar el perfil"}</h1>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link className="inline-flex min-h-11 items-center underline" href={current.error.status === 401 ? "/login" : `/equipos/${encodeURIComponent(slug)}/jugadores`}>{current.error.status === 401 ? "Iniciar sesión" : "Volver a jugadores"}</Link>
        {![401, 403, 404].includes(current.error.status) && <button className="min-h-11 underline" onClick={() => setVersion(v => v + 1)}>Reintentar</button>}
        {seasonId && [400, 404, 409].includes(current.error.status) && <Link className="inline-flex min-h-11 items-center underline" href={`/equipos/${encodeURIComponent(slug)}/jugadores/${encodeURIComponent(id)}?seasonId=current`}>Volver a temporada actual</Link>}
      </div>
    </TeamSurface> : <div role="status"><Skeleton className="h-56 w-full" /><Skeleton className="mt-4 h-24 w-full" /><span className="sr-only">Cargando perfil…</span></div>}
  </div>
}
