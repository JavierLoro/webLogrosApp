"use client"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Oswald } from "next/font/google"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { PlayerAvatar } from "@/app/components/team/PlayerAvatar"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import { ApiError, apiFetch } from "@/lib/api"
import type { PlayerProfile, TeamStatistic } from "@/types/api"
import { filterProfileAchievements, normalizeProfileFilters, pageCount, profilePage, updateProfileQuery } from "./playerProfileFilters"
import styles from "./PlayerProfileView.module.css"

const date = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Madrid" })
const number = new Intl.NumberFormat("es-ES")
const profileHeading = Oswald({ subsets: ["latin"], weight: ["500", "600"], display: "swap", variable: "--profile-heading" })
type Tab = "resumen" | "logros" | "actividad" | "estadisticas" | "temporadas"
type ActivityItem = PlayerProfile["recentAwards"][number]
type ActivityPage = { items: ActivityItem[]; total: number; offset: number; limit: number }
const tabNames: Record<Tab, string> = { resumen: "Resumen", logros: "Logros", actividad: "Actividad", estadisticas: "Estadísticas", temporadas: "Temporadas" }

function tabOf(value: string | null): Tab { return value && Object.prototype.hasOwnProperty.call(tabNames, value) ? value as Tab : "resumen" }

export function PlayerProfileView({ profile, slug, teamName, currentUserId, playerId }: { profile: PlayerProfile; slug: string; teamName: string; currentUserId: number; playerId?: number }) {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams()
  const { player, achievements, summary } = profile
  const tab = tabOf(params.get("tab"))
  const { seasonId, withSeason } = useTeamSeason()
  const page = profilePage(params.get("page"))
  const id = playerId ?? player.id, base = `/equipos/${encodeURIComponent(slug)}`
  const [activityRetry, setActivityRetry] = useState(0)
  const activityKey = JSON.stringify([slug, id, seasonId, page, activityRetry])
  const [activityState, setActivityState] = useState<{ key: string; data?: ActivityPage; error?: ApiError } | null>(null)
  const currentActivity = activityState?.key === activityKey ? activityState : null
  const activity = currentActivity?.data ?? null
  const activityError = currentActivity?.error ?? null
  const loading = !currentActivity
  const update = (values: Record<string, string | null>) => {
    const next = updateProfileQuery(params.toString(), values)
    router.push(`${pathname}${next ? `?${next}` : ""}`)
  }
  useEffect(() => {
    if (tab !== "actividad") return
    const controller = new AbortController()
    apiFetch<ActivityPage>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/jugadores/${id}/actividad?offset=${page * 20}&limit=20`), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setActivityState({ key: activityKey, data }) })
      .catch(error => { if (!controller.signal.aborted) setActivityState({ key: activityKey, error: error instanceof ApiError ? error : new ApiError("No se pudo cargar la actividad", 500) }) })
    return () => controller.abort()
  }, [tab, slug, id, page, seasonId, activityKey, withSeason])
  const { q: query, status, kind, category } = normalizeProfileFilters({ q: params.get("q") ?? "", status: params.get("status") ?? "all", kind: params.get("kind") ?? "all", category: params.get("category") ?? "all" })
  const filtered = useMemo(() => filterProfileAchievements(achievements, { q: query, status, kind, category }), [achievements, query, status, kind, category])
  const earned = achievements.filter(a => a.earnedByPlayer).sort((a, b) => (b.earnedAt ?? "").localeCompare(a.earnedAt ?? "")), progressing = achievements.filter(a => a.progress?.status === "IN_PROGRESS" || a.progress?.status === "ELIGIBLE")
  const tabHref = (value: Tab) => { const next = new URLSearchParams(params.toString()); if (value === "resumen") next.delete("tab"); else next.set("tab", value); next.delete("page"); return `${pathname}${next.size ? `?${next}` : ""}` }
  const stats = [{ label: "Puntos totales", value: player.puntos == null ? "—" : number.format(player.puntos), icon: "emoji_events" as const }, { label: "Logros conseguidos", value: summary.earnedAchievementsCount == null ? "—" : number.format(summary.earnedAchievementsCount), icon: "star" as const }, { label: "En progreso", value: number.format(profile.statistics?.progressCounts.inProgress ?? progressing.length), icon: "track_changes" as const }, { label: "Posición en el equipo", value: player.position == null ? "—" : `#${number.format(player.position)}`, icon: "leaderboard" as const }]
  const currentPage = pageCount(filtered.length, page).page
  return <div className={`${styles.profile} ${profileHeading.variable}`}><nav aria-label="Ruta" className={styles.breadcrumb}><Link href={`${base}/jugadores`}>Jugadores</Link><span aria-hidden="true">/</span><span>{player.displayName}</span></nav><header className={styles.hero}><PlayerAvatar userId={player.id} name={player.displayName} size="identity" imageSize={256} className={styles.avatar} /><div className={styles.identity}><div className={styles.titleRow}><h1>{player.displayName}</h1>{player.id === currentUserId && <span className={styles.you}>Tú</span>}</div><p>Miembro desde <time dateTime={player.joinedAt}>{date.format(new Date(player.joinedAt))}</time></p><span className={styles.role}>{player.role === "TEAM_ADMIN" ? "Administrador" : "Jugador"} · {teamName}</span></div></header><nav className={styles.tabs} aria-label="Secciones del perfil">{(Object.keys(tabNames) as Tab[]).map(value => <Link key={value} href={tabHref(value)} aria-current={tab === value ? "page" : undefined}>{tabNames[value]}</Link>)}{player.id === currentUserId && <Link href="/perfil" className={styles.edit}>Editar perfil</Link>}</nav><dl className={styles.stats}>{stats.map(stat => <div key={stat.label}><span className={styles.statIcon}><MaterialIcon name={stat.icon} className="size-6" /></span><div><dt>{stat.label}</dt><dd>{stat.value}</dd></div></div>)}</dl>{tab === "resumen" && <Summary profile={profile} earned={earned} progressing={progressing} base={base} seasonId={seasonId} />}{tab === "logros" && <Achievements items={filtered.slice(currentPage * 20, currentPage * 20 + 20)} all={achievements} base={base} query={query} status={status} kind={kind} category={category} update={update} page={currentPage} total={filtered.length} />}{tab === "actividad" && <Activity data={activity} loading={loading} error={activityError} base={base} page={page} update={update} retry={() => setActivityRetry(value => value + 1)} />}{tab === "estadisticas" && <Statistics slug={slug} playerId={id} seasonId={seasonId} profile={profile} />}{tab === "temporadas" && <Seasons profile={profile} seasonId={seasonId} />}</div>
}

function ActivityList({ items, base }: { items: ActivityItem[]; base: string }) { return <ul className={styles.activity}>{items.map(item => <li key={item.id}><span className={styles.activityIcon}><MaterialIcon name="emoji_events" className="size-5" /></span><div><strong><Link href={`${base}/logros/${item.logro.id}`}>{item.logro.nombre}</Link></strong><p>Logro concedido</p></div><time dateTime={item.fecha}>{date.format(new Date(item.fecha))}</time></li>)}</ul> }
function Pager({ page, total, update }: { page: number; total: number; update: (values: Record<string, string | null>) => void }) { const { max } = pageCount(total, page); return <div className="mt-5 flex flex-wrap items-center gap-3 text-sm"><button className="min-h-11 underline disabled:opacity-40" disabled={!page} onClick={() => update({ page: String(page - 1) })}>Anterior</button><span>Página {page + 1} de {max + 1}</span><button className="min-h-11 underline disabled:opacity-40" disabled={page >= max} onClick={() => update({ page: String(page + 1) })}>Siguiente</button></div> }
function Summary({ profile, earned, progressing, base, seasonId }: { profile: PlayerProfile; earned: PlayerProfile["achievements"]; progressing: PlayerProfile["achievements"]; base: string; seasonId: string | null }) {
  const { player, ranking, recentAwards } = profile
  const progressValue = (achievement: PlayerProfile["achievements"][number]) => achievement.progress?.currentValue ?? 0
  const progressTarget = (achievement: PlayerProfile["achievements"][number]) => achievement.progress?.targetValue ?? 0
  const rankedPlayers = ranking.players.slice(0, 3)
  const levelled = profile.achievements.filter(achievement => achievement.progress?.level)
  const levels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }
  return <div className={styles.grid}>
    <TeamSurface className={styles.panel}><h2>Sobre el jugador</h2><dl className={styles.details}><div><dt>Nombre</dt><dd>{player.displayName}</dd></div><div><dt>Rol</dt><dd>{player.role === "TEAM_ADMIN" ? "Administrador" : "Jugador"}</dd></div><div><dt>Miembro desde</dt><dd>{date.format(new Date(player.joinedAt))}</dd></div></dl></TeamSurface>
    <TeamSurface className={styles.panel}><div className={styles.panelHeading}><h2>Logros destacados</h2><Link href={`${base}/jugadores/${player.id}?tab=logros${seasonId ? `&seasonId=${seasonId}` : ""}`}>Ver todos ({earned.length}) →</Link></div>{earned.length ? <ul className={styles.achievements}>{earned.slice(0, 5).map(a => <li key={a.id}><Link href={`${base}/logros/${a.id}`}><AchievementMedia name={a.nombre} variant="square" src={`/api${base}/logros/${a.id}/imagen?size=320`} className={styles.achievementMedia} /><strong>{a.nombre}</strong><time dateTime={a.earnedAt ?? undefined}>{a.earnedAt ? date.format(new Date(a.earnedAt)) : "Fecha no disponible"}</time></Link></li>)}</ul> : <p className={styles.empty}>Todavía no hay logros conseguidos.</p>}</TeamSurface>
    <TeamSurface className={styles.panel}><div className={styles.panelHeading}><h2>Posición en el equipo</h2><Link href={`${base}/ranking`}>Ver ranking →</Link></div><p className={styles.position}>{player.position == null ? "Sin participación" : `#${player.position} de ${ranking.total}`}</p><ul className={styles.ranking}>{rankedPlayers.map(row => <li key={row.id} className={row.id === player.id ? styles.selected : ""}><span>{row.position}</span><PlayerAvatar userId={row.historical ? undefined : row.id} name={row.displayName} size="table" imageSize={96} /><span className={styles.rankName}>{row.displayName}</span><strong>{number.format(row.puntos)} pts</strong></li>)}</ul></TeamSurface>
    <TeamSurface className={styles.panel}><h2>Progreso</h2>{progressing.length ? <ul className={styles.progress}>{progressing.slice(0, 3).map(a => <li key={a.id}><Link href={`${base}/logros/${a.id}`}>{a.nombre}</Link><span>{progressTarget(a) ? `${progressValue(a)} / ${progressTarget(a)}` : "En progreso"}</span>{progressTarget(a) ? <progress aria-label={`Progreso de ${a.nombre}`} value={progressValue(a)} max={progressTarget(a)} /> : null}</li>)}</ul> : <p className={styles.empty}>No hay logros en progreso.</p>}</TeamSurface>
    <TeamSurface className={styles.panel}><div className={styles.panelHeading}><h2>Actividad reciente</h2><Link href={`${base}/jugadores/${player.id}?tab=actividad${seasonId ? `&seasonId=${encodeURIComponent(seasonId)}` : ""}`}>Ver toda la actividad →</Link></div>{recentAwards.length ? <ActivityList items={recentAwards} base={base} /> : <p className={styles.empty}>Todavía no hay concesiones.</p>}</TeamSurface>
    {levelled.length > 0 && <TeamSurface className={styles.panel}><h2>Niveles conseguidos</h2><ul className={styles.levels}>{levelled.map(achievement => <li key={achievement.id}><span>{achievement.nombre}</span><strong>{achievement.progress?.level && levels[achievement.progress.level]}</strong></li>)}</ul></TeamSurface>}
  </div>
}
function Achievements({ items, all, base, query, status, kind, category, update, page, total }: { items: PlayerProfile["achievements"]; all: PlayerProfile["achievements"]; base: string; query: string; status: string; kind: string; category: string; update: (values: Record<string, string | null>) => void; page: number; total: number }) { const categories = [...new Set(all.map(a => a.categoria).filter(Boolean))] as string[]; const safeStatus = ["all", "earned", "NOT_STARTED", "IN_PROGRESS", "ELIGIBLE"].includes(status) ? status : "all"; return <section className={styles.grid}><TeamSurface className={`${styles.panel} col-span-full`}><div className={styles.panelHeading}><h2>Todos los logros</h2><span>{total} resultados</span></div><div className="mt-4 grid gap-2 sm:grid-cols-4"><input aria-label="Buscar logros" className="min-h-11 rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 text-sm" value={query} onChange={e => update({ q: e.target.value || null, page: null })} placeholder="Buscar" /><select aria-label="Estado" value={safeStatus} onChange={e => update({ status: e.target.value === "all" ? null : e.target.value, page: null })}><option value="all">Todos los estados</option><option value="earned">Conseguidos</option><option value="NOT_STARTED">Sin empezar</option><option value="IN_PROGRESS">En progreso</option><option value="ELIGIBLE">Elegibles</option></select><select aria-label="Tipo" value={["all", "STANDARD", "PROGRESSIVE", "LEVELLED"].includes(kind) ? kind : "all"} onChange={e => update({ kind: e.target.value === "all" ? null : e.target.value, page: null })}><option value="all">Todos los tipos</option><option value="STANDARD">Estándar</option><option value="PROGRESSIVE">Progresivos</option><option value="LEVELLED">Con niveles</option></select><select aria-label="Categoría" value={category} onChange={e => update({ category: e.target.value === "all" ? null : e.target.value, page: null })}><option value="all">Todas las categorías</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select></div>{items.length ? <ul className={styles.achievements}>{items.map(a => <li key={a.id}><Link href={`${base}/logros/${a.id}`}><AchievementMedia name={a.nombre} variant="square" src={`/api${base}/logros/${a.id}/imagen?size=320`} className={styles.achievementMedia} /><strong>{a.nombre}</strong><span>{a.earnedByPlayer && a.statisticLink?.provisional ? "Líder provisional" : a.earnedByPlayer ? "Conseguido" : a.progress?.status === "IN_PROGRESS" ? "En progreso" : a.progress?.status === "ELIGIBLE" ? "Elegible" : a.progressAvailable === false ? "Sin registro de progreso" : "Sin empezar"}</span>{a.statisticLink ? <small>Vinculado a {a.statisticLink.name}: {a.statisticLink.sourceValue ?? "—"}{a.statisticLink.threshold !== null ? ` / ${a.statisticLink.threshold}` : ""}</small> : null}</Link></li>)}</ul> : <p className={styles.empty}>No hay logros con estos filtros.</p>}<Pager page={page} total={total} update={update} /></TeamSurface></section> }
function Activity({ data, loading, error, base, page, update, retry }: { data: ActivityPage | null; loading: boolean; error: ApiError | null; base: string; page: number; update: (values: Record<string, string | null>) => void; retry: () => void }) {
  return <section className={styles.grid}>
    <TeamSurface className={`${styles.panel} col-span-full`}>
      <h2>Actividad completa</h2>
      {loading ? <p role="status">Cargando actividad…</p>
        : error ? <p role="alert">{error.message} <button className="min-h-11 underline" onClick={retry}>Reintentar</button></p>
        : data?.items.length ? <><p>{data.total} concesiones</p><ActivityList items={data.items} base={base} /><Pager page={page} total={data.total} update={update} /></>
        : data && data.total > 0 ? <p>No hay actividad en esta página. <button className="min-h-11 underline" onClick={() => update({ page: null })}>Volver al principio</button></p>
        : <p className={styles.empty}>Todavía no hay concesiones.</p>}
    </TeamSurface>
  </section>
}
function Statistics({ profile, slug, playerId, seasonId }: { profile: PlayerProfile; slug: string; playerId: number; seasonId: string | null }) {
  const { readKey, withSeason } = useTeamSeason()
  const fallback = profile.statistics
  const [rows, setRows] = useState<TeamStatistic[] | null>(null)
  const [error, setError] = useState("")
  const [pendingActivation, setPendingActivation] = useState(false)
  const [retry, setRetry] = useState(0)
  const requestKey = `${slug}:${playerId}:${seasonId ?? "current"}:${readKey}`
  const [loadedKey, setLoadedKey] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    apiFetch<TeamStatistic[]>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/jugadores/${playerId}/estadisticas`), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setRows(data); setLoadedKey(requestKey); setError(""); setPendingActivation(false) } })
      .catch(cause => { if (!controller.signal.aborted) { const pending = cause instanceof ApiError && cause.status === 503 && cause.message.toLowerCase().includes("pendientes de activación"); setPendingActivation(pending); setError(pending ? "Las estadísticas personalizadas están pendientes de activación." : cause instanceof ApiError ? cause.message : "No se pudieron cargar las estadísticas") } })
    return () => controller.abort()
  }, [slug, playerId, retry, requestKey, withSeason])
  let content: ReactNode
  if (pendingActivation && fallback) content = <div className="space-y-4"><p role="status" className="text-sm text-[var(--team-muted)]">{error}</p><div><h3 className="team-display text-lg font-bold">Estadísticas de logros</h3><dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["Visibles", fallback.visibleAchievements], ["Conseguidos", fallback.earnedVisibleAchievements], ["Progreso", `${fallback.earnedPercentage}%`], ["Niveles alcanzados", fallback.reachedLevels]].map(([label, value]) => <div key={String(label)} className="rounded-md border border-[var(--team-line)] p-3"><dt className="text-xs text-[var(--team-muted)]">{label}</dt><dd className="mt-1 text-lg font-semibold">{value}</dd></div>)}</dl></div><button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Reintentar</button></div>
  else if (loadedKey !== requestKey || rows === null) content = error ? <p role="alert">{error}</p> : <p role="status">Cargando estadísticas…</p>
  else if (!rows.length) content = <p className={styles.empty}>No hay estadísticas personalizadas registradas.</p>
  else content = <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm"><thead><tr className="border-b border-[var(--team-line)] text-[var(--team-muted)]"><th className="py-3">Métrica</th><th className="py-3">Temporada</th><th className="py-3">Global</th></tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-b border-[var(--team-line)]"><th className="break-words py-3 font-semibold [overflow-wrap:anywhere]">{row.name}{row.unit ? <span className="ml-2 text-xs font-normal text-[var(--team-muted)]">{row.unit}</span> : null}</th><td className="py-3">{row.values[0]?.value ?? "—"}</td><td className="py-3 font-semibold">{row.global ?? "—"}</td></tr>)}</tbody></table></div>
  return <section className={`${styles.grid} [&_table]:table-fixed [&_table]:min-w-0`}><TeamSurface className={`${styles.panel} col-span-full`}><div className={styles.panelHeading}><h2>Estadísticas</h2><span className="text-sm text-[var(--team-muted)]">Temporada y acumulado</span></div>{content}</TeamSurface></section>
}
function Seasons({ profile, seasonId }: { profile: PlayerProfile; seasonId: string | null }) { const rows = profile.seasonComparisons ?? []; const pathname = usePathname(); const params = useSearchParams(); const seasonHref = (id: number) => `${pathname}?${updateProfileQuery(params.toString(), { tab: "temporadas", seasonId: String(id), page: null })}`; return <section className={styles.grid}><TeamSurface className={`${styles.panel} col-span-full`}><div className={styles.panelHeading}><h2>Temporadas</h2></div>{rows.length ? <ul className={styles.levels}>{rows.map(row => <li key={row.seasonId}>{row.available ? <Link href={seasonHref(row.seasonId)} aria-current={seasonId === String(row.seasonId) ? "page" : undefined}><span>{row.name}</span><strong>{row.participated ? `${row.puntos == null ? "—" : `${row.puntos} pts`} · ${row.position == null ? "sin posición" : `#${row.position}`}` : "Sin participación"}</strong></Link> : <span><span>{row.name}</span><strong>Sin datos de esa temporada</strong></span>}</li>)}</ul> : <p className={styles.empty}>No hay comparativas históricas disponibles.</p>}</TeamSurface></section> }
