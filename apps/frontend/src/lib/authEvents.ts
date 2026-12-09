import { clearStoredMedia, pruneStoredMedia } from "./browserStorage"

export type ProfileUpdated = { kind: "profile-updated"; userId: number }
export function sameIdentityUpdate(event: Event, userId: number) {
  const detail = (event as CustomEvent<ProfileUpdated>).detail
  return detail?.kind === "profile-updated" && detail.userId === userId
}
export function notifyProfileUpdated(userId: number) {
  window.dispatchEvent(new CustomEvent<ProfileUpdated>("auth-change", { detail: { kind: "profile-updated", userId } }))
}


export function startAuthSync() {
  try { localStorage.removeItem("teams"); localStorage.removeItem("isSuperAdmin") } catch {}
  pruneStoredMedia()
  let channel: BroadcastChannel | undefined
  try { channel = new BroadcastChannel("lockerboard-auth") } catch { /* La sesión se vuelve a consultar al recuperar visibilidad. */ }
  const changed = (event: Event) => {
    const detail = (event as CustomEvent).detail
    if (detail?.kind === "profile-updated") return
    clearStoredMedia()
    if (!detail?.remote) { try { channel?.postMessage({ type: "session-changed" }) } catch {} }
  }
  if (channel) channel.onmessage = event => {
    if (event.data?.type === "session-changed") window.dispatchEvent(new CustomEvent("auth-change", { detail: { remote: true } }))
  }
  window.addEventListener("auth-change", changed)
  return () => { window.removeEventListener("auth-change", changed); channel?.close() }
}
