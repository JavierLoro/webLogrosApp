"use client"

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { useRouter } from "next/navigation"
import { ApiError, apiFetch } from "@/lib/api"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import styles from "./notifications.module.css"

type Scope = "PERSONAL" | "MANAGEMENT"
type Summary = { unread: number; latestId: number | null; canManage: boolean; unreadByScope: Record<Scope, number> }
type Notification = {
  id: number; kind: string; createdAt: string; readAt: string | null
  team: { slug: string; nombre: string }; title: string; text: string; href: string | null
  status: "PENDING" | "RESOLVED" | "UNAVAILABLE" | null
}
type Page = Summary & { items: Notification[]; nextBefore: number | null; scopeUnread: number }
const date = (value: string) => new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value))

export function PlayerNotifications() {
  const bell = useRef<HTMLButtonElement>(null), panelId = useId()
  const [revision, setRevision] = useState(0), [open, setOpen] = useState(false)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [failed, setFailed] = useState(false)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    apiFetch<Summary>("/api/notificaciones/resumen", { signal: controller.signal, cache: "no-store" })
      .then(data => { if (!controller.signal.aborted) { setSummary(data); setFailed(false) } })
      .catch(() => { if (!controller.signal.aborted) { setSummary(null); setFailed(true) } })
    return () => controller.abort()
  }, [revision])
  useEffect(() => {
    const visibleRefresh = () => { if (document.visibilityState === "visible") refresh() }
    window.addEventListener("focus", visibleRefresh)
    const timer = window.setInterval(visibleRefresh, 60000)
    return () => { window.removeEventListener("focus", visibleRefresh); window.clearInterval(timer) }
  }, [refresh])
  const count = summary?.unread ?? 0
  return <>
    <button ref={bell} type="button" className={styles.bell} onClick={() => setOpen(value => !value)} aria-expanded={open} aria-controls={panelId} aria-label={`Notificaciones${summary ? `, ${count} sin leer` : failed ? ", no disponibles" : ", cargando"}`} aria-haspopup="dialog">
      <MaterialIcon name="notifications" className="size-5" />
      {count ? <span className={styles.badge} aria-hidden="true">{count > 99 ? "99+" : count}</span> : failed ? <span className={styles.badge} aria-hidden="true">!</span> : null}
    </button>
    {open ? <NotificationDropdown id={panelId} anchorRef={bell} canManage={summary?.canManage ?? false} refreshKey={revision} onClose={() => { setOpen(false); refresh() }} onChanged={setSummary} /> : null}
  </>
}

