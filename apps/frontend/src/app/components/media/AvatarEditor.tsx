"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { PlayerAvatar } from "@/app/components/team/PlayerAvatar"
import { mediaStatus, teamAvatarStatus, type MediaResource } from "@/lib/media"
import type { ImageHeader } from "@/lib/avatarCrop"
import { useAccountMediaRecovery, useAccountMediaStore, useResourceMedia } from "./MediaProvider"
import { AvatarCrop, prepareAvatar } from "./AvatarCrop"
import styles from "./avatar.module.css"

type Props = { userId: number; name: string; team?: { slug: string; nombre: string } }
export function AvatarEditor(props: Props) {
  const store = useAccountMediaStore()
  const recovery = useAccountMediaRecovery()
  if (!store && recovery.error) return <div className={styles.error} role="alert">{recovery.error} <button type="button" onClick={recovery.retry}>Reintentar foto</button></div>
  if (!store || store.userId !== props.userId) return <p role="status">Comprobando foto…</p>
  return <Editor {...props} />
}
function Editor({ userId, name, team }: Props) {
  const resource: MediaResource = team ? { kind: "teamAvatar", id: String(userId), slug: team.slug } : { kind: "avatar", id: String(userId) }
  const { store, entry } = useResourceMedia(resource)
  const general = useSyncExternalStore(store.subscribe, () => store.entries[`avatar/${userId}`]?.state, () => undefined)
  const [candidate, setCandidate] = useState<{ file: File; header: ImageHeader } | null>(null)
  const [error, setError] = useState("")
  const [preparing, setPreparing] = useState(false)
  const mounted = useRef(true)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const title = team ? `Tu foto en ${team.nombre}` : "Tu foto general"
  const state = entry?.state
  const busy = preparing || !!entry?.uploading || !!entry?.recoveringUntil || !!state?.busy
  const chooseLabel = `${state?.imageReady ? "Cambiar" : "Elegir"} foto: ${title}`
  async function choose(file?: File) {
    if (!file || busy) return
    setPreparing(true); setError("")
    try { const header = await prepareAvatar(file); if (mounted.current) setCandidate({ file, header }) }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "No se pudo abrir la foto.") }
    finally { if (mounted.current) setPreparing(false) }
  }
  async function save(file: File) {
    setCandidate(null); setPreparing(true); setError("")
    try { await store.upload(resource, file) }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "No se pudo guardar la foto.") }
    finally { if (mounted.current) setPreparing(false) }
  }
  async function remove() {
    if (busy || !window.confirm(`¿Quitar ${title.toLocaleLowerCase("es")}?`)) return
    setPreparing(true); setError("")
    try { await store.removeImage(resource) }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "No se pudo quitar la foto.") }
    finally { if (mounted.current) setPreparing(false) }
  }
  return <section id={`foto-${team?.slug ?? "general"}`} className={styles.editor} aria-label={title}>
    <h3>{title}</h3>
    <div className={styles.row}><PlayerAvatar userId={userId} slug={team?.slug ?? null} name={name} size="identity" imageSize={256} /><div className={styles.controls}>
      <p role="status">{entry?.recoveringUntil ? "Comprobando resultado de la recepción…" : team ? teamAvatarStatus(state, !!entry?.uploading, general) : mediaStatus(state, !!entry?.uploading)}</p>
      <div className={styles.actions}><label className={`${styles.file} ${busy || !state ? styles.disabled : ""}`}><span>{state?.imageReady ? "Cambiar foto" : "Elegir foto"}</span><input ref={input} aria-label={chooseLabel} type="file" accept="image/jpeg,image/png" disabled={busy || !state || store.invalidated} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void choose(file) }} /></label>
        {state?.imageReady ? <button type="button" disabled={busy} onClick={() => void remove()}>Quitar foto</button> : null}
        {entry?.uploading || state?.busy && state.job && ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"].includes(state.job.status) ? <button type="button" disabled={state?.job?.cancelRequested} onClick={() => void store.cancel(resource)}>Cancelar cambio</button> : null}
      </div>
    </div></div>
    {error || entry?.error ? <p role="alert" className={styles.error}>{error || entry?.error} <button type="button" onClick={() => { setError(""); void store.refresh(resource) }}>Comprobar estado</button></p> : null}
    {candidate ? <AvatarCrop {...candidate} opener={input} title={title} onCancel={() => setCandidate(null)} onSave={file => void save(file)} /> : null}
  </section>
}
