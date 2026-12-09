"use client"

import Link from "next/link"
import { useEffect, useId, useRef, useState } from "react"
import { clearAuthCache } from "@/lib/authSession"
import { apiFetch, ApiError } from "@/lib/api"
import { KpiItem, KpiStrip, TeamSurface, TeamStatus } from "@/app/components/team/TeamPrimitives"
import { useTeamContext } from "@/app/components/team/TeamShell"
import { action, quiet, date, EmptyRows, field, Heading, ReadState, useAdminPaths, useAdminRead } from "../AdminUI"
import type { Member } from "../AdminUI"
import type { Governance, GovernanceOperation } from "./TeamGovernanceControls"
import { TeamGovernanceControls } from "./TeamGovernanceControls"
import { allowedMemberActions, lifecycleOutcome, memberCounts, memberMatches, type LifecycleOperation, type MembershipState } from "./memberManagement"

type DisplayMode = "ALIAS" | "NAMES"

export default function MembersPage() {
  const { base, api } = useAdminPaths()
  return <MembersManagement key={api} base={base} api={api} />
}

function MembersManagement({ base, api }: { base: string; api: string }) {
  const { me, refreshIdentity } = useTeamContext()
  const members = useAdminRead<Member[]>(api + "/admin/miembros?estado=all")
  const settings = useAdminRead<{ identityDisplayMode: DisplayMode }>(api + "/admin/identidad")
  const government = useAdminRead<Governance>(api + "/admin/gobierno")
  const [search, setSearch] = useState("")
  const [role, setRole] = useState("all")
  const [error, setError] = useState("")
  const [operation, setOperation] = useState<GovernanceOperation | null>(null)
  const [lifecycle, setLifecycle] = useState<LifecycleOperation | null>(null)
  const [lifecycleBusy, setLifecycleBusy] = useState(false)
  const [lifecycleError, setLifecycleError] = useState("")
  const [lifecycleUncertain, setLifecycleUncertain] = useState(false)
  const [notice, setNotice] = useState("")
  const [status, setStatus] = useState<MembershipState>("active")
  const focusAfterReload = useRef<number | null>(null)
  const [governanceError, setGovernanceError] = useState("")
  const [governanceBusy, setGovernanceBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const governanceLock = useRef(false)
  const [saving, setSaving] = useState<Record<string, boolean>>({})
  const requests = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const pending = requests.current
    return () => { for (const request of pending.values()) request.abort(); pending.clear() }
  }, [])
  useEffect(() => {
    if (!members.data || !settings.data || !government.data || focusAfterReload.current === null) return
    const userId = focusAfterReload.current
    focusAfterReload.current = null
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(`member-action-trigger-${userId}`) ?? document.getElementById("member-state-filter")
      target?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [members.data, settings.data, government.data])
  function reload() { members.reload(); settings.reload(); government.reload() }
  function leaveAdminPage() {
    clearAuthCache()
    setNavigating(true)
    window.location.assign(base)
  }
  function finishGovernance(meRole?: Member["role"]) {
    setGovernanceError(""); setOperation(null)
    if (meRole === "PLAYER") leaveAdminPage()
    else { reload(); refreshIdentity() }
  }
  async function recheckGovernance(current: GovernanceOperation, targetId: number, signal: AbortSignal) {
    try {
      const fresh = await apiFetch<Governance>(api + "/admin/gobierno", { signal, cache: "no-store" })
      if (signal.aborted) return
      if (current.kind === "transfer" && fresh.ownerUserId === targetId) { finishGovernance("TEAM_ADMIN"); return }
      if (current.kind === "role") {
        const roster = await apiFetch<Member[]>(api + "/admin/miembros", { signal, cache: "no-store" })
        if (signal.aborted) return
        if (roster.find(member => member.id === targetId)?.role === current.role) { finishGovernance(); return }
      }
      if (!fresh.canManageAdmins) {
        setOperation(null); setGovernanceError("La titularidad ha cambiado. Se han actualizado los permisos."); reload()
      }
      setUncertain(false)
    } catch (cause) {
      if (signal.aborted) return
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) leaveAdminPage()
      else setUncertain(true)
    }
  }
  async function submitGovernance(targetId: number, leave: boolean, recheckOnly = false) {
    if (!operation || governanceLock.current || requests.current.size > 0) return
    const current = operation
    const controller = new AbortController()
    requests.current.set("governance", controller)
    governanceLock.current = true; setGovernanceBusy(true)
    try {
      if (recheckOnly) { await recheckGovernance(current, targetId, controller.signal); return }
      setGovernanceError("")
      const endpoint = current.kind === "role" ? `/admin/miembros/${current.member.id}/rol` : "/admin/propiedad"
      const body = current.kind === "role" ? { role: current.role } : { userId: targetId, leaveAdministration: leave }
      const result = await apiFetch<{ meRole?: Member["role"] }>(api + endpoint, { method: current.kind === "role" ? "PATCH" : "POST", body: JSON.stringify(body), signal: controller.signal })
      if (!controller.signal.aborted) finishGovernance(result.meRole)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGovernanceError(cause instanceof ApiError ? cause.message : "No se pudo confirmar el cambio.")
        await recheckGovernance(current, targetId, controller.signal)
      }
    } finally {
      requests.current.delete("governance"); governanceLock.current = false
      if (!controller.signal.aborted) setGovernanceBusy(false)
    }
  }
  async function save(key: string, url: string, body: object) {
    if (requests.current.size > 0 || governanceLock.current) return
    const controller = new AbortController()
    requests.current.set(key, controller)
    setSaving(current => ({ ...current, [key]: true }))
    setError("")
    try {
      await apiFetch(url, { method: "PATCH", body: JSON.stringify(body), signal: controller.signal })
      if (!controller.signal.aborted) { reload(); refreshIdentity() }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : "No se pudo confirmar el cambio. Vuelve a consultar la configuración.")
    } finally {
      requests.current.delete(key)
      if (!controller.signal.aborted) setSaving(current => ({ ...current, [key]: false }))
    }
  }

  function finishLifecycle(current: LifecycleOperation, changed = false) {
    focusAfterReload.current = current.member.id
    setLifecycle(null); setLifecycleUncertain(false); setLifecycleError("")
    setNotice(changed ? "La ficha o los permisos han cambiado. Se ha actualizado la lista; revisa antes de actuar."
      : current.kind === "archive" ? "Se ha dado de baja al miembro. Su ficha se conserva."
      : current.kind === "reactivate" ? "Se ha reactivado el acceso al equipo." : "Se ha eliminado la ficha del equipo.")
    reload()
  }
  async function recheckLifecycle(current: LifecycleOperation, signal: AbortSignal) {
    try {
      const [roster, government] = await Promise.all([
        apiFetch<Member[]>(api + "/admin/miembros?estado=all", { signal, cache: "no-store" }),
        apiFetch<Governance>(api + "/admin/gobierno", { signal, cache: "no-store" }),
      ])
      if (signal.aborted) return
      const outcome = lifecycleOutcome(current, roster, me.id, government)
      if (outcome !== "pending") finishLifecycle(current, outcome === "changed")
      else setLifecycleUncertain(false)
    } catch (cause) {
      if (signal.aborted) return
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) leaveAdminPage()
      else { setLifecycleUncertain(true); setLifecycleError("No se pudo consultar el estado actual. Vuelve a consultar antes de repetir.") }
    }
  }
  async function submitLifecycle(recheckOnly = false) {
    if (!lifecycle || requests.current.size > 0 || governanceLock.current || (lifecycleUncertain && !recheckOnly)) return
    const current = lifecycle, controller = new AbortController()
    requests.current.set("lifecycle", controller)
    setLifecycleBusy(true)
    try {
      if (recheckOnly) { await recheckLifecycle(current, controller.signal); return }
      setLifecycleError("")
      const endpoint = current.kind === "archive" ? "archivar" : current.kind === "reactivate" ? "reactivar" : "eliminar"
      await apiFetch(api + `/admin/jugadores/${current.member.id}/${endpoint}`, {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ ...(current.kind === "delete" ? { confirm: true } : {}), expectedMembershipId: current.member.membershipId }),
      })
      if (!controller.signal.aborted) finishLifecycle(current)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setLifecycleError(cause instanceof ApiError ? cause.message : "No se pudo confirmar el cambio.")
        setLifecycleUncertain(true)
        await recheckLifecycle(current, controller.signal)
      }
    } finally {
      requests.current.delete("lifecycle")
      if (!controller.signal.aborted) setLifecycleBusy(false)
    }
  }

  if (navigating) return <p role="status" className="py-8">Actualizando acceso…</p>
  if (!members.data || !settings.data || !government.data) return <ReadState error={members.error ?? settings.error ?? government.error} reload={reload} />
  const busy = governanceBusy || lifecycleBusy || Object.values(saving).some(Boolean)
  const mode = settings.data.identityDisplayMode
  const activeMembers = members.data.filter(member => !member.archivedAt)
  const counts = memberCounts(members.data)
  const rows = members.data.filter(member => memberMatches(member, status, role, search))
  function openLifecycle(kind: LifecycleOperation["kind"], member: Member) {
    if (requests.current.size > 0 || governanceLock.current) return
    document.getElementById(`member-action-trigger-${member.id}`)?.focus()
    setLifecycleError(""); setLifecycleUncertain(false); setNotice("")
    setLifecycle({ kind, member })
  }

  return <>
    <Heading title="Gestión de jugadores" />
    {notice && <p role="status" className="mb-4 text-sm">{notice}</p>}
    <KpiStrip className="[&_dd]:text-3xl mb-5">
      <KpiItem label="Miembros" value={counts.members} />
      <KpiItem label="Administradores" value={counts.administrators} />
      <KpiItem label="Jugadores" value={counts.players} />
    </KpiStrip>
    <TeamGovernanceControls government={government.data} members={activeMembers} currentUserId={me.id} operation={operation} busy={busy} error={governanceError} uncertain={uncertain}
      onOpen={next => { if (!busy) { setOperation(next); setGovernanceError(""); setUncertain(false) } }}
      onSubmit={(id, leave) => void submitGovernance(id, leave)} onRecheck={(id, leave) => void submitGovernance(id, leave, true)} />
    {governanceError && !operation && <p role="alert" className="mb-4 text-sm">{governanceError}</p>}
    <TeamSurface>
      <label className="mb-5 block max-w-sm text-sm">Presentación del equipo
        <select className={field} value={mode} disabled={busy} onChange={event => void save("mode", api + "/admin/identidad", { identityDisplayMode: event.target.value })}>
          <option value="ALIAS">Alias</option>
          <option value="NAMES">Nombre y primer apellido</option>
        </select>
      </label>
      {error && <div className="mb-5">
        <p role="alert">{error}</p>
        <button className={quiet + " mt-3"} onClick={() => { setError(""); reload() }}>Volver a consultar</button>
      </div>}
      <div className="mb-5 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(7rem,10rem)_minmax(7rem,10rem)_auto]">
        <label className="text-sm">Buscar jugador
          <input className={field} type="search" placeholder="Nombre o alias" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <label className="text-sm">Rol
          <select className={field} value={role} onChange={event => setRole(event.target.value)}>
            <option value="all">Todos</option><option value="TEAM_ADMIN">Administradores</option><option value="PLAYER">Jugadores</option>
          </select>
        </label>
        <label className="text-sm">Estado
          <select id="member-state-filter" className={field} value={status} onChange={event => setStatus(event.target.value as MembershipState)}>
            <option value="active">Activos</option><option value="archived">De baja</option><option value="all">Todos</option>
          </select>
        </label>
        <Link className={action} href={base + "/admin/invitaciones"}>Invitar jugador</Link>
      </div>
      <div className="relative min-w-0 overflow-x-auto">
        <table className="w-full text-left text-sm [&_td]:break-words">
          <thead className="border-b border-[var(--team-line)] text-[var(--team-muted)]">
            <tr><th className="p-3" scope="col">Miembro</th><th className="p-3" scope="col">Presentación</th><th className="p-3" scope="col">Rol actual</th><th className="p-3" scope="col">Estado</th><th className="p-3" scope="col">Fecha de unión</th><th className="p-3" scope="col">Acciones</th></tr>
          </thead>
          <tbody>{rows.map(member => {
            const fullName = [member.firstName, member.firstSurname || member.lastName, member.firstSurname ? member.secondSurname : null].filter(Boolean).join(" ") || member.displayName
            return <tr key={member.id} className="border-b border-[var(--team-line)]">
              <td className="p-3"><strong className="block">{fullName}</strong><span className="text-[var(--team-muted)]">#{member.id}</span></td>
              <td className="p-3">
                <span className="block">{member.displayName}</span>
                <label className="mt-2 inline-flex min-h-11 items-center gap-2">
                  <input type="checkbox" className="size-4 shrink-0" checked={member.showSecondSurname ?? false} disabled={busy || Boolean(member.archivedAt) || !member.secondSurname}
                    aria-label={`Mostrar segundo apellido de ${fullName} en el equipo`}
                    onChange={event => void save(String(member.id), api + `/admin/miembros/${member.id}/identidad`, { showSecondSurname: event.target.checked })} />
                  Segundo apellido
                </label>
              </td>
              <td className="p-3"><TeamStatus tone={member.role === "TEAM_ADMIN" ? "warning" : "neutral"}>{government.data!.ownerUserId === member.id ? "Propietario" : member.role === "TEAM_ADMIN" ? "Administrador" : "Jugador"}</TeamStatus></td>
              <td className="whitespace-nowrap p-3"><TeamStatus tone={member.archivedAt ? "danger" : "success"}>{member.archivedAt ? `De baja · ${date(member.archivedAt)}` : "Activo"}</TeamStatus></td>
              <td className="whitespace-nowrap p-3">{date(member.joinedAt)}</td>
              <td className="p-3">{allowedMemberActions(member, me.id, government.data!) ? <MemberActions member={member} name={fullName} busy={busy} canManageAdmins={government.data!.canManageAdmins}
                onLifecycle={kind => openLifecycle(kind, member)} onRole={() => {
                  if (requests.current.size > 0 || governanceLock.current) return
                  setGovernanceError(""); setUncertain(false)
                  setOperation({ kind: "role", member, role: member.role === "TEAM_ADMIN" ? "PLAYER" : "TEAM_ADMIN" })
                }} /> : null}</td>
            </tr>
          })}</tbody>
        </table>
      </div>
      {!rows.length && <EmptyRows />}
    </TeamSurface>
    {lifecycle && <LifecycleDialog operation={lifecycle} busy={busy} error={lifecycleError} uncertain={lifecycleUncertain}
      onClose={() => {
        if (requests.current.size > 0 || governanceLock.current) return
        if (lifecycleError) { focusAfterReload.current = lifecycle.member.id; reload() }
        setLifecycle(null); setLifecycleError(""); setLifecycleUncertain(false)
      }} onSubmit={() => void submitLifecycle()} onRecheck={() => void submitLifecycle(true)} />}
  </>
}

