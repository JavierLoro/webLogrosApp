"use client"

import { useEffect, useId, useRef, useState } from "react"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { action, field, quiet, type Member } from "../AdminUI"

export type Governance = { ownerUserId: number | null; canManageAdmins: boolean }
export type GovernanceOperation = { kind: "transfer" } | { kind: "role"; member: Member; role: Member["role"] }

type Props = {
  government: Governance; members: Member[]; currentUserId: number;
  operation: GovernanceOperation | null; busy: boolean; error: string; uncertain: boolean;
  onOpen: (operation: GovernanceOperation | null) => void;
  onSubmit: (targetId: number, leave: boolean) => void;
  onRecheck: (targetId: number, leave: boolean) => void;
}

export function TeamGovernanceControls(props: Props) {
  const { government, members, operation, onOpen, busy } = props
  const owner = members.find(member => member.id === government.ownerUserId)
  return <>
    <TeamSurface className="mb-5 !p-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-4">
        <div className="min-w-0"><h2 className="team-display text-xl font-bold uppercase">Administración del equipo</h2>
          <p className="mt-2 break-words text-sm">{owner ? <>Propietario: <strong>{owner.displayName} · #{owner.id}</strong></> : "Titularidad pendiente"}</p>
        </div>
        {owner && government.canManageAdmins ? <button type="button" className={quiet} disabled={busy || members.length < 2} onClick={() => onOpen({ kind: "transfer" })}>Traspasar propiedad</button>
          : null}
      </div>
    </TeamSurface>
    {operation && <GovernanceDialog key={operation.kind === "role" ? `${operation.kind}-${operation.member.id}-${operation.role}` : operation.kind} {...props} operation={operation} />}
  </>
}

function GovernanceDialog({ operation, members, currentUserId, onOpen, onSubmit, onRecheck, busy, error, uncertain }: Props & { operation: GovernanceOperation }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [target, setTarget] = useState("")
  const [leave, setLeave] = useState(false)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const element = dialog.current
    element?.showModal()
    return () => { element?.close(); previous?.focus() }
  }, [])
  const candidates = members.filter(member => member.id !== currentUserId)
  const targetId = operation.kind === "role" ? operation.member.id : Number(target)
  const title = operation.kind === "transfer" ? "Traspasar propiedad" : operation.role === "TEAM_ADMIN" ? "Nombrar administrador" : "Retirar administrador"
  return <dialog ref={dialog} aria-labelledby={titleId} className="team-theme m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-[var(--lb-radius-panel)] border border-[var(--team-line)] bg-[var(--team-surface)] p-6 text-[var(--team-text)] backdrop:bg-black/70"
    onCancel={event => { event.preventDefault(); if (!busy) onOpen(null) }}>
    <h2 id={titleId} className="team-display text-2xl font-bold">{title}</h2>
    <form className="mt-5" onSubmit={event => { event.preventDefault(); if (!busy && !uncertain && targetId) onSubmit(targetId, leave) }}>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {operation.kind === "role" ? <p className="break-words">{operation.member.displayName} · #{operation.member.id}</p> : <label className="block text-sm">
          Nueva persona propietaria
          <select className={field} required value={target} onChange={event => setTarget(event.target.value)}>
            <option value="">Selecciona una persona</option>
            {candidates.map(member => <option key={member.id} value={member.id}>{[member.firstName, member.firstSurname || member.lastName, member.firstSurname ? member.secondSurname : null].filter(Boolean).join(" ") || member.displayName} · #{member.id}</option>)}
          </select>
        </label>}
        {operation.kind === "transfer" ? <>
          <p className="text-sm text-[var(--team-muted)]">Solo el nuevo propietario podrá gestionar administradores y titularidad.</p>
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={leave} onChange={event => setLeave(event.target.checked)} />Dejar también la administración</label>
        </> : null}
      </fieldset>
      {error && <div className="mt-4"><p role="alert" className="text-sm text-[var(--lb-color-danger)]">{error}</p>{uncertain && <button className={`${quiet} mt-3`} type="button" disabled={busy} onClick={() => onRecheck(targetId, leave)}>Volver a consultar</button>}</div>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" className={quiet} disabled={busy} onClick={() => onOpen(null)}>Cancelar</button>
        <button type="submit" className={action} disabled={busy || uncertain || !targetId}>{busy ? "Guardando…" : operation.kind === "transfer" ? "Confirmar traspaso" : title}</button>
      </div>
    </form>
  </dialog>
}
