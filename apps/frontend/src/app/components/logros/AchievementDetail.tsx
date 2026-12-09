"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import { maximumAchievementPoints } from "@/lib/achievementPoints"
import type { CatalogAchievement } from "@/types/api"
import { useTeamContext } from "@/app/components/team/TeamShell"
import { useTeamSeason } from "@/app/components/team/TeamSeasonProvider"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { Button } from "@/app/components/ui/Button"
import { ErrorMessage } from "@/app/components/ui/Error"
import { AchievementProgressDisplay } from "./AchievementProgressDisplay"
import { LoadingState } from "./LoadingState"
import { PublicationDialog } from "./PublicationDialog"
import styles from "./detail.module.css"

const levelNames = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }

export function AchievementDetail({ slug, id }: { slug: string; id: string }) {
  const { me } = useTeamContext()
  const { readOnly, withSeason } = useTeamSeason()
  const dialog = useRef<HTMLDialogElement>(null)
  const [logro, setLogro] = useState<CatalogAchievement | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [revision, setRevision] = useState(0)
  const [requesting, setRequesting] = useState(false)
  const [requestSent, setRequestSent] = useState(false)
  const [notice, setNotice] = useState("")
  const [share, setShare] = useState(false)
  const requestPending = useRef(false)
  const mutation = useRef<AbortController | null>(null)
  const endpoint = `/api/equipos/${encodeURIComponent(slug)}/logros/${encodeURIComponent(id)}`

  useEffect(() => {
    const element = dialog.current
    const trigger = document.activeElement
    const previousOverflow = document.body.style.overflow
    element?.showModal()
    element?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true })
    document.body.style.overflow = "hidden"
    return () => { element?.close(); document.body.style.overflow = previousOverflow; if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }) }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<CatalogAchievement>(withSeason(endpoint), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setLogro(data) })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause : new Error("No se pudo cargar el logro.")) })
    return () => { controller.abort(); mutation.current?.abort() }
  }, [endpoint, revision, withSeason])

  useEffect(() => { if (new URLSearchParams(window.location.search).get("compartir") === "1") setShare(true) }, [])

  useEffect(() => {
    if (!logro || logro.isHidden) return
    let sent = false
    const controller = new AbortController()
    const confirm = () => {
      if (sent || document.visibilityState !== "visible" || !dialog.current?.open) return
      sent = true
      void apiFetch(`${endpoint}/consulta`, { method: "POST", signal: controller.signal }).catch(() => { sent = false })
    }
    confirm()
    document.addEventListener("visibilitychange", confirm)
    return () => { document.removeEventListener("visibilitychange", confirm); controller.abort() }
  }, [endpoint, logro])

  function close() {
    if (window.history.state?.achievementModal) window.history.back()
    else {
      const query = new URLSearchParams(window.location.search)
      query.delete("logro"); query.delete("compartir")
      window.history.replaceState(null, "", `${window.location.pathname}${query.size ? `?${query}` : ""}`)
    }
  }

  const requestDisabled = readOnly || !logro || logro.isHidden || !logro.progressAvailable || (logro.kind === "LEVELLED"
    ? !logro.progress || logro.progress.level === "PLATINUM" || logro.progress.targetValue === null || logro.progress.currentValue < logro.progress.targetValue
    : logro.earnedByMe)

  async function requestAchievement() {
    if (requestPending.current || requestSent || requestDisabled) return
    const controller = new AbortController()
    mutation.current = controller
    requestPending.current = true; setRequesting(true); setNotice("")
    try {
      await apiFetch(`${endpoint}/solicitudes`, { method: "POST", signal: controller.signal })
      if (!controller.signal.aborted) { setRequestSent(true); setNotice("Solicitud enviada. El administrador del equipo podrá revisarla.") }
    } catch (cause) {
      if (!controller.signal.aborted) setNotice(cause instanceof ApiError ? cause.message : "No se pudo enviar la solicitud.")
    } finally { requestPending.current = false; if (!controller.signal.aborted) setRequesting(false) }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="achievement-detail-title" aria-modal="true" onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); close() }} onClick={event => { if (event.target === event.currentTarget) { const box = event.currentTarget.getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close() } }}>
    <div className={styles.toolbar}>
      {me.role === "TEAM_ADMIN" && logro && !logro.isHidden ? <Link className={styles.edit} href={`/equipos/${encodeURIComponent(slug)}/admin/logros/${encodeURIComponent(id)}/editar`}>Editar logro</Link> : null}
      <button type="button" className={styles.close} aria-label="Cerrar detalle del logro" onClick={close}>×</button>
    </div>
    {error ? <div className={styles.content}><h2 id="achievement-detail-title" className={styles.title}>Detalle del logro</h2><ErrorMessage>{error instanceof ApiError && error.status === 404 ? "Este logro no existe en este equipo." : error instanceof ApiError && error.status === 401 ? "Necesitas iniciar sesión para continuar." : error instanceof ApiError && error.status === 403 ? "No perteneces a este equipo." : error.message}</ErrorMessage><Button variant="quiet" onClick={() => { setError(null); setLogro(null); setRevision(value => value + 1) }}>Reintentar</Button></div>
      : !logro ? <div className={styles.content}><h2 id="achievement-detail-title" className="sr-only">Detalle del logro</h2><LoadingState /></div>
      : logro.isHidden ? <div className={styles.content}><h2 id="achievement-detail-title" className={styles.title}>Logro secreto</h2><p>Sus detalles se revelarán cuando alguien del equipo lo consiga.</p></div>
      : <>
        <AchievementMedia name={logro.nombre} src={`${endpoint}/imagen?size=1280`} variant="landscape" className={styles.media} />
        <div className={styles.content}>
          <div className={styles.facts}><span className={styles.category}>{logro.categoria?.trim() || "Sin categoría"}</span><span>{logro.kind === "STANDARD" ? "Estándar" : logro.kind === "PROGRESSIVE" ? "Progresivo" : "Por niveles"}</span><span>{logro.scope === "PERMANENT" ? "Permanente" : "Por temporada"}</span>{logro.isSecret ? <span>Secreto{logro.isRevealed ? " · Revelado" : ""}</span> : null}</div>
          <h2 id="achievement-detail-title" className={styles.title}>{logro.nombre}</h2>
          {logro.descripcion ? <p className={styles.description}>{logro.descripcion}</p> : null}
          <div className={styles.points}><strong>{logro.kind === "LEVELLED" ? "Hasta " : ""}{maximumAchievementPoints(logro)} <small>pts</small></strong><span>{logro.holdersCount} {logro.holdersCount === 1 ? "jugador lo ha conseguido" : "jugadores lo han conseguido"}</span></div>
          {logro.criterios.length ? <section><h3>Criterios</h3><ul className={styles.criteria}>{logro.criterios.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></section> : null}
          {logro.kind !== "STANDARD" ? <section><h3>Tu progreso</h3><AchievementProgressDisplay progress={logro.progress} available={logro.progressAvailable} statisticLink={logro.statisticLink} awarded={logro.earnedByMe} />{logro.kind === "LEVELLED" ? <ol className={styles.levels}>{logro.levels.map(level => <li key={level.level}><strong>{levelNames[level.level]}</strong><span>Meta {level.targetValue}</span><span>{level.totalPoints} pts totales</span></li>)}</ol> : null}</section> : logro.statisticLink ? <section><h3>{logro.earnedByMe && logro.statisticLink.provisional ? "Líder provisional" : "Estadística vinculada"}</h3><p>Vinculado a {logro.statisticLink.name}: {logro.statisticLink.sourceValue ?? "—"}{logro.statisticLink.threshold !== null ? ` / ${logro.statisticLink.threshold}` : ""}</p></section> : null}
          <div className={styles.actions}><Button disabled={requesting || requestSent || requestDisabled} onClick={requestAchievement}>{logro.kind !== "LEVELLED" && logro.earnedByMe ? "Logro conseguido" : requestSent ? "Solicitud enviada" : requesting ? "Enviando…" : logro.kind === "LEVELLED" ? "Solicitar nivel alcanzado" : "Solicitar este logro"}</Button><button type="button" className={styles.share} onClick={() => setShare(true)}>Compartir en Comunidad</button></div>
          {notice ? <p role="status">{notice}</p> : null}
        </div>
        {share ? <PublicationDialog slug={slug} logroId={logro.id} role={me.role} secret={logro.isSecret} onClose={() => { setShare(false); const query = new URLSearchParams(window.location.search); query.delete("compartir"); window.history.replaceState(window.history.state, "", `${window.location.pathname}${query.size ? `?${query}` : ""}`) }} /> : null}
      </>}
  </dialog>
}
