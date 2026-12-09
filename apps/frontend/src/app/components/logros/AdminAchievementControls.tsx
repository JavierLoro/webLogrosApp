"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { AchievementProgressDisplay } from "./AchievementProgressDisplay"
import type { AchievementLevelName, AchievementProgress, VisibleAchievement } from "@/types/api"
import { controlBody, operationUUID, type ControlAction } from "./controlModel"

const field = "mt-2 min-h-11 w-full rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 py-2 text-sm"
const button = "min-h-11 rounded-md bg-[var(--team-primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
const labels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" } as const
type Route = { id: number; scope: "PERMANENT" | "SEASONAL"; season: { id: number; name: string; status: string } | null; generation: number; currentValue: number; endedAt: string | null; version: number; level: AchievementLevelName | null; effectivePoints: number }

export function AdminAchievementControls({ achievement, slug, onUpdate }: { achievement: VisibleAchievement; slug: string; onUpdate: () => void }) {
  const base = `/api/equipos/${encodeURIComponent(slug)}`
  const endpoint = `${base}/logros/${achievement.id}`
  const [members, setMembers] = useState<{ id: number; displayName: string; historical: boolean; archived: boolean }[]>([])
  const [userId, setUserId] = useState("")
  const [routes, setRoutes] = useState<Route[] | null>(null)
  const [progress, setProgress] = useState<AchievementProgress | null>(null)
  const [routeId, setRouteId] = useState("")
  const [action, setAction] = useState<ControlAction>("GRANT")
  const [level, setLevel] = useState<AchievementLevelName | "">("")
  const [value, setValue] = useState("")
  const [reason, setReason] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const pending = useRef<{ fingerprint: string; operationKey: string } | null>(null)
  const request = useRef<AbortController | null>(null)
  const submitting = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    const invalidate = () => { controller.abort(); request.current?.abort(); setMembers([]); setUserId(""); setRoutes(null); setProgress(null); setError("La sesión ha cambiado.") }
    window.addEventListener("auth-change", invalidate)
    apiFetch<{ id: number; displayName: string; historical: boolean; archived: boolean }[]>(`${endpoint}/control-jugadores`, { signal: controller.signal }).then(data => { if (!controller.signal.aborted) setMembers(data) }).catch(cause => { if (!controller.signal.aborted) { setMembers([]); setUserId(""); setError(cause instanceof Error ? cause.message : "No se pudieron cargar los miembros.") } })
    return () => { controller.abort(); request.current?.abort(); window.removeEventListener("auth-change", invalidate) }
  }, [endpoint])
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    setRoutes(null); setProgress(null)
    Promise.all([apiFetch<Route[]>(`${endpoint}/recorridos?userId=${encodeURIComponent(userId)}`, { signal: controller.signal }), apiFetch<AchievementProgress | null>(`${endpoint}/progreso?userId=${encodeURIComponent(userId)}`, { signal: controller.signal }).catch(cause => { if (cause instanceof ApiError && cause.status === 404) return null; throw cause })]).then(([rows, current]) => { if (!controller.signal.aborted) { setRoutes(rows); setProgress(current) } }).catch(cause => { if (!controller.signal.aborted) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setMembers([]); setUserId("") } setError(cause instanceof Error ? cause.message : "No se pudieron cargar los recorridos.") } })
    return () => controller.abort()
  }, [endpoint, userId, revision])
  const route = routes?.find(row => String(row.id) === routeId)
  const selected = route ?? (routeId === "current" ? progress : null)
  const manualBlocked = !!achievement.statisticLink && route?.season?.status !== "CLOSED"
  const numeric = value.trim() !== "" && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 2147483647
  const valid = !manualBlocked && !!selected && !!reason.trim() && (action !== "GRANT" || achievement.kind !== "LEVELLED" || !!level) && (!action.startsWith("CORRECT_") || numeric)
  async function submit() {
    if (manualBlocked || !valid || !selected || busy || submitting.current) return
    const selectedLevel = achievement.levels.find(item => item.level === level)
    const target = achievement.kind === "LEVELLED" ? selectedLevel?.targetValue : achievement.kind === "PROGRESSIVE" ? achievement.targetValue : null
    const exception = action === "GRANT" && target != null && selected.currentValue < target
    if (exception && !window.confirm("La meta no está alcanzada. ¿Conceder por excepción con el motivo indicado?")) return
    if (action === "REVOKE" && !window.confirm(level ? "Se revocará este nivel y los superiores. ¿Continuar?" : "Se revocará el logro completo. ¿Continuar?")) return
    if (route?.season?.status === "CLOSED" && !window.confirm("La temporada está cerrada: se conservará el original y se creará una revisión. ¿Continuar?")) return
    const body = controlBody({ userId: Number(userId), seasonId: route ? route.season?.id ?? null : progress!.seasonId, routeId: route?.id ?? progress?.routeId ?? null, version: selected.version, action, level, value, reason, exception })
    const fingerprint = JSON.stringify(body)
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, operationKey: operationUUID() }
    const controller = new AbortController(); request.current = controller; submitting.current = true; setBusy(true); setError(""); setNotice("")
    try {
      await apiFetch(`${endpoint}/control`, { method: "POST", signal: controller.signal, body: JSON.stringify({ ...body, operationKey: pending.current.operationKey }) })
      if (controller.signal.aborted) return
      pending.current = null; setNotice("Cambio guardado."); setReason(""); setValue(""); onUpdate(); setRevision(n => n + 1)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setMembers([]); setUserId(""); setRoutes(null); setProgress(null); pending.current = null }
      if (cause instanceof ApiError && cause.status === 409) { pending.current = null; setRevision(n => n + 1) }
      setError(cause instanceof Error ? cause.message : "No se pudo guardar el cambio.")
    } finally { submitting.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  return <TeamSurface><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="team-display text-2xl font-extrabold">Administrar logro</h2><div className="flex flex-wrap gap-3"><Link className="underline" href={`/equipos/${encodeURIComponent(slug)}/admin/logros/${achievement.id}/editar`}>Editar definición</Link>{achievement.statisticLink ? <Link className="underline" href={`/equipos/${encodeURIComponent(slug)}/admin/estadisticas?statisticId=${achievement.statisticLink.statisticId}`}>Editar estadística vinculada</Link> : null}</div></div>
    <div className="mt-4"><label htmlFor="control-person" className="block text-sm font-semibold">Persona</label><select id="control-person" className={field} value={userId} disabled={busy} onChange={event => { if (userId === event.target.value) return; setUserId(event.target.value); setRouteId(""); setRoutes(null); setProgress(null); pending.current = null; setError("") }}><option value="">Selecciona una persona</option>{members.map(member => <option key={member.id} value={member.id}>{member.displayName}{member.historical || member.archived ? " · Histórico" : ""}</option>)}</select></div>
    {userId && !routes && !error ? <p role="status" className="mt-3">Cargando recorridos…</p> : null}
    {routes ? <><label className="mt-4 block text-sm font-semibold">Recorrido<select className={field} value={routeId} onChange={event => { setRouteId(event.target.value); pending.current = null }}><option value="">Selecciona un recorrido</option>{progress ? <option value="current">Periodo actual{progress.routeId ? ` · generación #${progress.routeId}` : " · sin iniciar"}</option> : null}{routes.map(item => <option key={item.id} value={item.id}>{item.season?.name ?? "Permanente"} · generación {item.generation}{item.endedAt ? " · finalizada" : ""}</option>)}</select></label>
      {route ? <p className="mt-3 text-sm">Avance: {route.currentValue} · Puntos efectivos: {route.effectivePoints} · Nivel: {route.level ? labels[route.level] : "sin conceder"}{route.season?.status === "CLOSED" ? " · Temporada cerrada" : ""}</p> : routeId === "current" ? <div className="mt-3"><AchievementProgressDisplay progress={progress} /></div> : null}
      {selected && manualBlocked ? <p className="mt-4 text-sm text-[var(--team-muted)]">Este logro está vinculado a {achievement.statisticLink!.name}. La concesión, retirada y corrección se gestionan desde <Link className="underline" href={`/equipos/${encodeURIComponent(slug)}/admin/estadisticas?statisticId=${achievement.statisticLink!.statisticId}&playerId=${userId}`}>Editar estadística</Link>.</p> : null}
      {selected && achievement.statisticLink && route?.season?.status === "CLOSED" ? <p className="mt-4 text-sm text-[var(--team-muted)]">La temporada está cerrada: puedes conservar la rectificación explícita de esta ruta histórica.</p> : null}
      {selected && !manualBlocked ? <div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-sm">Acción<select className={field} value={action} onChange={event => { setAction(event.target.value as ControlAction); setLevel(""); pending.current = null }}><option value="GRANT">Conceder</option><option value="REVOKE">Revocar</option><option value="CORRECT_PROGRESS">Corregir avance</option><option value="CORRECT_POINTS">Corregir puntos</option></select></label>
      {achievement.kind === "LEVELLED" && (action === "GRANT" || action === "REVOKE") ? <label className="text-sm">Nivel<select className={field} value={level} onChange={event => setLevel(event.target.value as AchievementLevelName | "")}><option value="">{action === "REVOKE" ? "Todo el logro" : "Selecciona un nivel"}</option>{achievement.levels.map(item => <option key={item.level} value={item.level}>{labels[item.level]} · meta {item.targetValue}</option>)}</select></label> : null}
      {action.startsWith("CORRECT_") ? <label className="text-sm">Valor absoluto<input className={field} type="number" min="0" max="2147483647" step="1" value={value} onChange={event => setValue(event.target.value)} /></label> : null}
      <label className="text-sm sm:col-span-2">Motivo<textarea className={field} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} required /></label><p className="text-sm text-[var(--team-muted)] sm:col-span-2">Corregir avance o puntos no concede ni revoca automáticamente.</p><button type="button" className={button} disabled={!valid || busy} onClick={submit}>{busy ? "Guardando…" : "Confirmar cambio"}</button></div> : null}</> : null}
    {error ? <p role="alert" className="mt-4 text-sm text-[var(--lb-color-danger)]">{error} <button className="underline" onClick={() => { setError(""); setRevision(n => n + 1) }}>Recargar</button></p> : null}{notice ? <p role="status" className="mt-4 text-sm">{notice}</p> : null}</TeamSurface>
}
