"use client"

import Link from "next/link"
import { Oswald } from "next/font/google"
import { useParams } from "next/navigation"
import { useEffect, useState } from "react"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import { useTeamContext } from "@/app/components/team/TeamShell"
import { TeamRankingView } from "@/app/components/ranking/TeamRankingView"
import { RankingActivityDialog } from "@/app/components/ranking/RankingActivityDialog"
import styles from "@/app/components/ranking/ranking.module.css"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { Skeleton } from "@/app/components/ui/Skeleton"
import { ApiError, apiFetch } from "@/lib/api"
import type { TeamRanking, RankingInsights } from "@/types/api"

const rankingHeading = Oswald({ subsets: ["latin"], weight: ["500", "600"], display: "swap", variable: "--ranking-heading" })

type RankingDataState = {
  key: string
  value: TeamRanking
}

type RankingErrorState = {
  key: string
  value: ApiError
}

export default function RankingPage() {
  const { slug } = useParams<{ slug: string }>()
  const [dataState, setDataState] = useState<RankingDataState | null>(null)
  const [errorState, setErrorState] = useState<RankingErrorState | null>(null)
  const [requestVersion, setRequestVersion] = useState(0)
  const { readKey, withSeason } = useTeamSeason()
  const { me } = useTeamContext()
  const key = `${slug}:${me.id}:${readKey}:${requestVersion}`
  const ranking = dataState?.key === key ? dataState.value : null
  const error = errorState?.key === key ? errorState.value : null
  const [weeks, setWeeks] = useState(8), [insightVersion, setInsightVersion] = useState(0), [activityOpen, setActivityOpen] = useState(false)
  const insightKey = `${key}:${weeks}:${insightVersion}`
  const [insightState, setInsightState] = useState<{ key: string; data?: RankingInsights; error?: string } | null>(null)
  const insight = insightState?.key === insightKey ? insightState : null

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<RankingInsights>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/ranking/insights?weeks=${weeks}`), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setInsightState({ key: insightKey, data }) })
      .catch(cause => { if (!controller.signal.aborted) setInsightState({ key: insightKey, error: cause instanceof Error ? cause.message : "No se pudieron cargar los datos" }) })
    return () => controller.abort()
  }, [slug, withSeason, weeks, insightKey])
  useEffect(() => {
    const refresh = () => { setRequestVersion(value => value + 1); setInsightVersion(value => value + 1) }
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [])

  useEffect(() => {
    const controller = new AbortController()

    const base = `/api/equipos/${encodeURIComponent(slug)}`
    apiFetch<TeamRanking>(withSeason(`${base}/ranking`), {
      signal: controller.signal,
    })
      .then((value) => {
        if (controller.signal.aborted) return
        setDataState({ key, value })
        setErrorState(null)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setErrorState({
          key,
          value: cause instanceof ApiError ? cause : new ApiError("No se pudo cargar el ranking", 500),
        })
      })

    return () => controller.abort()
  }, [key, withSeason, slug])

  function retry() {
    setDataState(null)
    setErrorState(null)
    setRequestVersion((version) => version + 1)
  }

  return (
    <div className={`${styles.page} ${rankingHeading.variable}`}>
      {error ? (
        <RankingError error={error} onRetry={retry} />
      ) : ranking === null ? (
        <RankingSkeleton />
      ) : (
        <TeamRankingView ranking={insight?.data?.ranking ?? ranking} slug={slug} insights={insight?.data} insightError={insight?.error} weeks={weeks} onWeeks={setWeeks} onRetry={() => setInsightVersion(value => value + 1)} onActivity={() => setActivityOpen(true)} />
      )}
      {activityOpen && ranking && <RankingActivityDialog key={`${slug}:${readKey}`} slug={slug} onClose={() => setActivityOpen(false)} />}
    </div>
  )
}

function RankingSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      className={styles.layout}
    >
      <div className={styles.column}>
        <Skeleton className={`${styles.panel} min-h-[232px]`} />
        <Skeleton className={`${styles.panel} min-h-[396px]`} />
        <Skeleton className={`${styles.panel} min-h-[150px]`} />
      </div>
      <div className={styles.column}>
        <Skeleton className={`${styles.panel} min-h-[232px]`} />
        <Skeleton className={`${styles.panel} min-h-[396px]`} />
        <Skeleton className={`${styles.panel} min-h-[150px]`} />
      </div>
      <span className="sr-only">Cargando el ranking del equipo…</span>
    </div>
  )
}

function RankingError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const isUnauthorized = error.status === 401
  const isForbidden = error.status === 403
  const isNotFound = error.status === 404
  const title = isUnauthorized
    ? "Tu sesión ha caducado"
    : isForbidden
      ? "No tienes acceso a este equipo"
      : isNotFound
        ? "No encontramos este equipo"
        : "No pudimos cargar el ranking"
  const description = isUnauthorized
    ? "Inicia sesión de nuevo para continuar."
    : isForbidden
      ? "Vuelve a tus equipos para elegir una membresía disponible."
      : isNotFound
        ? "Comprueba el enlace o vuelve a tus equipos."
        : "Revisa la conexión e inténtalo otra vez."

  return (
    <TeamSurface role="alert" className="mt-4 max-w-xl border-[var(--lb-color-danger)]">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-[var(--lb-radius-control)] bg-[var(--lb-color-danger-surface)] text-[var(--lb-color-danger)]" aria-hidden="true">
          <MaterialIcon name="leaderboard" className="size-5" />
        </span>
        <div>
          <h2 className="team-display text-xl font-extrabold text-[var(--team-text)]">{title}</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--team-muted)]">{description}</p>
        </div>
      </div>
      <div className="mt-5">
        {isUnauthorized ? (
          <RankingStateLink href="/login">Iniciar sesión</RankingStateLink>
        ) : isForbidden || isNotFound ? (
          <RankingStateLink href="/equipos">Volver a mis equipos</RankingStateLink>
        ) : (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center justify-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--lb-color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
          >
            Reintentar
          </button>
        )}
      </div>
    </TeamSurface>
  )
}

function RankingStateLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 items-center justify-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--lb-color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
    >
      {children}
    </Link>
  )
}
