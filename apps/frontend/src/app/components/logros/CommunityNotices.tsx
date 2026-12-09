"use client"
import Link from "next/link"
import { useEffect, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"

type Notice = { id: number; affectedFields: string[]; copy: { logroId: number } }
const labels: Record<string, string> = { NOMBRE: "nombre", DESCRIPCION: "descripción", CRITERIOS: "criterios", IMAGEN: "imagen" }
export function CommunityNotices({ slug }: { slug: string }) {
  const base = `/api/equipos/${encodeURIComponent(slug)}/avisos-comunidad`
  const [rows, setRows] = useState<Notice[] | null>(null)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => { const controller = new AbortController(); const invalidate = () => { controller.abort(); setRows(null); setError("La sesión ha cambiado.") }; window.addEventListener("auth-change", invalidate); apiFetch<Notice[]>(base, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setRows(value) }).catch(cause => { if (!controller.signal.aborted) { setRows(null); setError(cause instanceof Error ? cause.message : "No se pudieron cargar los avisos.") } }); return () => { controller.abort(); window.removeEventListener("auth-change", invalidate) } }, [base, revision])
  async function acknowledge(id: number) { try { await apiFetch(`${base}/${id}/reconocer`, { method: "POST" }); setRows(current => current?.filter(item => item.id !== id) ?? null) } catch (cause) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setRows(null); setError(cause instanceof Error ? cause.message : "No se pudo reconocer el aviso.") } }
  if (!error && rows?.length === 0) return null
  return <TeamSurface className="mt-4"><h2 id="avisos-comunidad" className="scroll-mt-72 text-xl font-bold">Avisos de Comunidad</h2>{error ? <p role="alert">{error} <button className="underline" onClick={() => { setError(""); setRevision(n => n + 1) }}>Reintentar</button></p> : !rows ? <p role="status">Cargando avisos…</p> : rows.map(item => <div key={item.id} className="mt-3 border-t border-[var(--team-line)] pt-3"><p>Contenido heredado retirado: {item.affectedFields.map(field => labels[field] ?? "contenido").join(", ")}.</p><Link className="mr-4 inline-flex min-h-11 items-center underline" href={`/equipos/${encodeURIComponent(slug)}/admin/logros/${item.copy.logroId}/editar`}>Revisar logro</Link><button className="min-h-11 underline" onClick={() => acknowledge(item.id)}>Reconocer aviso</button></div>)}</TeamSurface>
}
