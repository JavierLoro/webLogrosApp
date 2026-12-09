import { ApiError, apiFetch } from "./api"
import { isAvatar, mediaEndpoint, mediaJobEndpoint, mediaKey, readStoredMedia, validateImage, type MediaResource, type StoredMedia } from "./media"
import type { MediaJobView, MediaResourceState } from "@/types/api"
import { pruneStoredMedia } from "./browserStorage"

export type MediaEntry = { resource: MediaResource; state?: MediaResourceState; error?: string; uploading?: boolean; tracked?: boolean; checkedAt?: number; recoveringUntil?: number; priorJobId?: string }
const prefix = "lockerboard-media:"

export class MediaStore {
  invalidated = false
  entries: Record<string, MediaEntry> = {}
  listeners = new Set<() => void>()
  inline = new Map<string, number>()
  requests = new Map<string, AbortController>()
  private reads = new Map<string, Promise<MediaResourceState | undefined>>()
  uploads = new Map<string, AbortController>()
  private active = false
  private timer?: ReturnType<typeof setInterval>
  private stored: StoredMedia[] = []
  constructor(readonly slug: string, readonly userId: number, readonly manageLogos = false) {}
  get storageKey() { return `${prefix}${this.userId}:${this.slug}` }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  snapshot = () => this.entries
  emit() { this.listeners.forEach(listener => listener()) }
  patch(resource: MediaResource, value: Partial<MediaEntry>) {
    if (!this.active) return
    const key = mediaKey(resource)
    const previous = this.entries[key]?.state
    this.entries = { ...this.entries, [key]: { ...this.entries[key], resource, ...value } }
    if (resource.kind === "logo" && value.state && (previous?.imageVersion !== value.state.imageVersion || previous?.imageReady !== value.state.imageReady) && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("team-logo-change", { detail: { slug: this.slug, ready: value.state.imageReady, version: value.state.imageVersion } }))
    }
    if (isAvatar(resource) && value.state && (previous?.imageVersion !== value.state.imageVersion || previous?.imageReady !== value.state.imageReady) && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("avatar-change", { detail: { userId: Number(resource.id), slug: resource.kind === "teamAvatar" ? resource.slug : null, ready: value.state.imageReady, version: value.state.imageVersion } }))
    }
    this.emit()
  }
  persist() {
    this.stored = readStoredMedia(JSON.stringify(this.stored.slice(-10)))
    try {
      if (this.stored.length) localStorage.setItem(this.storageKey, JSON.stringify(this.stored))
      else localStorage.removeItem(this.storageKey)
    } catch { /* La recuperación por recurso sigue disponible sin storage. */ }
  }
  track(resource: MediaResource, priorJobId?: string) {
    this.stored = [...this.stored.filter(row => mediaKey(row) !== mediaKey(resource)), { ...resource, savedAt: Date.now(), ...(priorJobId ? { priorJobId } : {}) }]
    this.persist()
    this.patch(resource, { tracked: true })
  }
  dismiss = (resource: MediaResource) => {
    this.stored = this.stored.filter(row => mediaKey(row) !== mediaKey(resource))
    this.persist()
    this.patch(resource, { tracked: false })
  }
  start() {
    this.active = true
    this.invalidated = false
    try {
      // Los localizadores de otra identidad nunca sobreviven al cambio de sesión.
      pruneStoredMedia(this.userId)
      this.stored = readStoredMedia(localStorage.getItem(this.storageKey)).filter(resource => (!isAvatar(resource) || resource.id === String(this.userId)) && (this.slug !== "" || isAvatar(resource)) && (resource.kind !== "logo" || this.manageLogos))
      this.persist()
    } catch { this.stored = [] }
    for (const resource of this.stored) { this.patch(resource, { tracked: true, priorJobId: resource.priorJobId, recoveringUntil: resource.savedAt + 30_000 > Date.now() ? resource.savedAt + 30_000 : undefined }); void this.refresh(resource) }
    this.timer = setInterval(() => {
      pruneStoredMedia(this.userId)
      if (this.stored.some(row => Date.now() - row.savedAt >= 86_400_000)) this.persist()
      for (const entry of Object.values(this.entries)) {
        if (entry.error) continue
        if (entry.uploading || entry.recoveringUntil || entry.state?.busy || (this.inline.has(mediaKey(entry.resource)) && Date.now() - (entry.checkedAt ?? 0) >= 10_000)) void this.refresh(entry.resource)
      }
    }, 1500)
  }
  stop = () => {
    this.active = false
    clearInterval(this.timer)
    this.requests.forEach(controller => controller.abort())
    this.uploads.forEach(controller => controller.abort())
    this.requests.clear(); this.uploads.clear()
    this.reads.clear()
  }
  clear = (identity = true) => {
    this.stop()
    this.invalidated = true
    this.entries = {}
    this.stored = []
    try { for (const key of Object.keys(localStorage)) if (identity ? key.startsWith(prefix) : key === this.storageKey) localStorage.removeItem(key) } catch { /* Storage puede estar deshabilitado. */ }
    this.emit()
  }
  private denied(resource: MediaResource, status: number) {
    if (status === 401) { this.clear(); if (typeof window !== "undefined") window.dispatchEvent(new Event("auth-change")); return }
    if (this.slug) { this.clear(false); return }
    const key = mediaKey(resource)
    this.requests.get(key)?.abort(); this.uploads.get(key)?.abort()
    this.dismiss(resource)
    this.patch(resource, { state: undefined, uploading: false, recoveringUntil: undefined, error: "Ya no puedes editar esta foto. Comprueba tu acceso." })
  }
  register = (resource: MediaResource, inline: boolean) => {
    const key = mediaKey(resource)
    if (inline) this.inline.set(key, (this.inline.get(key) ?? 0) + 1)
    // Los effects hijos pueden montarse antes de que arranque el provider.
    queueMicrotask(() => { if (this.active) { this.patch(resource, {}); void this.refresh(resource) } })
    this.emit()
    return () => {
      if (inline) { const count = (this.inline.get(key) ?? 1) - 1; if (count) this.inline.set(key, count); else this.inline.delete(key) }
      this.entries = { ...this.entries }; this.emit()
    }
  }
  refresh = (resource: MediaResource): Promise<MediaResourceState | undefined> => {
    const key = mediaKey(resource)
    const pending = this.reads.get(key)
    if (pending) return pending
    const result = this.read(resource).finally(() => { if (this.reads.get(key) === result) this.reads.delete(key) })
    this.reads.set(key, result)
    return result
  }
  private read = async (resource: MediaResource): Promise<MediaResourceState | undefined> => {
    const key = mediaKey(resource)
    if (resource.kind === "logo" && !this.manageLogos) return
    if (isAvatar(resource) && resource.id !== String(this.userId)) return
    if (!this.active || this.requests.has(key)) return this.entries[key]?.state
    const controller = new AbortController()
    this.requests.set(key, controller)
    try {
      const state = await apiFetch<MediaResourceState>(`${mediaEndpoint(this.slug, resource)}/estado`, { signal: controller.signal })
      const previous = this.entries[key]
      const awaiting = previous?.recoveringUntil && !state.busy && (!state.job || state.job.id === previous.priorJobId)
      const expired = awaiting && previous.recoveringUntil! <= Date.now()
      if (!controller.signal.aborted) this.patch(resource, { state, error: expired ? "No se pudo confirmar el resultado de la recepción. Comprueba su estado antes de reintentar." : undefined, recoveringUntil: awaiting && !expired ? previous.recoveringUntil : undefined, checkedAt: Date.now() })
      return controller.signal.aborted ? undefined : state
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) { this.denied(resource, cause.status); return }
      if (cause instanceof ApiError && cause.status === 404) this.dismiss(resource)
      this.patch(resource, { error: cause instanceof ApiError ? cause.message : "No se pudo comprobar la imagen. Reintenta la consulta." })
    } finally { if (this.requests.get(key) === controller) this.requests.delete(key) }
  }
  upload = async (resource: MediaResource, file: File) => {
    const validation = validateImage(file)
    if (validation) throw new Error(validation)
    const key = mediaKey(resource)
    if (this.uploads.has(key)) throw new Error("Ya hay un cambio de imagen en curso.")
    const state = await this.refresh(resource)
    if (!this.active || !state) throw new Error("No se pudo comprobar el estado. Reintenta antes de subir.")
    if (state.busy || this.uploads.has(key) || this.entries[key]?.recoveringUntil) throw new Error("Ya hay un cambio de imagen en curso.")
    const controller = new AbortController()
    this.uploads.set(key, controller)
    this.track(resource, state.job?.id)
    this.patch(resource, { uploading: true, error: undefined })
    const body = new FormData()
    body.append("image", file)
    let uploadError: string | undefined
    try {
      await apiFetch<{ job: MediaJobView; cancellation: string }>(mediaEndpoint(this.slug, resource), { method: "POST", body, signal: controller.signal })
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) { this.denied(resource, cause.status); return }
      // Una respuesta perdida no demuestra que el servidor haya rechazado el archivo.
      if (!controller.signal.aborted) uploadError = cause instanceof ApiError ? cause.message : "Se perdió la respuesta de la carga. Comprueba su estado antes de reintentar."
      if (!(cause instanceof ApiError) || cause.status >= 500) this.patch(resource, { recoveringUntil: Date.now() + 30_000, priorJobId: state.job?.id })
    } finally {
      this.uploads.delete(key)
      this.patch(resource, { uploading: false })
      const current = await this.refresh(resource)
      if (uploadError && !this.entries[key]?.recoveringUntil && !current?.busy && (!current?.job || current.job.id === state.job?.id)) this.patch(resource, { error: uploadError })
    }
  }
  cancel = async (resource: MediaResource) => {
    const key = mediaKey(resource)
    const state = await this.refresh(resource)
    if (!state) return
    const job = state?.job
    if (!job || !state?.busy || ["SUCCEEDED", "FAILED", "CANCELED", "INTERRUPTED"].includes(job.status)) {
      this.uploads.get(key)?.abort()
      this.patch(resource, { error: undefined, recoveringUntil: Date.now() + 30_000, priorJobId: job?.id })
      return
    }
    let cancellationError: string | undefined
    try {
      await apiFetch(`${mediaJobEndpoint(this.slug, resource, job.id)}/cancelar`, { method: "POST" })
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) { this.denied(resource, cause.status); return }
      if (!(cause instanceof ApiError && cause.status === 409)) cancellationError = cause instanceof ApiError ? cause.message : "No se pudo pedir la cancelación."
    }
    const current = await this.refresh(resource)
    if (cancellationError && current?.busy && !current.job?.cancelRequested) this.patch(resource, { error: cancellationError })
  }
  removeLogo = async (resource: MediaResource) => {
    if (resource.kind !== "logo") throw new Error("Solo se puede retirar el logo del equipo.")
    return this.removeImage(resource)
  }
  removeImage = async (resource: MediaResource) => {
    if (resource.kind !== "logo" && !isAvatar(resource)) throw new Error("No se puede retirar esta imagen.")
    const state = await this.refresh(resource)
    if (!this.active || !state) throw new Error("No se pudo comprobar la imagen.")
    if (state.busy || this.uploads.has(mediaKey(resource)) || this.entries[mediaKey(resource)]?.recoveringUntil) throw new Error("Termina o cancela el cambio antes de quitar la imagen.")
    try {
      await apiFetch(mediaEndpoint(this.slug, resource), { method: "DELETE" })
      this.patch(resource, { state: { ...state, imageReady: false, imageVersion: null } })
      this.requests.get(mediaKey(resource))?.abort()
      await this.reads.get(mediaKey(resource))
      this.dismiss(resource)
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) this.denied(resource, cause.status)
      throw cause
    } finally { await this.refresh(resource) }
  }
}
