"use client"
import { useEffect, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import type { TeamCatalogs, TeamRole } from "@/types/api"
import type { Classification } from "@/app/(workspace)/comunidad/model"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"

type Proposal = { id: number; kind: "PUBLISH" | "ADOPT"; status: string; available: boolean; imageUrl?: string | null; classification: Classification | null; definition: { nombre?: string; descripcion?: string; criterios?: string[]; isSecret?: boolean; puntos?: number; kind?: string; targetValue?: number | null; scope?: string; levels?: { level: string; targetValue: number; totalPoints: number }[] | null } | null; source: { imageUrl: string; team: { nombre: string }; signature: string | null } | null }
const names: Record<string, string> = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }
export function CommunityProposals({ slug, role }: { slug: string; role: TeamRole }) {
  const base = `/api/equipos/${encodeURIComponent(slug)}/comunidad/propuestas`
  const [rows, setRows] = useState<Proposal[] | null>(null)
  const [catalogs, setCatalogs] = useState<TeamCatalogs | null>(null)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState<number | null>(null)
  useEffect(() => {
    const controller = new AbortController(); setRows(null); setCatalogs(null)
    const invalidate = () => { controller.abort(); setRows(null); setCatalogs(null); setError("La sesión ha cambiado.") }
    window.addEventListener("auth-change", invalidate)
    Promise.all([apiFetch<Proposal[]>(base, { signal: controller.signal }), apiFetch<TeamCatalogs>("/api/equipos/catalogos", { signal: controller.signal })]).then(([value, lists]) => { if (!controller.signal.aborted) { setRows(value); setCatalogs(lists) } }).catch(cause => { if (!controller.signal.aborted) { setRows(null); setError(cause instanceof Error ? cause.message : "No se pudieron cargar las propuestas.") } })
    return () => { controller.abort(); window.removeEventListener("auth-change", invalidate) }
  }, [base, revision])
  async function review(item: Proposal, approve: boolean) {
    if (busy !== null) return
    const confirmSecret = approve && !!item.definition?.isSecret && window.confirm("Esta definición es secreta. ¿Confirmas compartirla en Comunidad?")
    if (approve && item.definition?.isSecret && !confirmSecret) return
    if (!approve && !window.confirm("¿Rechazar esta propuesta?")) return
    setBusy(item.id); setError("")
    try { await apiFetch(`${base}/${item.id}/${approve ? "aprobar" : "rechazar"}`, { method: "POST", ...(approve ? { body: JSON.stringify({ confirmSecret }) } : {}) }); setRevision(value => value + 1) }
    catch (cause) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setRows(null); setCatalogs(null) } setError(cause instanceof Error ? cause.message : "No se pudo resolver la propuesta.") }
    finally { setBusy(null) }
  }
  return <TeamSurface className="mt-5"><h2 id="propuestas-comunidad" className="team-display scroll-mt-72 text-xl font-bold">Propuestas de Comunidad</h2>
    {error ? <p role="alert" className="mt-3">{error} <button className="underline" onClick={() => { setError(""); setRevision(n => n + 1) }}>Recargar</button></p> : !rows || !catalogs ? <p role="status" className="mt-3">Cargando propuestas…</p> : rows.length === 0 ? <p className="mt-3 text-sm">No hay propuestas.</p> : <div className="mt-3 divide-y divide-[var(--team-line)]">{rows.map(item => {
      const image = item.imageUrl ?? item.source?.imageUrl
      const sports = item.classification?.isGeneral ? ["General"] : catalogs.deportes.filter(sport => item.classification?.sportIds.includes(sport.id)).map(sport => sport.nombre)
      const categories = catalogs.categorias.filter(category => item.classification?.categoryIds.includes(category.id)).map(category => category.nombre)
      return <article key={item.id} className="space-y-2 py-4"><h3 className="font-semibold">{item.kind === "PUBLISH" ? "Publicación" : "Incorporación"} · {item.definition?.nombre ?? "Contenido no disponible"}</h3><p className="text-sm">{item.status === "PENDING" ? "Pendiente" : item.status === "APPROVED" ? "Aprobada" : "Rechazada"}</p>
        {item.source ? <p className="text-sm">{item.source.team.nombre} · {item.source.signature ?? "Anónimo"}</p> : null}
        {item.available && item.classification ? <p className="text-sm">{sports.join(", ")} · {categories.join(", ")}</p> : null}
        <p className="whitespace-pre-wrap text-sm text-[var(--team-muted)]">{item.definition?.descripcion}</p><ul className="list-disc pl-5 text-sm">{(item.definition?.criterios ?? []).map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
        {item.definition ? <p className="text-sm">{item.definition.scope === "SEASONAL" ? "Por temporada" : "Permanente"} · {item.definition.kind === "LEVELLED" ? "Por niveles" : `${item.definition.puntos} puntos`}</p> : null}
        {item.definition?.kind === "PROGRESSIVE" ? <p className="text-sm">Objetivo: {item.definition.targetValue}</p> : null}
        {item.definition?.levels?.map(level => <p className="text-sm" key={level.level}>{names[level.level]} · Meta {level.targetValue} · {level.totalPoints} puntos</p>)}
        {item.available && image ? <div className="max-w-48"><AchievementMedia name={item.definition?.nombre ?? "Logro"} src={`/api${image}`} variant="landscape" /></div> : null}
        {role === "TEAM_ADMIN" && item.status === "PENDING" ? <div className="flex gap-3"><button className="min-h-11 rounded-md bg-[var(--team-primary)] px-3 text-white disabled:opacity-50" disabled={busy !== null || !item.available} onClick={() => review(item, true)}>Aprobar</button><button className="min-h-11 underline" disabled={busy !== null} onClick={() => review(item, false)}>Rechazar</button></div> : null}
      </article>
    })}</div>}
  </TeamSurface>
}
