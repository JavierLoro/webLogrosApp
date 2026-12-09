import { readStoredMedia } from "./media"

const prefix = "lockerboard-media:"

export function clearStoredMedia() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
  } catch { /* El servicio funciona también con almacenamiento bloqueado. */ }
}

export function pruneStoredMedia(userId?: number) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      const raw = localStorage.getItem(key)
      const rows = userId !== undefined && !key.startsWith(`${prefix}${userId}:`) ? [] : readStoredMedia(raw)
      if (rows.length) { const value = JSON.stringify(rows); if (raw !== value) localStorage.setItem(key, value) }
      else localStorage.removeItem(key)
    }
  } catch { /* Depurar al volver a usar la app; no exige acceso al storage. */ }
}
