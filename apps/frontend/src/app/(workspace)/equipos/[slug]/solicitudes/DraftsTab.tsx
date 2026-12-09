"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { apiFetch } from "@/lib/api"
import type { AchievementDraft, GlobalDrafts } from "@/types/api"
import { useTeamContext } from "@/app/components/team/TeamShell"
import { useResourceMedia } from "@/app/components/media/MediaProvider"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { mediaEndpoint, mediaStatus } from "@/lib/media"
import styles from "./requests.module.css"

export function DraftsTab() {
  const { team } = useTeamContext()
  const [data, setData] = useState<{ global: GlobalDrafts; drafts: AchievementDraft[] }>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const base = `/equipos/${encodeURIComponent(team.slug)}`
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      apiFetch<GlobalDrafts>("/api/borradores", { signal: controller.signal }),
      apiFetch<AchievementDraft[]>(`/api${base}/borradores`, { signal: controller.signal }),
    ]).then(([global, drafts]) => { if (!controller.signal.aborted) { setData({ global, drafts }); setError("") } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudieron cargar los borradores.") })
    return () => controller.abort()
  }, [base, revision])
  return <section aria-labelledby="drafts-title" className="mt-4 min-w-0">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 id="drafts-title" className="team-display text-xl font-bold uppercase">Mis borradores</h2>
      {data ? <p className="text-sm">Borradores ocupados (global): <strong>{data.global.totalOcupado} / {data.global.limite}</strong></p> : null}
      {data && data.global.totalOcupado < data.global.limite ? <Link className={styles.primary} href={`${base}/logros/nuevo`}>+ Nuevo borrador</Link> : <button className={styles.primary} disabled>+ Nuevo borrador</button>}
    </div>
    {error ? <div role="alert" className="mb-4 text-sm text-[var(--lb-color-danger)]">{error}<button type="button" className="ml-3 min-h-11 underline" onClick={() => setRevision(value => value + 1)}>Reintentar</button></div> : null}
    {!data && !error ? <p role="status">Cargando borradores…</p> : null}
    {data ? <>
      <div className="overflow-hidden rounded-[var(--lb-radius-panel)] border border-[var(--team-line)] bg-[var(--team-surface)]">
        <div className="hidden grid-cols-[minmax(0,1fr)_11rem_10rem_15rem] gap-4 border-b border-[var(--team-line)] px-4 py-3 text-xs text-[var(--team-muted)] lg:grid"><span>Título y finalidad</span><span>Imagen</span><span>Última edición</span><span>Acciones</span></div>
        {data.drafts.map(draft => <DraftRow key={draft.id} draft={draft} onDiscard={() => setRevision(value => value + 1)} />)}
        {!data.drafts.length ? <p className="p-6 text-sm text-[var(--team-muted)]">No tienes borradores en este equipo.</p> : null}
      </div>
      {data.global.borradores.some(row => row.team.slug !== team.slug) ? <div className="mt-4 text-sm"><h3 className="mb-2 font-semibold">Borradores en otros equipos</h3><ul className="space-y-2">{data.global.borradores.filter(row => row.team.slug !== team.slug).map(row => <li key={row.id}><Link className="inline-flex min-h-11 items-center underline" href={`/equipos/${encodeURIComponent(row.team.slug)}/logros/nuevo?borrador=${row.id}`}>{row.fields.nombre || "Sin título"} · {row.team.nombre}</Link></li>)}</ul></div> : null}
      {data.global.inaccesibles > 0 ? <p className="mt-4 text-sm text-[var(--team-muted)]">{data.global.inaccesibles} {data.global.inaccesibles === 1 ? "plaza ocupada en un equipo al que ya no tienes acceso" : "plazas ocupadas en equipos a los que ya no tienes acceso"}.</p> : null}
    </> : null}
  </section>
}

function DraftRow({ draft, onDiscard }: { draft: AchievementDraft; onDiscard: () => void }) {
  const { team } = useTeamContext()
  const resource = { kind: "borradores" as const, id: draft.id }
  const { entry, store } = useResourceMedia(resource)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function discard() {
    if (busy || !window.confirm(`¿Descartar «${draft.fields.nombre || "Sin título"}»? Se cancelará su cambio de imagen.`)) return
    setBusy(true); setError("")
    try {
      const current = await apiFetch<AchievementDraft>(`/api/equipos/${encodeURIComponent(team.slug)}/borradores/${draft.id}`)
      if (current.version !== draft.version && JSON.stringify(current.fields) !== JSON.stringify(draft.fields)) throw new Error("El borrador cambió. Actualiza la lista antes de descartarlo.")
      await apiFetch(`/api/equipos/${encodeURIComponent(team.slug)}/borradores/${draft.id}/descartar`, { method: "POST", body: JSON.stringify({ version: current.version }) })
      store.dismiss(resource); onDiscard()
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo descartar."); onDiscard() }
    finally { setBusy(false) }
  }
  return <article className="grid min-w-0 gap-3 border-b border-[var(--team-line)] p-4 last:border-b-0 lg:grid-cols-[minmax(0,1fr)_11rem_10rem_15rem] lg:items-center lg:gap-4">
    <div className="flex min-w-0 items-center gap-3"><div className="w-16 shrink-0"><AchievementMedia name={draft.fields.nombre} src={entry?.state?.imageReady ? `${mediaEndpoint(team.slug, resource)}?v=${encodeURIComponent(entry.state.imageVersion ?? "ready")}` : undefined} variant="square" /></div><div className="min-w-0"><h3 className="break-words font-semibold">{draft.fields.nombre || "Sin título"}</h3><p className="mt-1 text-sm text-[var(--team-muted)]">{draft.purpose === "DIRECT" ? "Crear logro" : "Proponer logro"}</p></div></div>
    <p className="text-sm">{entry?.error ?? mediaStatus(entry?.state)}</p>
    <time className="text-sm text-[var(--team-muted)]" dateTime={draft.updatedAt}>{new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeStyle: "short" }).format(new Date(draft.updatedAt))}</time>
    <div className="flex flex-wrap gap-2"><Link className={`${styles.primary} flex-1`} href={`/equipos/${encodeURIComponent(team.slug)}/logros/nuevo?borrador=${draft.id}`}>Retomar</Link><button type="button" disabled={busy} className={`${styles.button} flex-1`} onClick={() => void discard()}>{busy ? "Descartando…" : "Descartar"}</button></div>
    {error ? <p role="alert" className="text-sm text-[var(--lb-color-danger)] lg:col-span-4">{error}</p> : null}
  </article>
}
