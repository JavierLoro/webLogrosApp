"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { useSports } from "@/app/components/onboarding/useSports";
import { selectedSport } from "@/app/components/onboarding/sportSelection";
import type { CatalogItem } from "@/types/api";
import { KpiItem, KpiStrip, TeamSurface } from "@/app/components/team/TeamPrimitives";
import { ImageUploader } from "@/app/components/media/ImageUploader";
import { CommunityProposals } from "@/app/components/logros/CommunityProposals";
import { CommunityNotices } from "@/app/components/logros/CommunityNotices";
import { useTeamContext } from "@/app/components/team/TeamShell";
import { Heading, ReadState, useAdminPaths, useAdminRead, quiet, field, action, date, type AdminRequest, type AdminProposal, type Member } from "./AdminUI";

export default function AdminOverview() {
  const { team, refreshIdentity } = useTeamContext();
  const { base, api } = useAdminPaths();
  const members = useAdminRead<Member[]>(api + "/admin/miembros");
  const requests = useAdminRead<AdminRequest[]>(api + "/admin/solicitudes?status=all");
  const proposals = useAdminRead<AdminProposal[]>(api + "/admin/propuestas?status=all");
  const sources = [members, requests, proposals];
  if (sources.some(source => !source.data)) return <ReadState error={sources.find(source => source.error)?.error} reload={() => sources.forEach(source => source.reload())} />;
  const pendingRequests = requests.data!.filter(item => item.status === "PENDING").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const pendingProposals = proposals.data!.filter(item => item.status === "PENDING").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return <>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4 [&_header]:mb-0"><Heading title="Administración" /><Link className={`${quiet} border-[var(--team-primary)]`} href={base + "/admin/invitaciones"}>Invitar jugador</Link></div>
    <KpiStrip className="mb-6 [&_dd]:text-3xl"><KpiItem label="Miembros" value={members.data!.length} /><KpiItem label="Solicitudes pendientes" value={pendingRequests.length} /><KpiItem label="Propuestas pendientes" value={pendingProposals.length} /></KpiStrip>
    <div className="grid gap-4 xl:grid-cols-2"><ReviewPanel title="Solicitudes de obtención" rows={pendingRequests.slice(0, 3).map(item => ({ id: item.id, name: item.user.displayName, detail: item.logro.nombre, createdAt: item.createdAt }))} href={base + "/admin/solicitudes"} action="Revisar solicitudes" primary /><ReviewPanel title="Propuestas de logros" rows={pendingProposals.slice(0, 3).map(item => ({ id: item.id, name: item.user.displayName, detail: item.nombre, createdAt: item.createdAt }))} href={base + "/admin/propuestas"} action="Ver propuestas" /></div>
    <CommunityProposals slug={team.slug} role="TEAM_ADMIN" />
    <CommunityNotices slug={team.slug} />
    <TeamSurface className="mt-4 !p-4"><div className="flex min-w-0 flex-wrap items-center justify-between gap-4"><div className="min-w-0"><h2 className="team-display text-lg font-bold uppercase">Información del equipo</h2><p className="mt-1 text-sm text-[var(--team-muted)]">{team.nombre} · <Link className="underline" href={base + "/admin/jugadores"}>Gestionar miembros</Link></p></div><details className="min-w-0"><summary className="min-h-11 cursor-pointer rounded-md px-3 py-2 text-sm font-semibold">Editar logo</summary><div className="mt-4 w-full max-w-md"><ImageUploader resource={{ kind: "logo", id: String(team.id) }} name={team.nombre} /></div></details></div><SportEditor key={team.id} initial={team.deporte} api={api} refreshIdentity={refreshIdentity} /></TeamSurface>
  </>;
}
function SportEditor({ initial, api, refreshIdentity }: { initial: CatalogItem | null; api: string; refreshIdentity: () => void }) {
  const { sports, error: loadError, retry } = useSports();
  const [current, setCurrent] = useState(initial);
  const [value, setValue] = useState(initial ? String(initial.id) : "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const invalidate = () => { requestRef.current?.abort(); setBlocked(true); setValue(""); setCurrent(null); };
    window.addEventListener("auth-change", invalidate);
    return () => { requestRef.current?.abort(); window.removeEventListener("auth-change", invalidate); };
  }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const deporteId = selectedSport(value, sports);
    if (deporteId === null || saving || blocked) return;
    setSaving(true); setError("");
    const controller = new AbortController(); requestRef.current = controller;
    try {
      const result = await apiFetch<{ deporte: CatalogItem }>(api + "/admin/deporte", { method: "PATCH", signal: controller.signal, body: JSON.stringify({ deporteId }) });
      if (controller.signal.aborted) return;
      setCurrent(result.deporte);
      refreshIdentity();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setBlocked(true); setValue(""); setCurrent(null); }
      setError(cause instanceof Error ? cause.message : "No se pudo guardar el deporte.");
    } finally { setSaving(false); }
  }
  return <form onSubmit={save} className="mt-4 max-w-md border-t border-[var(--team-line)] pt-4">
    <label htmlFor="team-sport" className="text-sm font-semibold">Deporte</label>
    <select id="team-sport" className={field} value={value} onChange={event => setValue(event.target.value)} disabled={!sports || saving || blocked} required>
      <option value="">Selecciona un deporte</option>{sports?.map(sport => <option key={sport.id} value={sport.id}>{sport.nombre}</option>)}
    </select>
    <p className="mt-2 text-sm text-[var(--team-muted)]">Actual: {current?.nombre ?? "Sin definir"}</p>
    {loadError ? <p role="alert" className="mt-2 text-sm">{loadError} <button type="button" className="underline" onClick={retry}>Reintentar</button></p> : !sports ? <p role="status" className="mt-2 text-sm">Cargando deportes…</p> : sports.length === 0 ? <p role="status" className="mt-2 text-sm">No hay deportes disponibles.</p> : null}
    {error ? <p role="alert" className="mt-2 text-sm">{error}</p> : null}
    <button className={`${action} mt-3`} disabled={selectedSport(value, sports) === null || saving || blocked || value === current?.id}>{saving ? "Guardando…" : "Guardar deporte"}</button>
  </form>;
}
function ReviewPanel({ title, rows, href, action, primary = false }: { title: string; rows: { id: number; name: string; detail: string; createdAt: string }[]; href: string; action: string; primary?: boolean }) {
  return <TeamSurface className="min-w-0 !p-5">
    <h2 className="team-display text-xl font-bold uppercase">{title}</h2>
    <div className="mt-4 overflow-x-auto">
      <div className="text-sm">
        <div className="hidden grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_5.25rem] gap-3 border-b border-[var(--team-line)] pb-2 text-xs font-semibold text-[var(--team-muted)] sm:grid"><span>Persona</span><span>Logro</span><span>Fecha</span></div>
        {rows.map(row => <Link key={row.id} href={`${href}/${row.id}`} className="grid min-w-0 grid-cols-1 gap-1 border-b border-[var(--team-line)] py-3 hover:bg-[var(--team-surface-strong)] sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_5.25rem] sm:gap-3"><strong className="min-w-0 break-words">{row.name}</strong><span className="min-w-0 break-words text-[var(--team-muted)]">{row.detail}</span><time className="text-xs text-[var(--team-muted)]" dateTime={row.createdAt}>{date(row.createdAt)}</time></Link>)}
        {!rows.length ? <p className="py-4 text-sm text-[var(--team-muted)]">No hay pendientes.</p> : null}
      </div>
    </div>
    <Link className={`${primary ? "inline-flex min-h-11 items-center rounded-md bg-[var(--team-primary)] px-3 py-2 text-sm font-semibold text-white" : quiet} mt-4`} href={href}>{action}</Link>
  </TeamSurface>
}
