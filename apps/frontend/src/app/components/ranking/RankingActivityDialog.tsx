"use client"

import { useEffect, useRef, useState } from "react"
import { apiFetch } from "@/lib/api"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import type { RankingActivityPage } from "@/types/api"
import { RankingActivityItems } from "./TeamRankingView"
import styles from "./ranking.module.css"

export function RankingActivityDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { withSeason, readKey } = useTeamSeason()
  const [offset, setOffset] = useState(0), [retry, setRetry] = useState(0)
  const [state, setState] = useState<{ key: string; data?: RankingActivityPage; error?: string } | null>(null)
  const key = `${slug}:${readKey}:${offset}:${retry}`
  const current = state?.key === key ? state : null
  useEffect(() => {
    const element = dialog.current, previous = document.activeElement, overflow = document.body.style.overflow
    element?.showModal(); document.body.style.overflow = "hidden"
    return () => { element?.close(); document.body.style.overflow = overflow; if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    apiFetch<RankingActivityPage>(withSeason(`/api/equipos/${encodeURIComponent(slug)}/ranking/actividad?offset=${offset}&limit=20`), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ key, data }) })
      .catch(cause => { if (!controller.signal.aborted) setState({ key, error: cause instanceof Error ? cause.message : "No se pudo cargar la actividad" }) })
    return () => controller.abort()
  }, [slug, offset, withSeason, key])
  return <dialog ref={dialog} className={`${styles.panel} ${styles.latest} ${styles.activityDialog}`} aria-labelledby="team-activity-title" onCancel={event => { event.preventDefault(); onClose() }}>
    <div className={styles.sectionTop}><h2 id="team-activity-title" className={styles.heading}>Actividad del equipo</h2><button type="button" onClick={onClose} aria-label="Cerrar actividad">×</button></div>
    {current?.error ? <div role="alert"><p>{current.error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>Reintentar</button></div> : current?.data ? <><RankingActivityItems items={current.data.items} slug={slug} /><div className={styles.pagination}><button disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - 20))}>Anterior</button><span>{current.data.total ? offset + 1 : 0}–{Math.min(offset + 20, current.data.total)} de {current.data.total}</span><button disabled={offset + 20 >= current.data.total} onClick={() => setOffset(value => value + 20)}>Siguiente</button></div></> : <p role="status">Cargando actividad…</p>}
  </dialog>
}
