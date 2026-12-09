"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"

type Version = { id: number; version: number; definition: { nombre: string; descripcion?: string | null; criterios: string[] } }
type Publication = { id: number; versions: Version[] }
type Report = { id: number; reason: string; comment: string | null; publication: Publication }
type Queue = { reports: Report[]; pending: Publication[] }
const field = "mt-2 min-h-11 w-full rounded-md border border-[var(--lb-color-border)] bg-[var(--lb-color-bg-deep)] p-3"
export default function CommunityModeration() {
  const [data, setData] = useState<Queue | null>(null)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => { const controller = new AbortController(); apiFetch<Queue>("/api/comunidad/moderacion", { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setData(value) }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo cargar la moderación.") }); return () => controller.abort() }, [revision])
  function reload() { setData(null); setError(""); setRevision(n => n + 1) }
  return <main className="teams-surface"><div className="teams-frame"><Link href="/admin" className="underline">← Administración</Link><h1 className="teams-title mt-5">Moderación de Comunidad</h1>{error ? <p role="alert" className="mt-4">{error} <button className="underline" onClick={reload}>Recargar</button></p> : !data ? <p role="status" className="mt-4">Cargando…</p> : <><h2 className="mt-8 text-2xl font-bold">Denuncias</h2>{!data.reports.length ? <p className="mt-3">No hay denuncias pendientes.</p> : data.reports.map(report => <Review key={report.id} report={report} reload={reload} />)}<h2 className="mt-8 text-2xl font-bold">Rehabilitaciones</h2>{!data.pending.length ? <p className="mt-3">No hay rehabilitaciones pendientes.</p> : data.pending.map(publication => <Review key={publication.id} publication={publication} reload={reload} />)}</>}</div></main>
}
function Review({ report, publication, reload }: { report?: Report; publication?: Publication; reload: () => void }) {
  const pub = report?.publication ?? publication!
  const version = pub.versions[0]
  const [reason, setReason] = useState("")
  const [fields, setFields] = useState<string[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function resolve(action: "dismiss" | "withdraw" | "approve" | "reject") {
    if (!version || !reason.trim() || busy || (action === "withdraw" && !fields.length)) return
    if (!window.confirm(action === "withdraw" ? "Se retirará la publicación y se bloquearán los campos seleccionados. ¿Continuar?" : "¿Confirmar esta decisión?")) return
    setBusy(true); setError("")
    try {
      if (report) await apiFetch(`/api/comunidad/moderacion/denuncias/${report.id}`, { method: "POST", body: JSON.stringify(action === "withdraw" ? { action, reason: reason.trim(), versionId: version.id, fields } : { action: "dismiss", reason: reason.trim() }) })
      else await apiFetch(`/api/comunidad/moderacion/publicaciones/${pub.id}/rehabilitacion`, { method: "POST", body: JSON.stringify({ versionId: version.id, approve: action === "approve", reason: reason.trim() }) })
      reload()
    } catch (cause) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) reload(); setError(cause instanceof Error ? cause.message : "No se pudo guardar la decisión.") }
    finally { setBusy(false) }
  }
  if (!version) return <p role="alert">Versión no disponible.</p>
  return <article className="mt-4 rounded-xl border border-[var(--lb-color-border)] p-5"><h3 className="text-xl font-bold">{version.definition.nombre}</h3>{report ? <p className="mt-2">Denuncia: {report.reason}{report.comment ? ` · ${report.comment}` : ""}</p> : null}<p className="mt-3 whitespace-pre-wrap">{version.definition.descripcion}</p><ul className="mt-3 list-disc pl-5">{version.definition.criterios.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>{/* eslint-disable-next-line @next/next/no-img-element */}<img className="mt-3 max-h-56 rounded-md object-contain" src={`/api/comunidad/admin/versiones/${version.id}/imagen`} alt="Imagen de la versión revisada" />
    {report ? <fieldset className="mt-4"><legend>Campos afectados si se retira</legend><div className="flex flex-wrap gap-4">{([ ["NOMBRE", "Nombre"], ["DESCRIPCION", "Descripción"], ["CRITERIOS", "Criterios"], ["IMAGEN", "Imagen"] ] as const).map(([value, label]) => <label className="flex min-h-11 items-center gap-2" key={value}><input type="checkbox" checked={fields.includes(value)} onChange={() => setFields(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value])} />{label}</label>)}</div></fieldset> : null}
    <label className="mt-4 block">Motivo de la decisión<textarea className={field} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>{error ? <p role="alert" className="mt-2">{error} <button className="underline" onClick={reload}>Recargar cola</button></p> : null}<div className="mt-3 flex flex-wrap gap-4">{report ? <><button disabled={busy || !reason.trim()} onClick={() => resolve("dismiss")} className="min-h-11 underline">Descartar denuncia</button><button disabled={busy || !reason.trim() || !fields.length} onClick={() => resolve("withdraw")} className="min-h-11 rounded-md bg-red-700 px-4 text-white disabled:opacity-50">Retirar publicación</button></> : <><button disabled={busy || !reason.trim()} onClick={() => resolve("approve")} className="min-h-11 underline">Aprobar rehabilitación</button><button disabled={busy || !reason.trim()} onClick={() => resolve("reject")} className="min-h-11 underline">Rechazar</button></>}</div></article>
}
