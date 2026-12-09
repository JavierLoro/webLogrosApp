"use client"

import Link from "next/link"
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { isAvatar, mediaHref, mediaKey, mediaStatus, type MediaResource } from "@/lib/media"
import { MediaStore, type MediaEntry } from "@/lib/mediaStore"
import { apiFetch } from "@/lib/api"
import { sameIdentityUpdate } from "@/lib/authEvents"

const emptyEntries: Record<string, MediaEntry> = {}

const Context = createContext<MediaStore | null>(null)
const AccountContext = createContext<MediaStore | null>(null)
const AccountRecoveryContext = createContext<{ error: string | null; retry: () => void }>({ error: null, retry: () => {} })
const NoticesContext = createContext<HTMLElement | null>(null)
export const useAccountMediaStore = () => useContext(AccountContext)
export const useAccountMediaRecovery = () => useContext(AccountRecoveryContext)

export function AccountMediaProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<MediaStore | null>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const retry = useRef<() => void>(() => {})
  useEffect(() => {
    let current: MediaStore | null = null
    let controller: AbortController | undefined
    const identify = async (event?: Event) => {
      if (current && event && sameIdentityUpdate(event, current.userId)) return
      current?.clear(); current = null; setStore(null)
      setError(null)
      controller?.abort(); controller = new AbortController()
      const signal = controller.signal
      try {
        const user = await apiFetch<{ id: number }>("/api/auth/profile", { signal })
        if (signal.aborted) return
        current = new MediaStore("", user.id)
        setStore(current)
      } catch { if (!signal.aborted) { setStore(null); setError("No se pudo comprobar la sesión para editar tus fotos.") } }
    }
    retry.current = () => { if (!current) void identify() }
    void identify()
    window.addEventListener("auth-change", identify)
    return () => { retry.current = () => {}; controller?.abort(); current?.stop(); window.removeEventListener("auth-change", identify) }
  }, [])
  return <AccountContext.Provider value={store}><AccountRecoveryContext.Provider value={{ error, retry: () => retry.current() }}><NoticesContext.Provider value={host}>{children}<div ref={setHost} id="media-notices" className="fixed bottom-4 right-4 z-40 grid max-h-[50vh] w-[min(22rem,calc(100vw-2rem))] gap-2 overflow-y-auto" aria-label="Cambios de imagen" />{store ? <MediaRuntime store={store} /> : null}</NoticesContext.Provider></AccountRecoveryContext.Provider></AccountContext.Provider>
}

export function MediaProvider({ slug, userId, manageLogos = false, children }: { slug: string; userId: number; manageLogos?: boolean; children: ReactNode }) {
  const store = useMemo(() => new MediaStore(slug, userId, manageLogos), [slug, userId, manageLogos])
  return <Context.Provider value={store}>{children}<MediaRuntime store={store} /></Context.Provider>
}
function MediaRuntime({ store }: { store: MediaStore }) {
  const entries = useSyncExternalStore(store.subscribe, store.snapshot, () => emptyEntries)
  const host = useContext(NoticesContext)
  useEffect(() => {
    store.start()
    const auth = (event: Event) => { if (!sameIdentityUpdate(event, store.userId)) store.clear() }
    window.addEventListener("auth-change", auth)
    return () => { window.removeEventListener("auth-change", auth); store.stop() }
  }, [store])
  return host ? createPortal(<>
    {Object.values(entries).filter(entry => entry.tracked && (entry.state || entry.error) && !store.inline.has(mediaKey(entry.resource))).map(entry => <div key={mediaKey(entry.resource)} className="rounded-[var(--lb-radius-panel)] border border-[var(--lb-color-border)] bg-[var(--lb-color-surface-base)] p-4 text-[var(--lb-color-text-primary)] shadow-lg">
        <p role="status" className="text-sm font-semibold">{entry.error ?? (entry.recoveringUntil ? "Comprobando resultado de la recepción…" : mediaStatus(entry.state, entry.uploading))}</p>
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          <Link className="underline" href={mediaHref(store.slug, entry.resource)}>Ver {entry.resource.kind === "avatar" ? "foto general" : entry.resource.kind === "teamAvatar" ? `foto en ${entry.resource.slug}` : entry.resource.kind === "logo" ? "logo" : entry.resource.kind === "borradores" ? "borrador" : entry.resource.kind === "propuestas" ? "propuesta" : "logro"}</Link>
          {entry.error ? <button type="button" className="underline" onClick={() => void store.refresh(entry.resource)}>Comprobar estado</button> : null}
          {entry.uploading || (entry.state?.busy && entry.state.job && ["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"].includes(entry.state.job.status)) ? <button type="button" className="underline" disabled={entry.state?.job?.cancelRequested} onClick={() => void store.cancel(entry.resource)}>Cancelar cambio</button> : !entry.state?.busy ? <button type="button" className="underline" onClick={() => store.dismiss(entry.resource)}>Cerrar</button> : null}
        </div>
      </div>)}
  </>, host) : null
}

export function useResourceMedia(resource: MediaResource | null, inline = true) {
  const tenant = useContext(Context)
  const account = useContext(AccountContext)
  const store = resource && isAvatar(resource) ? account : tenant
  if (!store) throw new Error("Media requiere MediaProvider")
  const key = resource ? mediaKey(resource) : ""
  const kind = resource?.kind
  const id = resource?.id
  const slug = resource?.slug
  const entry = useSyncExternalStore(store.subscribe, () => store.entries[key], () => undefined)
  useEffect(() => kind && id ? store.register({ kind, id, ...(slug ? { slug } : {}) }, inline) : undefined, [store, kind, id, slug, inline])
  return { entry, store, refresh: () => resource ? store.refresh(resource) : Promise.resolve(undefined) }
}
