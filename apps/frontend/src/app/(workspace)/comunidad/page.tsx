"use client"

import Link from "next/link"
import Image from "next/image"
import { useEffect, useState, type KeyboardEvent } from "react"
import { ApiError, apiFetch } from "@/lib/api"
import type { TeamCatalogs } from "@/types/api"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { TeamLogo } from "@/app/components/team/TeamLogo"
import MaterialIcon, { type MaterialIconName } from "@/app/components/ui/icons/MaterialIcon"
import { useCommunityContext } from "./CommunityContext"
import { discoveryQuery, type CommunityList } from "./model"
import styles from "./community.module.css"

const field = "min-h-11 rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 text-sm"
const categoryIcons: Record<string, MaterialIconName> = { competicion: "emoji_events", comunidad: "forum", constancia: "timer", "crecimiento-equipo": "leaderboard", equipo: "groups", esfuerzo: "sprint", participacion: "check", tecnica: "track_changes" }
function closeFilterOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return
  event.preventDefault()
  event.currentTarget.open = false
  event.currentTarget.querySelector("summary")?.focus()
}
export default function CommunityPage() {
  const { team, selectTeam } = useCommunityContext()
  const slug = team?.team.slug
  const [catalogs, setCatalogs] = useState<TeamCatalogs | null>(null)
  const [q, setQ] = useState("")
  const [search, setSearch] = useState("")
  const [sports, setSports] = useState<string[]>(() => team?.team.deporte ? [team.team.deporte.id] : [])
  const [categories, setCategories] = useState<string[]>([])
  const [order, setOrder] = useState("relevant")
  const [kind, setKind] = useState("")
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<CommunityList | null>(null)
  const [error, setError] = useState("")
  const [catalogError, setCatalogError] = useState("")
  const [revision, setRevision] = useState(0)
  const [voting, setVoting] = useState<number | null>(null)
  const [view, setView] = useState<"grid" | "list">("grid")
  useEffect(() => {
    const controller = new AbortController()
    apiFetch<TeamCatalogs>("/api/equipos/catalogos", { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setCatalogs(value) }).catch(cause => { if (!controller.signal.aborted) setCatalogError(cause instanceof Error ? cause.message : "No se pudieron cargar los filtros.") })
    return () => controller.abort()
  }, [revision])
  useEffect(() => {
    const controller = new AbortController(); setData(null); setError("")
    const query = discoveryQuery({ team: slug, q: search, sports, categories, kind, order, offset })
    apiFetch<CommunityList>(`/api/comunidad?${query}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setData(value) }).catch(cause => { if (!controller.signal.aborted) { if (cause instanceof ApiError && cause.status === 403 && slug) selectTeam(""); if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setData(null); setError(cause instanceof Error ? cause.message : "No se pudo cargar Comunidad.") } })
    return () => controller.abort()
  }, [slug, search, sports, categories, kind, order, offset, revision, selectTeam])
  async function vote(id: number, active: boolean) {
    if (voting !== null) return
    setVoting(id); setError("")
    try { await apiFetch(`/api/comunidad/${id}/positivo`, { method: active ? "DELETE" : "PUT" }); setRevision(value => value + 1) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo guardar el voto.") }
    finally { setVoting(null) }
  }
  const categoryFilters = <fieldset className={styles.categories}><legend className="sr-only">Filtrar por categorías</legend>{catalogs?.categorias.map(item => <label key={item.id}><input type="checkbox" checked={categories.includes(item.id)} disabled={!categories.includes(item.id) && categories.length >= 5} onChange={event => { setCategories(current => event.target.checked ? [...current, item.id] : current.filter(value => value !== item.id)); setOffset(0) }} /><span className={styles.categoryEmblem} data-category={item.id} aria-hidden="true"><MaterialIcon name={categoryIcons[item.id] ?? "star"} className={styles.categoryIcon} /></span><span>{item.nombre}</span><span className={styles.categoryCount}>{data?.categoryCounts ? data.categoryCounts.find(entry => entry.id === item.id)?.count ?? 0 : "—"}</span></label>)}</fieldset>
  const categorySummary = <section className={styles.categories} aria-labelledby="community-category-heading"><h2 id="community-category-heading" className={styles.categoryHeading}>Categorías</h2>{catalogError ? <p>No se pudieron cargar las categorías.</p> : !catalogs ? <p role="status">Cargando categorías…</p> : <ul className={styles.categorySummary}>{catalogs.categorias.map(item => <li key={item.id}><span className={styles.categoryEmblem} data-category={item.id} aria-hidden="true"><MaterialIcon name={categoryIcons[item.id] ?? "star"} className={styles.categoryIcon} /></span><span>{item.nombre}</span><span className={styles.categoryCount}>{data?.categoryCounts ? data.categoryCounts.find(entry => entry.id === item.id)?.count ?? 0 : "—"}</span></li>)}</ul>}</section>
  const featured = <section className={styles.featured}><h2>Equipos destacados</h2>{error ? <p>No se pudieron cargar los equipos.</p> : !data ? <p role="status">Cargando equipos…</p> : !data.featuredTeams ? <p>Equipos no disponibles.</p> : data.featuredTeams.length === 0 ? <p>No hay equipos destacados.</p> : <ol>{data.featuredTeams.map((entry, index) => <li key={entry.team.slug}><span>{index + 1}</span><TeamLogo slug={entry.team.slug} className={styles.featuredLogo} /><div><strong>{entry.team.nombre}</strong><small>{entry.positiveCount} positivos · {entry.adoptionCount} usos · {entry.publicationCount} publicaciones</small></div></li>)}</ol>}</section>
  return <div className={styles.catalog}>
    <div className={styles.heading}>
      <form className={styles.search} onSubmit={event => { event.preventDefault(); setSearch(q); setOffset(0) }}><label className="sr-only" htmlFor="community-search">Buscar logros, equipos o categorías</label><input id="community-search" className={field} maxLength={120} value={q} onChange={event => setQ(event.target.value)} placeholder="Buscar logros, equipos o categorías" /><button className="min-h-11 rounded-md bg-[var(--team-primary)] px-4 font-semibold text-white">Buscar</button></form>
    </div>
    <div className={styles.toolbar}><div className={styles.orders} aria-label="Ordenar logros">{[["relevant", "Relevantes"], ["popular", "Populares"], ["recent", "Recientes"]].map(([value, label]) => <button key={value} type="button" aria-pressed={order === value} onClick={() => { setOrder(value); setOffset(0) }}>{label}</button>)}</div>
      <div className={styles.filters}>
      <details name="community-filters" className={styles.categoryMenu} onKeyDown={closeFilterOnEscape}><summary className={`${field} flex cursor-pointer items-center`}>Categorías {categories.length ? `(${categories.length})` : ""}</summary><div className={styles.categoryPanel}>{categoryFilters}</div></details>
      <label className="sr-only" htmlFor="community-kind">Tipo de logro</label><select id="community-kind" className={field} value={kind} onChange={event => { setKind(event.target.value); setOffset(0) }}><option value="">Todos los tipos</option><option value="STANDARD">Estándar</option><option value="PROGRESSIVE">Progresivo</option><option value="LEVELLED">Por niveles</option></select>
      <details name="community-filters" className={styles.sports} onKeyDown={closeFilterOnEscape}><summary className={`${field} flex cursor-pointer items-center`}>Deportes {sports.length ? `(${sports.length})` : ""}</summary><fieldset className={styles.sportsPanel}><legend className="sr-only">Filtrar deportes</legend><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={sports.includes("general")} onChange={event => { setSports(event.target.checked ? ["general"] : []); setOffset(0) }} />Solo General</label>{catalogs?.deportes.map(item => <label className="flex min-h-11 items-center gap-2" key={item.id}><input type="checkbox" checked={sports.includes(item.id)} disabled={!sports.includes(item.id) && sports.filter(value => value !== "general").length >= 4} onChange={event => { setSports(current => event.target.checked ? [...current.filter(value => value !== "general"), item.id] : current.filter(value => value !== item.id)); setOffset(0) }} />{item.nombre}</label>)}</fieldset></details>
      </div>
      <div className={styles.viewControls} role="group" aria-label="Vista del catálogo"><button type="button" aria-label="Vista cuadrícula" title="Vista cuadrícula" aria-pressed={view === "grid"} onClick={() => setView("grid")}><MaterialIcon name="dashboard" /></button><button type="button" aria-label="Vista lista" title="Vista lista" aria-pressed={view === "list"} onClick={() => setView("list")}><MaterialIcon name="menu" /></button></div>
    </div>
    <details className={styles.featuredMobile}><summary>Equipos destacados</summary>{featured}</details>
    {catalogError ? <p role="alert" className="mt-3">{catalogError} <button className="underline" onClick={() => { setCatalogError(""); setRevision(n => n + 1) }}>Reintentar</button></p> : null}
    {error ? <p role="alert" className="mt-4">{error} <button className="underline" onClick={() => setRevision(n => n + 1)}>Reintentar</button></p> : null}
    <div className={styles.content}><div className={styles.gallery} role="region" aria-label="Logros de la comunidad" tabIndex={0}>{!error && (!data ? <p role="status" className="mt-6">Cargando logros…</p> : data.items.length === 0 ? <p className="mt-6">No hay logros para estos filtros.</p> : <><div className={styles.grid} data-view={view}>{data.items.map(item => {
      const category = item.classification.categoryIds.map(id => catalogs?.categorias.find(entry => entry.id === id)?.nombre).filter(Boolean).join(" · ")
      const origin = `${item.team.nombre} · ${item.signature ?? "Anónimo"}`
      return <article key={item.id} className={styles.card}><Link className={styles.cardLink} href={`/comunidad/${item.id}${slug ? `?team=${encodeURIComponent(slug)}` : ""}`}><AchievementMedia name={item.definition.nombre} src={`/api${item.imageUrl}`} variant="landscape" className={styles.media} /><div className={styles.cardBody}><h2 className="team-display font-bold" title={item.definition.nombre}>{item.definition.nombre}</h2><p className={styles.description}>{item.definition.descripcion}</p>{item.definition.kind === "LEVELLED" ? <p className={styles.levels}>{item.definition.levels?.length ?? 0} niveles</p> : null}<div className={styles.metadata}><div className={styles.origin}><TeamLogo slug={item.team.slug} className={styles.originLogo} /><span>{origin}</span></div><span className={styles.categoryBadge}>{category}</span></div></div></Link><div className={styles.metrics}><button type="button" aria-label={`${item.positiveByMe ? "Retirar voto de" : "Votar por"} ${item.definition.nombre}: ${item.positiveCount} votos`} aria-pressed={item.positiveByMe} disabled={voting !== null} onClick={() => vote(item.id, item.positiveByMe)}><svg aria-hidden="true" viewBox="0 0 24 24" fill={item.positiveByMe ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0 0 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" /></svg>{item.positiveCount}</button><span><MaterialIcon name="groups" />{item.adoptionCount} equipos</span></div></article>
    })}</div><div className="mt-6 flex items-center gap-4"><button className="min-h-11 underline disabled:opacity-40" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>Anterior</button><span>{offset + 1}–{Math.min(offset + data.items.length, data.total)} de {data.total}</span><button className="min-h-11 underline disabled:opacity-40" disabled={offset + data.limit >= data.total} onClick={() => setOffset(offset + data.limit)}>Siguiente</button></div></>)}</div><aside className={styles.rail} aria-label="Equipos destacados y categorías" tabIndex={0}>{featured}{categorySummary}<Image className={styles.librarySidebarBanner} src="/images/community/library-close-20261112/library-sidebar.webp" alt="" aria-hidden width={560} height={380} sizes="280px" /></aside></div>
  </div>
}
