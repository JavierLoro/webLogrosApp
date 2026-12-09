"use client"

import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import type { Season, VisibleAchievement } from "@/types/api"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { ImageUploader } from "@/app/components/media/ImageUploader"
import { AdminAchievementControls } from "@/app/components/logros/AdminAchievementControls"
import { LevelsEditor } from "../../../../logros/nuevo/LevelFields"
import { emptyLevels, prepareAchievementSubmission, type AchievementFormValues } from "../../../../logros/nuevo/formModel"

const field = "mt-2 min-h-11 w-full rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 py-2 text-sm"
type Preview = { definitionHash: string; from: { scope: string; seasonId: number | null }; to: { scope: string; seasonId: number | null; seasonName: string | null }; affected: number; conflicts: number }

export default function EditAchievement() {
  const { slug, id } = useParams<{ slug: string; id: string }>()
  return <Editor key={`${slug}:${id}`} slug={slug} id={id} />
}
function Editor({ slug, id }: { slug: string; id: string }) {
  const router = useRouter()
  const base = `/api/equipos/${encodeURIComponent(slug)}`
  const endpoint = `${base}/logros/${encodeURIComponent(id)}`
  const back = `/equipos/${encodeURIComponent(slug)}/admin/logros`
  const [original, setOriginal] = useState<VisibleAchievement | null>(null)
  const [values, setValues] = useState<AchievementFormValues | null>(null)
  const [seasons, setSeasons] = useState<Season[]>([])
  const [source, setSource] = useState("")
  const [mode, setMode] = useState<"NEW" | "TRANSFER">("NEW")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [revision, setRevision] = useState(0)
  const mutation = useRef<AbortController | null>(null)
  const pending = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    const invalidate = () => { controller.abort(); mutation.current?.abort(); setOriginal(null); setValues(null); setSeasons([]); setError("La sesión ha cambiado.") }
    window.addEventListener("auth-change", invalidate)
    Promise.all([apiFetch<VisibleAchievement>(endpoint, { signal: controller.signal }), apiFetch<Season[]>(`${base}/temporadas`, { signal: controller.signal })]).then(([row, list]) => {
      if (controller.signal.aborted) return
      setOriginal(row); setSeasons(list); setConflict(false); setValues({ nombre: row.moderatedFields?.includes("NOMBRE") ? "" : row.nombre, descripcion: row.descripcion ?? "", puntos: String(row.puntos), categoria: row.categoria ?? "", criterios: row.criterios.length ? row.criterios : [""], kind: row.kind, scope: row.scope, targetValue: row.targetValue?.toString() ?? "", isSecret: row.isSecret, levels: row.levels.length ? row.levels.map(level => ({ level: level.level, targetValue: String(level.targetValue), totalPoints: String(level.totalPoints) })) : emptyLevels() })
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo cargar el logro.") })
    return () => { controller.abort(); mutation.current?.abort(); window.removeEventListener("auth-change", invalidate) }
  }, [base, endpoint, revision])
  const changedScope = !!original && !!values && original.scope !== values.scope
  const sourceId = original?.scope === "PERMANENT" ? null : source ? Number(source) : undefined
  async function runPreview() {
    if (!values || sourceId === undefined || busy || pending.current) return
    pending.current = true; setBusy(true); setError(""); const controller = new AbortController(); mutation.current = controller
    try { const result = await apiFetch<Preview>(`${endpoint}/alcance/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ scope: values.scope, sourceSeasonId: sourceId }) }); if (!controller.signal.aborted) setPreview(result) }
    catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo preparar el cambio.") }
    finally { pending.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!values || !original || busy || pending.current) return
    if ((original.moderatedFields?.includes("DESCRIPCION") && !values.descripcion.trim()) || (original.moderatedFields?.includes("CRITERIOS") && !values.criterios.some(value => value.trim()))) { setError("Corrige los campos retirados antes de guardar."); return }
    const prepared = prepareAchievementSubmission("TEAM_ADMIN", values)
    if (!prepared.ok || prepared.endpoint !== "logros") { setError(!prepared.ok ? Object.values(prepared.errors).join(" ") : "Revisa los campos."); return }
    if (changedScope && (!preview || preview.conflicts > 0 || sourceId === undefined)) { setError("Revisa la vista previa del cambio de alcance."); return }
    if (!window.confirm(changedScope ? `Se ${mode === "TRANSFER" ? "copiará el avance sin puntos ni concesiones" : "iniciará el avance en cero"}. ¿Guardar los cambios?` : "Se conservarán las concesiones y puntos existentes. ¿Guardar los cambios?")) return
    const controller = new AbortController(); mutation.current = controller; pending.current = true; setBusy(true); setError("")
    try {
      await apiFetch(`${endpoint}/definicion`, { method: "PATCH", signal: controller.signal, body: JSON.stringify({ definition: prepared.body, expectedScope: original.scope, expectedDefinitionHash: preview?.definitionHash ?? original.definitionHash, ...(changedScope ? { scopeChange: { mode, sourceSeasonId: sourceId } } : {}) }) })
      if (!controller.signal.aborted) router.push(`/equipos/${encodeURIComponent(slug)}/logros/${encodeURIComponent(id)}?compartir=1`)
    } catch (cause) { if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : "No se pudo guardar."); if (cause instanceof ApiError && cause.status === 409) { setPreview(null); setConflict(true) } if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setOriginal(null); setValues(null) } } }
    finally { pending.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  if (!values || !original) return <div>{error ? <p role="alert">{error} <button className="underline" onClick={() => { setError(""); setRevision(n => n + 1) }}>Reintentar</button></p> : <p role="status">Cargando logro…</p>}</div>
  return <><Link href={back} className="text-sm underline">← Volver a logros</Link><h1 className="team-display mt-4 text-3xl font-bold">Editar logro</h1><form onSubmit={submit} className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]"><div className="space-y-5">
    {original.moderatedFields?.length ? <p role="status">Corrige el contenido retirado: {original.moderatedFields.map(value => ({ NOMBRE: "nombre", DESCRIPCION: "descripción", CRITERIOS: "criterios" })[value]).join(", ")}.</p> : null}
    <label className="block text-sm">Nombre<input className={field} maxLength={120} value={values.nombre} onChange={e => setValues({ ...values, nombre: e.target.value })} required /></label>
    <label className="block text-sm">Descripción<textarea className={field} maxLength={1000} value={values.descripcion} onChange={e => setValues({ ...values, descripcion: e.target.value })} /></label>
    <label className="block text-sm">Criterios <span className="text-[var(--team-muted)]">(uno por línea)</span><textarea className={field} value={values.criterios.join("\n")} onChange={e => setValues({ ...values, criterios: e.target.value.split("\n") })} /></label>
    <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm">Tipo<select className={field} value={values.kind} onChange={e => setValues({ ...values, kind: e.target.value as AchievementFormValues["kind"] })}><option value="STANDARD">Estándar</option><option value="PROGRESSIVE">Progresivo</option><option value="LEVELLED">Por niveles</option></select></label><label className="text-sm">Alcance<select className={field} value={values.scope} onChange={e => { setValues({ ...values, scope: e.target.value as AchievementFormValues["scope"] }); setPreview(null) }}><option value="PERMANENT">Permanente</option><option value="SEASONAL">Por temporada</option></select></label></div>
    {values.kind === "LEVELLED" ? <LevelsEditor levels={values.levels!} onChange={levels => setValues({ ...values, levels })} /> : <label className="block text-sm">Puntos<input className={field} type="number" min="0" step="1" value={values.puntos} onChange={e => setValues({ ...values, puntos: e.target.value })} /></label>}
    {values.kind === "PROGRESSIVE" ? <label className="block text-sm">Objetivo<input className={field} type="number" min="1" step="1" value={values.targetValue} onChange={e => setValues({ ...values, targetValue: e.target.value })} /></label> : null}
    <label className="block text-sm">Categoría<input className={field} maxLength={80} value={values.categoria} onChange={e => setValues({ ...values, categoria: e.target.value })} /></label><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={values.isSecret} onChange={e => setValues({ ...values, isSecret: e.target.checked })} />Logro secreto</label>
    {changedScope ? <section className="border-t border-[var(--team-line)] pt-4"><h2 className="font-semibold">Cambio de alcance</h2>{original.scope === "SEASONAL" ? <label className="block text-sm">Temporada de origen<select className={field} value={source} onChange={e => { setSource(e.target.value); setPreview(null) }}><option value="">Selecciona una temporada</option>{seasons.map(season => <option key={season.id} value={season.id}>{season.name}</option>)}</select></label> : null}<label className="mt-3 block text-sm">Tratamiento del avance<select className={field} value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="NEW">Nuevo: empezar en cero</option><option value="TRANSFER">Trasladar avance</option></select></label><button type="button" className="mt-3 min-h-11 underline" onClick={runPreview} disabled={busy || sourceId === undefined}>Consultar efecto</button>{preview ? <p role="status" className="mt-2 text-sm">Destino: {preview.to.seasonName ?? "Permanente"}. Personas afectadas: {preview.affected}. Conflictos: {preview.conflicts}. No se trasladan puntos ni concesiones.</p> : null}</section> : null}
    {error ? <p role="alert" className="text-[var(--lb-color-danger)]">{error}{conflict ? <button type="button" className="ml-3 min-h-11 underline" onClick={() => { if (window.confirm("Se sustituirán tus cambios por la definición actual. ¿Recargar?")) { setOriginal(null); setValues(null); setError(""); setPreview(null); setRevision(n => n + 1) } }}>Recargar definición</button> : null}</p> : null}<div className="flex gap-3"><Link href={back} className="min-h-11 px-3 py-2 underline">Cancelar</Link><button className="min-h-11 rounded-md bg-[var(--team-primary)] px-4 text-white disabled:opacity-50" disabled={busy || conflict || (changedScope && (!preview || preview.conflicts > 0))}>Guardar cambios</button></div>
    </div><TeamSurface><h2 className="font-semibold">Vista previa</h2><AchievementMedia name={values.nombre} src={`${endpoint}/imagen?size=640`} variant="landscape" className="mt-3" /><h3 className="mt-3 text-xl font-bold">{values.nombre || "Nombre del logro"}</h3>{values.kind === "LEVELLED" ? <ul className="mt-3 space-y-2">{values.levels?.map(level => <li key={level.level}>{ { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }[level.level]} · Meta {level.targetValue || "—"} · {level.totalPoints || "—"} puntos</li>)}</ul> : null}</TeamSurface></form><section className="mt-6 space-y-5"><TeamSurface><ImageUploader resource={{ kind: "logros", id }} name={original.nombre} /></TeamSurface><AdminAchievementControls achievement={original} slug={slug} onUpdate={() => setRevision(value => value + 1)} /></section></>
}