function MemberActions({ member, name, busy, canManageAdmins, onRole, onLifecycle }: {
  member: Member; name: string; busy: boolean; canManageAdmins: boolean; onRole: () => void; onLifecycle: (kind: LifecycleOperation["kind"]) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null)
  const id = useId()
  function position() {
    const button = trigger.current, menu = popover.current
    if (!button || !menu) return
    const rect = button.getBoundingClientRect(), width = menu.offsetWidth || Math.min(256, innerWidth - 16), height = menu.offsetHeight || 160
    menu.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(rect.bottom + 6, innerHeight - height - 8))}px`
  }
  useEffect(() => {
    const place = () => { if (popover.current?.matches(":popover-open")) position() }
    window.addEventListener("resize", place); document.addEventListener("scroll", place, true)
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true) }
  }, [])
  function choose(callback: () => void) { popover.current?.hidePopover(); trigger.current?.focus(); callback() }
  return <>
    <button ref={trigger} id={`member-action-trigger-${member.id}`} type="button" className={quiet} aria-label={`Acciones de ${name}`} popoverTarget={id} disabled={busy} onClick={position}>Acciones</button>
    <div ref={popover} id={id} popover="auto" onToggle={event => { if (event.newState === "open") position() }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); popover.current?.hidePopover(); trigger.current?.focus() } }}
      className="team-theme fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-[var(--team-line)] bg-[var(--team-surface)] p-2 text-[var(--team-text)] shadow-xl">
      <div className="grid gap-1">
        {!member.archivedAt && canManageAdmins && <button type="button" className={`${quiet} justify-start border-0 text-left`} disabled={busy} onClick={() => choose(onRole)}>{member.role === "TEAM_ADMIN" ? "Retirar administrador" : "Nombrar administrador"}</button>}
        <button type="button" className={`${quiet} justify-start border-0 text-left`} disabled={busy} onClick={() => choose(() => onLifecycle(member.archivedAt ? "reactivate" : "archive"))}>{member.archivedAt ? "Reactivar" : "Dar de baja"}</button>
        <button type="button" className={`${quiet} justify-start border-0 text-left text-[var(--lb-color-danger)]`} disabled={busy} onClick={() => choose(() => onLifecycle("delete"))}>Eliminar ficha del equipo</button>
      </div>
    </div>
  </>
}

function LifecycleDialog({ operation, busy, error, uncertain, onClose, onSubmit, onRecheck }: {
  operation: LifecycleOperation; busy: boolean; error: string; uncertain: boolean; onClose: () => void; onSubmit: () => void; onRecheck: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId()
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null, element = ref.current
    element?.showModal()
    return () => { element?.close(); if (previous?.isConnected) previous.focus() }
  }, [])
  const member = operation.member
  const name = [member.firstName, member.firstSurname || member.lastName, member.firstSurname ? member.secondSurname : null].filter(Boolean).join(" ") || member.displayName
  const title = operation.kind === "archive" ? "Dar de baja" : operation.kind === "reactivate" ? "Reactivar" : "Eliminar ficha del equipo"
  return <dialog ref={ref} aria-labelledby={titleId} className="team-theme m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-[var(--lb-radius-panel)] border border-[var(--team-line)] bg-[var(--team-surface)] p-6 text-[var(--team-text)] backdrop:bg-black/70" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <h2 id={titleId} className="team-display text-2xl font-bold">{title}</h2>
    <p className="mt-4 break-words font-semibold">{name} · #{member.id}</p>
    {member.displayName !== name && <p className="mt-1 break-words text-sm text-[var(--team-muted)]">{member.displayName}</p>}
    {operation.kind === "delete" ? <>
      <p className="mt-4 text-sm">Se eliminarán su ficha, progreso actual, foto específica y borradores. Se cancelarán sus solicitudes y propuestas pendientes. Si vuelve a entrar, empezará desde cero.</p>
      <p className="mt-3 text-sm text-[var(--team-muted)]">Los resultados de temporadas cerradas y las decisiones resueltas se conservan. Su cuenta y los demás equipos permanecen intactos.</p>
    </> : <p className="mt-4 text-sm text-[var(--team-muted)]">{operation.kind === "archive"
      ? "Perderá el acceso al equipo. Su ficha, foto y progreso se conservarán para poder reactivarlo."
      : `Recuperará el acceso como ${member.role === "TEAM_ADMIN" ? "administrador" : "jugador"}, con su misma ficha, foto y progreso.`}</p>}
    <form className="mt-5" onSubmit={event => { event.preventDefault(); if (!busy && !uncertain && (operation.kind !== "delete" || confirm)) onSubmit() }}>
      {operation.kind === "delete" && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" required disabled={busy} checked={confirm} onChange={event => setConfirm(event.target.checked)} />Entiendo que esta ficha no se puede recuperar.</label>}
      {error && <p role="alert" className="mt-4 text-sm text-[var(--lb-color-danger)]">{error}</p>}
      {uncertain && <button type="button" className={`${quiet} mt-3`} disabled={busy} onClick={onRecheck}>Volver a consultar</button>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" className={quiet} disabled={busy} onClick={onClose}>Cancelar</button>
        <button type="submit" className={action} disabled={busy || uncertain || (operation.kind === "delete" && !confirm)}>{busy ? "Guardando…" : title}</button>
      </div>
    </form>
  </dialog>
}
