"use client"

import Link from "next/link"
import { useParams, useSearchParams } from "next/navigation"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { LogroCard } from "@/app/components/logros/LogroCard"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { useTeamContext } from "@/app/components/team/TeamShell"
import MaterialIcon, { type MaterialIconName } from "@/app/components/ui/icons/MaterialIcon"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import { ApiError, apiFetch } from "@/lib/api"
import type { CatalogAchievement } from "@/types/api"
import styles from "@/app/components/logros/catalog.module.css"
import { AchievementDetail } from "@/app/components/logros/AchievementDetail"

const ALL_CATEGORIES = "__all__"

type CatalogDataState = {
  key: string
  value: CatalogAchievement[]
}

type CatalogErrorState = {
  key: string
  value: ApiError
}

type CatalogMetric = {
  label: string
  value: number
  icon: MaterialIconName
  tone: "neutral" | "success" | "warning" | "secret"
}

export default function LogrosPage() {
  const { slug } = useParams<{ slug: string }>()
  const { readKey, withSeason } = useTeamSeason()
  const periodKey = `${slug}:${readKey}`
  const params = useSearchParams()
  const selectedAchievement = params.get("logro")
  const { me } = useTeamContext()
  const [dataState, setDataState] = useState<CatalogDataState | null>(null)
  const [errorState, setErrorState] = useState<CatalogErrorState | null>(null)
  const [requestVersion, setRequestVersion] = useState(0)
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState(ALL_CATEGORIES)
  const achievements = dataState?.key === periodKey ? dataState.value : null
  const error = errorState?.key === periodKey ? errorState.value : null
  const isTeamAdmin = me.role === "TEAM_ADMIN"
  const actionLabel = isTeamAdmin ? "Crear logro" : "Proponer logro"

  useEffect(() => {
    const controller = new AbortController()

    apiFetch<CatalogAchievement[]>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/logros`), {
      signal: controller.signal,
    })
      .then((value) => {
        if (controller.signal.aborted) return
        setDataState({ key: periodKey, value })
        setErrorState(null)
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError") return
        setErrorState({
          key: periodKey,
          value: cause instanceof ApiError ? cause : new ApiError("No se pudo cargar el catálogo", 500),
        })
      })

    return () => controller.abort()
  }, [requestVersion, slug, periodKey, withSeason])

  const categories = useMemo(
    () => Array.from(new Set((achievements ?? []).flatMap((item) => item.isHidden ? [] : [item.categoria?.trim() || "Sin categoría"]))).sort((a, b) => a.localeCompare(b, "es")),
    [achievements],
  )
  const activeCategory = category === ALL_CATEGORIES || categories.includes(category) ? category : ALL_CATEGORIES

  const filteredAchievements = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("es-ES")

    return (achievements ?? []).filter((achievement) => {
      if (achievement.isHidden) return activeCategory === ALL_CATEGORIES && (!normalizedQuery || "logro secreto".includes(normalizedQuery))
      const searchable = `${achievement.nombre} ${achievement.descripcion ?? ""} ${achievement.categoria ?? ""}`.toLocaleLowerCase("es-ES")
      const matchesQuery = normalizedQuery.length === 0 || searchable.includes(normalizedQuery)
      const matchesCategory = activeCategory === ALL_CATEGORIES || (achievement.categoria?.trim() || "Sin categoría") === activeCategory
      return matchesQuery && matchesCategory
    })
  }, [achievements, activeCategory, query])

  const metrics = useMemo<CatalogMetric[]>(() => {
    const items = achievements ?? []
    return [
      { label: "Total logros", value: items.length, icon: "emoji_events", tone: "neutral" },
      { label: "Completados", value: items.filter((item) => !item.isHidden && item.earnedByMe && (item.kind !== "LEVELLED" || item.progress?.level === "PLATINUM")).length, icon: "check", tone: "success" },
      { label: "En progreso", value: items.filter((item) => !item.isHidden && item.progress?.status === "IN_PROGRESS").length, icon: "track_changes", tone: "warning" },
      { label: "Secretos", value: items.filter((item) => item.isSecret).length, icon: "lock", tone: "secret" },
    ]
  }, [achievements])

  function retry() {
    setDataState(null)
    setErrorState(null)
    setRequestVersion((version) => version + 1)
  }

  function clearFilters() {
    setQuery("")
    setCategory(ALL_CATEGORIES)
  }

  function openAchievement(id: number) {
    const query = new URLSearchParams(window.location.search)
    query.set("logro", String(id))
    query.delete("compartir")
    // El detalle cambia la selección, no la ruta protegida ni el catálogo montado.
    window.history.pushState({ achievementModal: true }, "", `${window.location.pathname}?${query}`)
  }

  return (
    <div className={styles.catalog}>
      <div className={styles.summary}>
        {achievements && !error ? <CatalogMetrics metrics={metrics} /> : <CatalogMetricsSkeleton />}
      </div>

      {error ? (
        <CatalogError error={error} onRetry={retry} />
      ) : achievements === null ? (
        <CatalogLoading />
      ) : achievements.length === 0 ? (
        <CatalogEmpty actionLabel={actionLabel} isTeamAdmin={isTeamAdmin} slug={slug} />
      ) : (
        <>
          <CatalogFilters
            categories={categories}
            category={activeCategory}
            query={query}
            onCategoryChange={setCategory}
            onQueryChange={setQuery}
            onClear={clearFilters}
          />

            <p className="sr-only" aria-live="polite">
              <span className="font-[var(--lb-font-data)] tabular-nums text-[var(--team-text)]">{filteredAchievements.length}</span>{" "}
              {filteredAchievements.length === 1 ? "logro" : "logros"}
            </p>

          {filteredAchievements.length > 0 ? (
            <div className={styles.grid}>
              {filteredAchievements.map((achievement) => (
                <LogroCard key={achievement.id} logro={achievement} slug={slug} onOpen={() => openAchievement(achievement.id)} />
              ))}
            </div>
          ) : (
            <CatalogNoResults onClear={clearFilters} />
          )}
        </>
      )}
      {selectedAchievement ? <AchievementDetail key={`${slug}/${selectedAchievement}/${readKey}`} slug={slug} id={selectedAchievement} /> : null}
    </div>
  )
}

function CatalogMetrics({ metrics }: { metrics: CatalogMetric[] }) {
  return (
    <dl className={styles.metrics}>
      {metrics.map((metric) => (
        <div key={metric.label} className={styles.metric}>
          <MaterialIcon name={metric.icon} className={`${styles.metricIcon} ${styles[metric.tone] ?? ""}`} />
          <div>
            <dt>{metric.label}</dt>
            <dd>{metric.value}</dd>
          </div>
        </div>
      ))}
    </dl>
  )
}

function CatalogMetricsSkeleton() {
  return (
    <div aria-hidden="true" className={styles.metrics}>
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className={`${styles.metric} animate-pulse motion-reduce:animate-none`}>
          <div className="h-4 w-8 rounded bg-[var(--team-surface-strong)]" />
          <div className="mt-2 h-2 w-14 max-w-full rounded bg-[var(--team-surface-strong)]" />
        </div>
      ))}
    </div>
  )
}

type CatalogFiltersProps = {
  categories: string[]
  category: string
  query: string
  onCategoryChange: (category: string) => void
  onQueryChange: (query: string) => void
  onClear: () => void
}

function CatalogFilters({ categories, category, query, onCategoryChange, onQueryChange, onClear }: CatalogFiltersProps) {
  return (
    <div aria-label="Buscar y filtrar logros" className={styles.filters}>
      <div role="group" className={styles.categories} aria-label="Filtrar por categoría">
        <CategoryButton active={category === ALL_CATEGORIES} onClick={() => onCategoryChange(ALL_CATEGORIES)}>Todos</CategoryButton>
        {categories.map((item) => (
          <CategoryButton key={item} active={category === item} onClick={() => onCategoryChange(item)}>{item}</CategoryButton>
        ))}
      </div>
      <label className={styles.search}>
        <span className="sr-only">Buscar por nombre, descripción o categoría</span>
        <MaterialIcon name="search" />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Buscar logros…"
        />
      </label>
      {(query || category !== ALL_CATEGORIES) ? <button type="button" className={styles.clearButton} onClick={onClear}>Limpiar filtros</button> : null}
    </div>
  )
}

function CategoryButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={styles.categoryButton}
    >
      {children}
    </button>
  )
}

function CatalogLoading() {
  return (
    <div role="status" aria-live="polite" className="mt-3">
      <div className={styles.grid}>
        {Array.from({ length: 12 }, (_, index) => (
          <div key={index} aria-hidden="true" className="overflow-hidden rounded-[var(--lb-radius-panel)] border border-[var(--team-line)] bg-[var(--team-surface)]">
            <div className="aspect-video animate-pulse motion-reduce:animate-none bg-[var(--team-surface-strong)]" />
            <div className="space-y-2 p-3">
              <div className="h-2.5 w-1/2 animate-pulse motion-reduce:animate-none rounded bg-[var(--team-surface-strong)]" />
              <div className="h-5 w-4/5 animate-pulse motion-reduce:animate-none rounded bg-[var(--team-surface-strong)]" />
              <div className="h-8 animate-pulse motion-reduce:animate-none rounded bg-[var(--team-surface-strong)]" />
            </div>
          </div>
        ))}
      </div>
      <span className="sr-only">Cargando el catálogo del equipo…</span>
    </div>
  )
}

function CatalogEmpty({ actionLabel, isTeamAdmin, slug }: { actionLabel: string; isTeamAdmin: boolean; slug: string }) {
  return (
    <TeamSurface className="mt-4 grid min-h-64 place-items-center border-dashed text-center">
      <div>
        <span className="mx-auto grid size-12 place-items-center rounded-[var(--lb-radius-control)] bg-[var(--team-surface-strong)] text-[var(--team-primary)]" aria-hidden="true">
          <MaterialIcon name="emoji_events" className="size-6" />
        </span>
        <h2 className="team-display mt-4 text-2xl font-extrabold text-[var(--team-text)]">Todavía no hay logros</h2>
        <p className="mt-2 max-w-md text-sm leading-6 text-[var(--team-muted)]">
          {isTeamAdmin ? "Crea el primer logro para empezar el catálogo de este equipo." : "Propón la primera idea para que el equipo pueda revisarla."}
        </p>
        <Link href={`/equipos/${slug}/logros/nuevo`} className="mt-5 inline-flex min-h-11 items-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white">
          {actionLabel}
        </Link>
      </div>
    </TeamSurface>
  )
}

function CatalogNoResults({ onClear }: { onClear: () => void }) {
  return (
    <TeamSurface className="mt-2 grid min-h-48 place-items-center border-dashed text-center">
      <div>
        <h2 className="team-display text-xl font-extrabold text-[var(--team-text)]">No hay coincidencias</h2>
        <p className="mt-2 text-sm text-[var(--team-muted)]">Prueba otro término o vuelve a mostrar todas las categorías.</p>
        <button type="button" onClick={onClear} className="mt-4 min-h-10 rounded-[var(--lb-radius-control)] border border-[var(--team-outline-strong)] px-4 py-2 text-sm font-semibold text-[var(--team-text)] hover:bg-[var(--team-surface-strong)]">
          Limpiar filtros
        </button>
      </div>
    </TeamSurface>
  )
}

function CatalogError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const isUnauthorized = error.status === 401
  const isForbidden = error.status === 403
  const isNotFound = error.status === 404
  const title = isUnauthorized
    ? "Tu sesión ha caducado"
    : isForbidden
      ? "No tienes acceso a este catálogo"
      : isNotFound
        ? "No encontramos este equipo"
        : "No pudimos cargar el catálogo"
  const description = isUnauthorized
    ? "Inicia sesión de nuevo para continuar."
    : isForbidden
      ? "Vuelve a tus equipos para elegir una membresía disponible."
      : isNotFound
        ? "Comprueba el enlace o vuelve a tus equipos."
        : "Revisa la conexión e inténtalo otra vez."

  return (
    <TeamSurface role="alert" className="mt-4 max-w-xl border-[var(--lb-color-danger)]">
      <h2 className="team-display text-xl font-extrabold text-[var(--team-text)]">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-[var(--team-muted)]">{description}</p>
      <div className="mt-5">
        {isUnauthorized ? (
          <CatalogStateLink href="/login">Iniciar sesión</CatalogStateLink>
        ) : isForbidden || isNotFound ? (
          <CatalogStateLink href="/equipos">Volver a mis equipos</CatalogStateLink>
        ) : (
          <button type="button" onClick={onRetry} className="min-h-11 rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--lb-color-accent-hover)]">
            Reintentar
          </button>
        )}
      </div>
    </TeamSurface>
  )
}

function CatalogStateLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="inline-flex min-h-11 items-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white">{children}</Link>
}
