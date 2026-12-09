import type { MediaResourceState } from "@/types/api"

export type MediaResource = { kind: "logros" | "borradores" | "propuestas" | "logo" | "avatar" | "teamAvatar"; id: string; slug?: string }
export const isAvatar = (resource: MediaResource) => resource.kind === "avatar" || resource.kind === "teamAvatar"
export const mediaKey = (resource: MediaResource) => resource.kind === "teamAvatar" ? `teamAvatar/${encodeURIComponent(resource.slug ?? "")}/${resource.id}` : `${resource.kind}/${resource.id}`
export function mediaEndpoint(slug: string, resource: MediaResource) {
  if (resource.kind === "avatar") return `/api/usuarios/${resource.id}/avatar`
  if (resource.kind === "teamAvatar") return `/api/equipos/${encodeURIComponent(resource.slug ?? "")}/jugadores/${resource.id}/avatar`
  return `/api/equipos/${encodeURIComponent(slug)}/${resource.kind === "logo" ? "logo" : `${mediaKey(resource)}/imagen`}`
}
export function mediaJobEndpoint(slug: string, resource: MediaResource, jobId: string) {
  const base = resource.kind === "avatar" ? "/api" : `/api/equipos/${encodeURIComponent(resource.kind === "teamAvatar" ? resource.slug ?? "" : slug)}`
  return `${base}/media/trabajos/${jobId}`
}
export function mediaHref(slug: string, resource: MediaResource) {
  const base = `/equipos/${encodeURIComponent(slug)}`
  if (isAvatar(resource)) return `/perfil#foto-${resource.kind === "avatar" ? "general" : encodeURIComponent(resource.slug ?? "")}`
  if (resource.kind === "logo") return `${base}/admin#team-logo`
  return resource.kind === "borradores" ? `${base}/logros/nuevo?borrador=${resource.id}` : resource.kind === "propuestas" ? `${base}/solicitudes?pestana=propuestas&tipo=propuesta&detalle=${resource.id}` : `${base}/logros/${resource.id}`
}
export function validateImage(file: Pick<File, "type" | "size">): string | null {
  if (!["image/jpeg", "image/png"].includes(file.type)) return "Elige una imagen JPEG o PNG."
  if (file.size === 0 || file.size > 10_000_000) return "La imagen debe ocupar entre 1 byte y 10 MB."
  return null
}
export function mediaStatus(state?: MediaResourceState, uploading = false): string {
  if (state?.busy && state.job?.cancelRequested && ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"].includes(state.job.status)) return "Cancelando…"
  if (uploading || state?.job?.status === "RECEIVING") return "Recibiendo imagen…"
  if (state?.busy && state.job?.status === "QUEUED") return "Esperando para procesar"
  if (state?.busy && state.job?.status === "PUBLISHING") return "Guardando imagen"
  if (state?.busy) return "Procesando imagen…"
  if (state?.job?.status === "FAILED") return "No se pudo procesar la imagen"
  if (state?.job?.status === "INTERRUPTED") return "Cambio interrumpido"
  if (state?.job?.status === "CANCELED") return "Cambio cancelado"
  if (state?.imageReady) return "Imagen lista"
  return state ? "Sin imagen" : "Comprobando imagen…"
}

export function teamAvatarStatus(state: MediaResourceState | undefined, uploading: boolean, general: MediaResourceState | undefined): string {
  const status = mediaStatus(state, uploading)
  if (status !== "Sin imagen") return status
  return general?.imageReady ? "Usando foto general" : general ? "Sin imagen" : "Comprobando imagen…"
}

export type StoredMedia = MediaResource & { savedAt: number; priorJobId?: string }
export function readStoredMedia(raw: string | null, now = Date.now()): StoredMedia[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]")
    if (!Array.isArray(value)) return []
    return value.filter((row): row is StoredMedia => !!row && typeof row === "object" &&
      ["logros", "borradores", "propuestas", "logo", "avatar", "teamAvatar"].includes(row.kind) && typeof row.id === "string" &&
      (row.kind !== "teamAvatar" || (typeof row.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug))) &&
      (row.kind === "borradores" ? /^[a-f0-9-]{36}$/i.test(row.id) : /^[1-9]\d*$/.test(row.id)) &&
      typeof row.savedAt === "number" && now - row.savedAt < 86_400_000 && row.savedAt <= now).slice(0, 10)
      .map(({ kind, id, slug, savedAt, priorJobId }) => ({ kind, id, ...(kind === "teamAvatar" ? { slug } : {}), savedAt, ...(typeof priorJobId === "string" && /^[a-f0-9-]{36}$/i.test(priorJobId) ? { priorJobId } : {}) }))
  } catch { return [] }
}
