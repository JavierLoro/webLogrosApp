"use client"

import { useEffect, useRef, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import type { TeamCatalogs, TeamRole } from "@/types/api"
import { publicationAllowed, type Classification } from "@/app/(workspace)/comunidad/model"

type Publication = { id: number; status: string; version: number; classification: Classification; signatureOptIn: boolean }
type Info = { publication: Publication | null; canSign: boolean; imageAvailable: boolean }
const button = "min-h-11 rounded-md bg-[var(--team-primary)] px-4 py-2 font-semibold text-white disabled:opacity-50"
export function PublicationDialog({ slug, logroId, role, secret, onClose }: { slug: string; logroId: number; role: TeamRole; secret: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const pending = useRef(false)
  const base = `/api/equipos/${encodeURIComponent(slug)}`
  const endpoint = `${base}/comunidad/logros/${logroId}`
  const [info, setInfo] = useState<Info | null>(null)
  const [catalogs, setCatalogs] = useState<TeamCatalogs | null>(null)
  const [classification, setClassification] = useState<Classification>({ isGeneral: false, sportIds: [], categoryIds: [] })
  const [confirmSecret, setConfirmSecret] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => { dialog.current?.showModal(); return () => { request.current?.abort() } }, [])
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([apiFetch<Info>(`${endpoint}/publicacion`, { signal: controller.signal }), apiFetch<TeamCatalogs>("/api/equipos/catalogos", { signal: controller.signal })]).then(([value, lists]) => { if (!controller.signal.aborted) { setInfo(value); setCatalogs(lists); setConflict(false); if (value.publication) setClassification(value.publication.classification) } }).catch(cause => { if (!controller.signal.aborted) { setInfo(null); setError(cause instanceof Error ? cause.message : "No se pudo consultar la publicación.") } })
    const invalidate = () => { controller.abort(); request.current?.abort(); setInfo(null); setCatalogs(null); setError("La sesión ha cambiado.") }
    window.addEventListener("auth-change", invalidate)
    return () => { controller.abort(); window.removeEventListener("auth-change", invalidate) }
  }, [endpoint, revision])
  function toggle(key: "sportIds" | "categoryIds", id: string) { setClassification(current => ({ ...current, [key]: current[key].includes(id) ? current[key].filter(value => value !== id) : [...current[key], id] })) }
  async function act(kind: "publish" | "withdraw" | "signature" | "rehabilitate") {
    if (!info || busy || conflict || pending.current) return
    if ((kind === "publish" || kind === "rehabilitate") && !publicationAllowed(classification, info.imageAvailable, secret, role, confirmSecret)) return
    if (kind === "withdraw" && !window.confirm("La publicación dejará de estar disponible; las copias se conservarán. ¿Continuar?")) return
    const controller = new AbortController(); request.current = controller; pending.current = true; setBusy(true); setError(""); setNotice("")
    try {
      if (kind === "signature") await apiFetch(`${endpoint}/firma`, { method: "PATCH", signal: controller.signal, body: JSON.stringify({ enabled: !info.publication?.signatureOptIn }) })
      if (kind === "withdraw") await apiFetch(`${endpoint}/retirar-publicacion`, { method: "POST", signal: controller.signal })
      if (kind === "rehabilitate") await apiFetch(`${base}/logros/${logroId}/rehabilitacion`, { method: "POST", signal: controller.signal, body: JSON.stringify({ expectedVersion: info.publication!.version, classification, confirmSecret }) })
      if (kind === "publish") {
        const expectedVersion = info.publication?.version ?? null
        if (role === "TEAM_ADMIN") await apiFetch(`${endpoint}/publicacion`, { method: "POST", signal: controller.signal, body: JSON.stringify({ expectedVersion, classification, confirmSecret }) })
        else await apiFetch(`${base}/comunidad/propuestas`, { method: "POST", signal: controller.signal, body: JSON.stringify({ kind: "PUBLISH", logroId, expectedVersion, classification }) })
      }
      if (!controller.signal.aborted) { setNotice(kind === "publish" ? role === "TEAM_ADMIN" ? "Publicación guardada." : "Propuesta enviada." : kind === "rehabilitate" ? "Rehabilitación enviada a revisión." : "Cambio guardado."); setRevision(n => n + 1) }
    } catch (cause) { if (!controller.signal.aborted) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setInfo(null); setCatalogs(null) } if (cause instanceof ApiError && cause.status === 409) setConflict(true); setError(cause instanceof Error ? cause.message : "No se pudo guardar.") } }
    finally { pending.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  return <dialog ref={dialog} onClose={onClose} className="m-auto max-h-[90dvh] w-[min(40rem,calc(100%-2rem))] overflow-y-auto rounded-lg border border-[var(--team-line)] bg-[var(--team-surface)] p-5 text-[var(--team-text)] backdrop:bg-black/70"><div className="flex items-start justify-between gap-4"><h2 className="team-display text-2xl font-bold">Compartir en Comunidad</h2><button type="button" className="min-h-11 px-3 underline" onClick={() => dialog.current?.close()}>Cerrar</button></div>
    {error ? <p role="alert" className="mt-3">{error} <button type="button" className="underline" onClick={() => { setError(""); setRevision(n => n + 1) }}>Recargar</button></p> : null}{notice ? <p role="status" className="mt-3">{notice}</p> : null}
    {!info || !catalogs ? !error ? <p role="status" className="mt-4">Cargando publicación…</p> : null : <fieldset disabled={busy || conflict} className="mt-4 space-y-4">
      <p className="text-sm">{info.publication ? `Estado: ${info.publication.status === "PUBLISHED" ? "publicada" : info.publication.status === "MODERATED" ? "retirada por moderación" : info.publication.status === "REHABILITATION_PENDING" ? "rehabilitación pendiente" : "retirada"}` : "Todavía no publicada"}</p>
      {!info.imageAvailable ? <p role="alert">La imagen debe estar lista para compartir.</p> : null}
      <fieldset><legend className="font-semibold">Deportes (hasta 4)</legend><label className="mt-2 flex min-h-11 items-center gap-2"><input type="checkbox" checked={classification.isGeneral} onChange={event => setClassification(current => ({ ...current, isGeneral: event.target.checked, sportIds: event.target.checked ? [] : current.sportIds }))} />General</label><div className="grid gap-1 sm:grid-cols-2">{catalogs.deportes.map(item => <label className="flex min-h-11 items-center gap-2" key={item.id}><input type="checkbox" checked={classification.sportIds.includes(item.id)} disabled={classification.isGeneral || (!classification.sportIds.includes(item.id) && classification.sportIds.length >= 4)} onChange={() => toggle("sportIds", item.id)} />{item.nombre}</label>)}</div></fieldset>
      <fieldset><legend className="font-semibold">Categorías (hasta 5)</legend><div className="mt-2 grid gap-1 sm:grid-cols-2">{catalogs.categorias.map(item => <label className="flex min-h-11 items-center gap-2" key={item.id}><input type="checkbox" checked={classification.categoryIds.includes(item.id)} disabled={!classification.categoryIds.includes(item.id) && classification.categoryIds.length >= 5} onChange={() => toggle("categoryIds", item.id)} />{item.nombre}</label>)}</div></fieldset>
      {secret && role === "TEAM_ADMIN" ? <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={confirmSecret} onChange={event => setConfirmSecret(event.target.checked)} />Confirmo compartir la definición de este logro secreto.</label> : null}
      {info.canSign && info.publication ? <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={info.publication.signatureOptIn} disabled={busy} onChange={() => act("signature")} />Mostrar mi firma</label> : null}
      <div className="flex flex-wrap gap-3">{info.publication?.status === "MODERATED" && role === "TEAM_ADMIN" ? <button type="button" className={button} disabled={busy || !publicationAllowed(classification, info.imageAvailable, secret, role, confirmSecret)} onClick={() => act("rehabilitate")}>Solicitar rehabilitación</button> : info.publication?.status !== "REHABILITATION_PENDING" ? <button type="button" className={button} disabled={busy || !publicationAllowed(classification, info.imageAvailable, secret, role, confirmSecret)} onClick={() => act("publish")}>{role === "PLAYER" ? "Proponer publicación" : info.publication ? "Actualizar publicación" : "Publicar"}</button> : null}{role === "TEAM_ADMIN" && info.publication?.status === "PUBLISHED" ? <button type="button" className="min-h-11 underline" disabled={busy} onClick={() => act("withdraw")}>Retirar publicación</button> : null}</div>
    </fieldset>}
  </dialog>
}
