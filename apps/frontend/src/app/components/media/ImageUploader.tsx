"use client"

import { useEffect, useId, useState } from "react"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { TeamLogo } from "@/app/components/team/TeamLogo"
import { mediaEndpoint, mediaStatus, validateImage, type MediaResource } from "@/lib/media"
import { useResourceMedia } from "./MediaProvider"

export function ImageUploader({ resource, ensureResource, disabled = false, name = "", onReady }: {
  resource: MediaResource | null
  ensureResource?: () => Promise<MediaResource>
  disabled?: boolean
  name?: string
  onReady?: (jobId: string) => void
}) {
  const { entry, store } = useResourceMedia(resource)
  const isLogo = resource?.kind === "logo"
  const [error, setError] = useState("")
  const [preparing, setPreparing] = useState(false)
  const [candidate, setCandidate] = useState<File | null>(null)
  const [preview, setPreview] = useState<string>()
  const inputId = useId()
  const jobId = entry?.state?.job?.status === "SUCCEEDED" ? entry.state.job.id : undefined
  useEffect(() => { if (jobId) onReady?.(jobId) }, [jobId, onReady])
  useEffect(() => {
    if (!candidate) return
    const url = URL.createObjectURL(candidate)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [candidate])
  const busy = preparing || !!entry?.uploading || !!entry?.recoveringUntil || !!entry?.state?.busy
  const state = entry?.state
  const immutable = resource?.kind === "propuestas" && !!state?.imageReady
  const locked = disabled || immutable
  const image = resource && state?.imageReady ? `${mediaEndpoint(store.slug, resource)}?v=${encodeURIComponent(state.imageVersion ?? "ready")}` : undefined

  async function choose(file?: File) {
    if (!file || locked || busy) return
    const invalid = validateImage(file)
    if (invalid) { setError(invalid); return }
    setError("")
    setPreparing(true)
    try {
      const target = resource ?? await ensureResource?.()
      if (!target) throw new Error("Guarda el borrador antes de elegir una imagen.")
      setCandidate(file)
      await store.upload(target, file)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo subir la imagen.") }
    finally { setPreparing(false); setCandidate(null); setPreview(undefined) }
  }
  async function removeLogo() {
    if (!resource || busy || disabled || !window.confirm("¿Quitar el logo del equipo?")) return
    setPreparing(true); setError("")
    try { await store.removeLogo(resource) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo quitar el logo.") }
    finally { setPreparing(false) }
  }

  if (store.invalidated) return <p role="alert" className="text-sm">La sesión o el acceso han cambiado. <button type="button" className="min-h-11 underline" onClick={() => window.location.reload()}>Recargar</button></p>
  return <section aria-label={isLogo ? "Imagen del equipo" : "Imagen del logro"} className="min-w-0 space-y-3">
    <h2 className={isLogo ? "team-display text-xl font-bold uppercase" : "text-sm font-semibold"}>{isLogo ? "Imagen del equipo" : "Imagen del logro"}</h2>
    <div className={`min-w-0 items-center gap-4 rounded-[var(--lb-radius-control)] border border-[var(--team-line)] bg-[var(--team-surface-low)] p-3 ${preview ? "grid grid-cols-2 sm:flex sm:flex-wrap" : "flex flex-wrap"}`}>
      <div className={`min-w-0 shrink-0 sm:w-36 ${preview ? "w-full" : "w-28"}`}>
        {state?.imageReady && preview ? <p className="mb-1 text-xs text-[var(--team-muted)]">Actual</p> : null}
        {isLogo ? <TeamLogo src={image} className="aspect-square w-full text-[var(--team-primary)]" /> : <AchievementMedia name={name} src={image} variant="square" />}
      </div>
      {preview ? <div className="min-w-0 w-full shrink-0 sm:w-24"><p className="mb-1 text-xs text-[var(--team-muted)]">Vista previa local</p>{isLogo ? <TeamLogo src={preview} className="aspect-square w-full" /> : <AchievementMedia src={preview} name={name} variant="square" />}</div> : null}
      <div className={`min-w-[min(100%,10rem)] flex-1 space-y-3 ${preview ? "col-span-2 w-full sm:w-auto" : ""}`}>
        <p role="status" className="text-sm font-semibold">{entry?.recoveringUntil ? "Comprobando resultado de la recepción…" : resource ? mediaStatus(state, !!entry?.uploading) : preparing ? "Guardando borrador…" : "Sin imagen"}</p>
        <div className="flex flex-wrap gap-2">
          {!immutable ? <label className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--lb-radius-control)] border border-[var(--team-line)] px-3 py-2 text-sm font-semibold focus-within:outline-2 focus-within:outline-offset-2 ${disabled || busy ? "cursor-not-allowed opacity-50" : "hover:bg-[var(--team-surface-strong)]"}`}>
            <span aria-hidden="true">↑</span>{isLogo ? state?.imageReady ? "Cambiar logo" : "Elegir logo" : state?.imageReady ? "Cambiar imagen" : "Elegir imagen"}
            <input id={inputId} className="sr-only" aria-label={isLogo ? state?.imageReady ? "Cambiar logo" : "Elegir logo" : state?.imageReady ? "Cambiar imagen" : "Elegir imagen"} type="file" accept="image/jpeg,image/png" disabled={disabled || busy || (!!resource && !state)} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void choose(file) }} />
          </label> : null}
          {isLogo && state?.imageReady ? <button type="button" disabled={disabled || busy} className="min-h-11 rounded-[var(--lb-radius-control)] border border-[var(--team-line)] px-3 text-sm disabled:opacity-50" onClick={() => void removeLogo()}>Quitar logo</button> : null}
          {resource && (entry?.uploading || (state?.busy && state.job && ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"].includes(state.job.status))) ? <button type="button" disabled={state?.job?.cancelRequested} className="min-h-11 rounded-[var(--lb-radius-control)] border border-[var(--team-line)] px-3 text-sm disabled:opacity-50" onClick={() => void store.cancel(resource)}>Cancelar cambio</button> : null}
        </div>
        <p className="text-xs text-[var(--team-muted)]">JPEG o PNG · Máximo 10 MB</p>
      </div>
    </div>
    {error || entry?.error ? <div role="alert" className="text-sm text-[var(--lb-color-danger)]">{error || entry?.error}{resource ? <button type="button" className="ml-3 min-h-11 underline" onClick={() => { setError(""); void store.refresh(resource) }}>Comprobar estado</button> : null}</div> : null}
    {state?.job && ["FAILED", "INTERRUPTED"].includes(state.job.status) ? <p className="text-sm text-[var(--lb-color-danger)]">Elige el archivo de nuevo para reintentar.{state.imageReady ? " La imagen anterior se conserva." : ""}</p> : null}
  </section>
}