function NotificationDropdown({ id, anchorRef, canManage, refreshKey, onClose, onChanged }: { id: string; anchorRef: RefObject<HTMLButtonElement | null>; canManage: boolean; refreshKey: number; onClose: () => void; onChanged: (summary: Summary) => void }) {
  const router = useRouter(), titleId = useId()
  const panel = useRef<HTMLDivElement>(null), action = useRef<AbortController | null>(null)
  const [cursors, setCursors] = useState<Array<number | undefined>>([undefined])
  const [choice, setChoice] = useState<Scope>("PERSONAL")
  const scope = choice === "MANAGEMENT" && !canManage ? "PERSONAL" : choice
  const [revision, setRevision] = useState(0), [busy, setBusy] = useState(false), [actionError, setActionError] = useState("")
  const pageNumber = scope === choice ? cursors.length : 1
  const before = scope === choice ? cursors[cursors.length - 1] : undefined, key = `${scope}:${before ?? "first"}:${revision}:${refreshKey}`
  const [state, setState] = useState<{ key: string; data?: Page; error?: string } | null>(null)
  const current = state?.key === key ? state : null
  useLayoutEffect(() => {
    const element = panel.current, anchor = anchorRef.current
    if (!element || !anchor) return
    const position = () => {
      const rect = anchor.getBoundingClientRect(), width = Math.min(400, window.innerWidth - 24)
      const top = Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - 200))
      element.style.width = `${width}px`
      element.style.left = `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`
      element.style.top = `${top}px`
      element.style.maxHeight = `${Math.min(560, window.innerHeight - top - 12)}px`
    }
    position(); element.showPopover()
    element.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true })
    const scroll = (event: Event) => { if (event.target instanceof Node && !element.contains(event.target)) position() }
    window.addEventListener("resize", position); window.addEventListener("scroll", scroll, true)
    return () => { action.current?.abort(); window.removeEventListener("resize", position); window.removeEventListener("scroll", scroll, true) }
  }, [anchorRef])
  useEffect(() => {
    const controller = new AbortController()
    apiFetch<Page>(`/api/notificaciones?scope=${scope}&limit=20${before ? `&before=${before}` : ""}`, { signal: controller.signal, cache: "no-store" })
      .then(data => { if (!controller.signal.aborted) { setState({ key, data }); onChanged({ unread: data.unread, latestId: data.latestId, canManage: data.canManage, unreadByScope: data.unreadByScope }) } })
      .catch(cause => { if (!controller.signal.aborted) setState({ key, error: cause instanceof Error ? cause.message : "No se pudieron cargar las notificaciones" }) })
    return () => controller.abort()
  }, [before, key, onChanged, scope])

  async function mark(item: Notification | null, href?: string, clear = false) {
    if (action.current || (!item && !current?.data?.latestId)) return
    const controller = new AbortController(); action.current = controller
    setBusy(true); setActionError("")
    try {
      if (!item?.readAt) await apiFetch(item ? `/api/notificaciones/${item.id}/leida` : clear ? "/api/notificaciones/limpiar" : "/api/notificaciones/leidas", {
        method: "POST", signal: controller.signal,
        ...(item ? {} : { body: JSON.stringify({ throughId: current!.data!.latestId, scope }) }),
      })
      if (controller.signal.aborted) return
      if (href) { onClose(); router.push(href) }
      else { if (clear) setCursors([undefined]); setRevision(value => value + 1) }
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : clear ? "No se pudieron limpiar las notificaciones" : "No se pudo marcar la lectura"
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) { setState({ key, error: message }); onChanged({ unread: 0, latestId: null, canManage: false, unreadByScope: { PERSONAL: 0, MANAGEMENT: 0 } }) }
        else setActionError(message)
      }
    } finally {
      if (!controller.signal.aborted) { action.current = null; setBusy(false) }
    }
  }

  return <div id={id} ref={panel} popover="auto" role="dialog" className={styles.dropdown} aria-labelledby={titleId} onToggle={event => { if (event.newState === "closed") onClose() }} onKeyDown={event => { if (event.key === "Escape") anchorRef.current?.focus() }}>
    <div className={styles.top}><h2 id={titleId}>Notificaciones</h2><button type="button" onClick={() => { anchorRef.current?.focus(); onClose() }} aria-label="Cerrar notificaciones" className={styles.close}>×</button></div>
    {canManage ? <div role="group" aria-label="Tipo de notificaciones" className={styles.tabs}>{(["PERSONAL", "MANAGEMENT"] as const).map(value => <button type="button" key={value} className={styles.control} aria-pressed={scope === value} disabled={busy} onClick={() => { setChoice(value); setCursors([undefined]); setActionError("") }}>{value === "PERSONAL" ? "Personales" : "Gestión"}{current?.data ? ` (${current.data.unreadByScope[value]})` : ""}</button>)}</div> : null}
    <div className={styles.body} aria-busy={busy}>
    {actionError ? <p role="alert" className={styles.error}>{actionError}</p> : null}
    {current?.error ? <div role="alert" className={styles.empty}><p>{current.error}</p><button type="button" className={styles.control} onClick={() => setRevision(value => value + 1)}>Reintentar</button></div> : current?.data ? <>
      <div className={styles.tools}><span aria-live="polite">{current.data.scopeUnread} sin leer</span></div>
      {current.data.items.length ? <ul className={styles.list}>{current.data.items.map(item => <li key={item.id} data-unread={!item.readAt}>
        <div className={styles.content}>
        <h3>{item.href ? <a href={item.href} aria-disabled={busy} onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          event.preventDefault(); if (!busy) void mark(item, item.href!)
        }}>{item.title}</a> : item.title}</h3>
        {item.text ? <p className={styles.description}>{item.text}</p> : null}
        <div className={styles.meta}><span>{item.team.nombre}</span><time dateTime={item.createdAt}>{date(item.createdAt)}</time></div>
        {item.status ? <p className={styles.resolution}>{item.status === "PENDING" ? "Pendiente de revisión" : item.status === "RESOLVED" ? "Resuelta" : "No disponible"}</p> : null}
        </div>
        {!item.readAt ? <button type="button" className={styles.read} disabled={busy} onClick={() => void mark(item)} aria-label={`Marcar como leída: ${item.title}`} title="Marcar como leída"><span className={styles.dot} /></button> : null}
      </li>)}</ul> : <p className={styles.empty}>No tienes notificaciones.</p>}
      {pageNumber > 1 || current.data.nextBefore !== null ? <div className={styles.pagination}><button type="button" className={styles.control} disabled={busy || pageNumber === 1} onClick={() => setCursors(value => value.slice(0, -1))}>Anterior</button><span>Página {pageNumber}</span><button type="button" className={styles.control} disabled={busy || current.data.nextBefore === null} onClick={() => { setChoice(scope); setCursors(value => [...(scope === choice ? value : [undefined]), current.data!.nextBefore!]) }}>Siguiente</button></div> : null}
    </> : <p role="status" className={styles.empty}>Cargando notificaciones…</p>}
    </div>
    <div className={styles.footer}>
      <button type="button" className={styles.control} disabled={busy || !current?.data?.scopeUnread} onClick={() => void mark(null)}>Marcar todos como leídos</button>
      <button type="button" className={styles.control} disabled={busy || !current?.data?.items.length} onClick={() => void mark(null, undefined, true)}>Limpiar</button>
    </div>
  </div>
}
