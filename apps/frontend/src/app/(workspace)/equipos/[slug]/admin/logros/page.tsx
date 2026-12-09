"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { KpiItem, KpiStrip, TeamSurface, TeamStatus } from "@/app/components/team/TeamPrimitives";
import { AdminAchievementControls } from "@/app/components/logros/AdminAchievementControls";
import { ImageUploader } from "@/app/components/media/ImageUploader";
import { AchievementMedia } from "@/app/components/team/AchievementMedia";
import type { CatalogAchievement, VisibleAchievement } from "@/types/api";
import { action, EmptyRows, field, Heading, quiet, ReadState, useAdminPaths, useAdminRead } from "../AdminUI";

export default function AchievementsPage() {
  const {
    base,
    api,
    slug
  } = useAdminPaths();

  const {
    data,
    error,
    reload
  } = useAdminRead<CatalogAchievement[]>(api + "/logros");

  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [kind, setKind] = useState("all");
  const [retiring, setRetiring] = useState(false);
  const [retireError, setRetireError] = useState("");
  const retireRequest = useRef<AbortController | null>(null);
  const retirePending = useRef(false);
  useEffect(() => {
    const invalidate = () => { retireRequest.current?.abort(); setSelected(null); setRetireError(""); setRetiring(false); };
    window.addEventListener("auth-change", invalidate);
    return () => { retireRequest.current?.abort(); window.removeEventListener("auth-change", invalidate); };
  }, [slug]);

  async function retire(item: VisibleAchievement) {
    if (retirePending.current || !window.confirm(`¿Retirar «${item.nombre}» del catálogo? Se conservará su historial.`)) return;
    const controller = new AbortController(); retireRequest.current = controller; retirePending.current = true;
    setRetiring(true); setRetireError("");
    try {
      await apiFetch(`${api}/logros/${item.id}/retirar`, { method: "POST", signal: controller.signal });
      if (!controller.signal.aborted) { setSelected(null); reload(); }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { setSelected(null); reload(); }
        setRetireError(cause instanceof Error ? cause.message : "No se pudo retirar el logro.");
      }
    } finally { retirePending.current = false; if (!controller.signal.aborted) setRetiring(false); }
  }

  if (!data)
    return <ReadState error={error} reload={reload} />;

  const visible = data.filter((r): r is VisibleAchievement => !r.isHidden);

  const rows = visible.filter(
    r => (kind === "all" || r.kind === kind) && (r.nombre + " " + (r.descripcion ?? "")).toLocaleLowerCase("es").includes(search.toLocaleLowerCase("es"))
  );

  const achievement = visible.find(r => r.id === selected);

  return (
    <>
      <Heading title="Gestión de logros" />
      <KpiStrip className="[&_dd]:text-3xl mb-5">
        <KpiItem label="Logros en catálogo" value={visible.length} />
        <KpiItem
          label="Categorías"
          value={new Set(visible.flatMap(r => r.categoria ? [r.categoria] : [])).size} />
        <KpiItem label="Progresivos" value={visible.filter(r => r.kind === "PROGRESSIVE").length} />
        <KpiItem label="Secretos" value={visible.filter(r => r.isSecret).length} />
      </KpiStrip>
      <div className="mb-4 flex flex-wrap gap-3">
        <Link className={action} href={base + "/logros/nuevo"}>Crear nuevo logro</Link>
        <Link className={quiet} href={base + "/admin/propuestas"}>Revisar propuestas</Link>
      </div>
      {retireError ? <p role="alert" className="mb-4 text-sm text-[var(--lb-color-danger)]">{retireError}</p> : null}
      <div className="grid items-start gap-5 grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_340px]">
        <TeamSurface className="min-w-0">
          <div className="mb-5 grid gap-3 sm:grid-cols-[1fr_180px]">
            <label className="text-sm">Buscar logro
                            <input
                className={field}
                type="search"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Nombre o descripción" />
            </label>
            <label className="text-sm">Tipo
                            <select className={field} value={kind} onChange={e => setKind(e.target.value)}>
                <option value="all">Todos los tipos</option>
                <option value="STANDARD">Estándar</option>
                <option value="PROGRESSIVE">Progresivo</option>
                <option value="LEVELLED">Por niveles</option>
              </select>
            </label>
          </div>
          <div className="relative min-w-0 overflow-x-auto">
            <table className="w-full text-left text-sm [&_td]:break-words">
              <thead className="border-b border-[var(--team-line)] text-[var(--team-muted)]">
                <tr>{["Logro", "Puntos", "Condiciones", "Acciones"].map(h => <th className="p-3" key={h} scope="col">{h}</th>)}</tr>
              </thead>
              <tbody>{rows.map(r => <tr key={r.id} className="border-b border-[var(--team-line)]">
                  <td className="min-w-40 max-w-72 p-3">
                    <div className="float-left mr-3 w-12"><AchievementMedia name={r.nombre} src={`${api}/logros/${r.id}/imagen?size=320`} variant="square" /></div>
                    <Link className="font-semibold hover:underline" href={base + "/logros/" + r.id}>{r.nombre}</Link>
                    <p className="mt-1 text-xs text-[var(--team-muted)]">{r.categoria || "Sin categoría"}</p>
                  </td>
                  <td className="p-3">{r.kind === "LEVELLED" ? "Hasta " : ""}{r.puntos}</td>
                  <td className="p-3">
                    <p>{r.kind === "PROGRESSIVE" ? "Progresivo · " + r.targetValue : r.kind === "LEVELLED" ? "Por niveles" : "Estándar"}</p>
                    <p className="mt-1 text-xs text-[var(--team-muted)]">{r.scope === "SEASONAL" ? "Por temporada" : "Permanente"}</p>
                    {r.isSecret ? <TeamStatus className="mt-2">Secreto{r.isRevealed ? " revelado" : ""}</TeamStatus> : null}
                  </td>
                  <td className="p-3">
                    <button className={quiet} onClick={() => setSelected(r.id)} aria-pressed={selected === r.id}>Gestionar
                                            <span className="sr-only"> {r.nombre}</span>
                    </button>
                  </td>
                </tr>)}</tbody>
            </table>
          </div>
          {!rows.length ? <EmptyRows /> : null}
        </TeamSurface>
        <div className="min-w-0 [&_select]:min-w-0 [&_select]:max-w-full">{achievement ? <>
            <h2 className="team-display mb-3 text-2xl font-bold">{achievement.nombre}</h2>
            <button type="button" className={`${quiet} mb-4`} disabled={retiring} onClick={() => void retire(achievement)}>{retiring ? "Retirando…" : "Retirar del catálogo"}</button>
            <TeamSurface className="mb-4"><ImageUploader key={achievement.id} resource={{ kind: "logros", id: String(achievement.id) }} name={achievement.nombre} /></TeamSurface>
            <AdminAchievementControls key={achievement.id} achievement={achievement} slug={slug} onUpdate={reload} />
          </> : <TeamSurface>
            <h2 className="team-display text-2xl font-bold">Asignación y progreso</h2>
            <p className="mt-4 text-sm leading-6 text-[var(--team-muted)]">Selecciona «Gestionar» en un logro para elegir un miembro, concederlo o actualizar su contador. Los progresivos requieren alcanzar el objetivo.</p>
          </TeamSurface>}</div>
      </div>
    </>
  );
}
