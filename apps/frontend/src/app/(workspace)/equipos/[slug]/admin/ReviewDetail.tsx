"use client";
import Link from "next/link";
import { PlayerAvatar } from "@/app/components/team/PlayerAvatar";
import { AchievementMedia } from "@/app/components/team/AchievementMedia";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { TeamSurface } from "@/app/components/team/TeamPrimitives";
import type { AchievementProgress } from "@/types/api";
import { useResourceMedia } from "@/app/components/media/MediaProvider";
import { mediaStatus } from "@/lib/media";
import { LevelsEditor, levelLabels } from "../logros/nuevo/LevelFields";
import { emptyLevels, parseLevels, sourceForm } from "../logros/nuevo/formModel";
import { PublicationDialog } from "@/app/components/logros/PublicationDialog";

import {
  action,
  date,
  field,
  Heading,
  quiet,
  ReadState,
  Status,
  useAdminPaths,
  useAdminRead,
  type AdminProposal,
  type AdminRequest,
} from "./AdminUI";

type RequestDetail = AdminRequest & {
  progress: AchievementProgress | null;
  season: {
    id: number;
    name: string;
    status: "PLANNED" | "ACTIVE" | "CLOSED";
  } | null;
};

export default function ReviewDetail({ proposal = false }: { proposal?: boolean }) {
  const { id, slug } = useParams<{ id: string; slug: string }>();
  return <ReviewDetailContent key={slug + ":" + (proposal ? "proposal:" : "request:") + id} id={id} proposal={proposal} />;
}

function ReviewDetailContent({ id, proposal }: { id: string; proposal: boolean }) {
  const { base, api, slug } = useAdminPaths();
  const kind = proposal ? "propuestas" : "solicitudes";
  const endpoint = api + "/admin/" + kind + "/" + encodeURIComponent(id);

  const {
    data,
    error,
    reload
  } = useAdminRead<AdminProposal | RequestDetail>(endpoint);

  const [reason, setReason] = useState("");
  const [points, setPoints] = useState("");
  const [category, setCategory] = useState("");
  const [definition, setDefinition] = useState("STANDARD");
  const [target, setTarget] = useState("");
  const [scope, setScope] = useState("PERMANENT");
  const [secret, setSecret] = useState(false);
  const [levels, setLevels] = useState(emptyLevels);
  const [grantLevel, setGrantLevel] = useState("");
  const [shareId, setShareId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const pending = useRef(false);
  const initialized = useRef<number | null>(null);
  const item = data && "nombre" in data ? data : null;
  const request = data && "seasonId" in data ? data : null;
  const media = useResourceMedia(proposal && data && data.status !== "CANCELED" ? { kind: "propuestas", id } : null);
  useEffect(() => {
    if (!item?.sourceConfiguration || initialized.current === item.id) return;
    const source = sourceForm(item.sourceConfiguration);
    setPoints(source.points); setDefinition(source.kind); setScope(source.scope); setTarget(source.target);
    setLevels(source.levels);
    initialized.current = item.id;
  }, [item]);
  const validPoints = points.trim() !== "" && Number.isInteger(Number(points)) && Number(points) >= 0 && Number(points) <= 2147483647;
  const parsedLevels = parseLevels(levels);
  const validTarget = definition === "STANDARD" || (definition === "LEVELLED" ? !!parsedLevels : target.trim() !== "" && Number.isInteger(Number(target)) && Number(target) > 0 && Number(target) <= 2147483647);
  const chosenLevel = request?.progress?.levels?.find(item => item.level === grantLevel);
  const order = ["BRONZE", "SILVER", "GOLD", "PLATINUM"];
  const eligible = proposal ? !(item?.hasCommunitySource && !item.sourceConfiguration) && !item?.moderatedFields?.length && (definition === "LEVELLED" ? !!parsedLevels : validPoints) && validTarget && !!media.entry?.state?.imageReady && !media.entry.state.busy && !media.entry.error : request?.logro.kind === "LEVELLED" ? !!chosenLevel && !!request.progress && request.progress.currentValue >= chosenLevel.targetValue && order.indexOf(chosenLevel.level) > order.indexOf(request.progress.level ?? "") : request?.logro.kind !== "PROGRESSIVE" || request?.progress?.status === "ELIGIBLE";

  async function resolve(accept: boolean) {
    if (pending.current || data?.status !== "PENDING" || (accept ? !eligible : !reason.trim()))
      return;

    pending.current = true;
    setBusy(true);
    setFailure("");
    setNotice("");

    try {
      if (accept && proposal) {
        const state = await media.refresh();
        if (!state?.imageReady || state.busy) throw new Error("La imagen debe estar lista y sin cambios activos antes de aprobar.");
      }
      const result = await apiFetch<{ logroId?: number | null }>(endpoint + (accept ? "/aceptar" : "/rechazar"), {
        method: "POST",

        body: JSON.stringify(accept ? proposal ? {
          puntos: definition === "LEVELLED" ? parsedLevels![3].totalPoints : Number(points),

          ...(category.trim() ? {
            categoria: category.trim()
          } : {}),

          kind: definition,
          scope,
          isSecret: secret,

          ...(definition === "LEVELLED" ? { levels: parsedLevels, targetValue: null } : definition === "PROGRESSIVE" ? {
            targetValue: Number(target)
          } : {})
        } : request?.logro.kind === "LEVELLED" ? { level: grantLevel } : {} : {
          reason: reason.trim()
        })
      });

      setNotice(
        accept ? proposal ? "Propuesta añadida al catálogo. No se ha concedido el logro ni se han sumado puntos." : "Solicitud aprobada y logro concedido." : "Rechazo guardado con su motivo."
      );
      if (accept && proposal && result.logroId) setShareId(result.logroId);
      else reload();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "No se pudo guardar la resolución.");
      reload();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!data) return (
    <>
      <ReadState error={error} reload={reload} />
      {failure ? <p role="alert">{failure}</p> : null}
    </>
  );

  const name = item?.nombre ?? request!.logro.nombre;
  const description = item?.descripcion ?? request!.logro.descripcion;
  const criteria = item?.criterios ?? request!.logro.criterios;
  const Content = proposal ? TeamSurface : "div";
  const ContentSection = proposal ? "section" : TeamSurface;

  return (
    <>
      {shareId ? <PublicationDialog slug={slug} logroId={shareId} role="TEAM_ADMIN" secret={secret} onClose={() => { setShareId(null); reload() }} /> : null}
      <Link className={quiet + " mb-5"} href={base + "/admin/" + kind}>← Volver a {kind}</Link>
      <Heading
        title={proposal ? "Propuesta de nuevo logro" : "Detalle de solicitud de obtención"}>{!proposal && data.status === "PENDING" ? "Comprueba los criterios antes de conceder el logro al jugador." : undefined}</Heading>
      {notice ? <p role="status" className="mb-5 rounded-md border border-[var(--team-line)] p-4">{notice}</p> : null}
      {failure ? <p role="alert" className="mb-5 break-words text-[var(--lb-color-danger)]">{failure}</p> : null}
      <div className={`grid items-start gap-5 ${proposal ? "xl:grid-cols-[minmax(0,56fr)_minmax(0,44fr)]" : "xl:grid-cols-[minmax(0,1fr)_360px]"}`}>
        <Content className={`min-w-0 break-words ${proposal ? "space-y-6" : "space-y-4"}`}>
          <ContentSection className="min-w-0">

            <h2 className="team-display break-words text-2xl font-bold">{name}</h2>
            <div className="mt-4 grid items-start gap-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
              <Status status={data.status} proposal={proposal} />
              <div className="flex min-w-0 items-center gap-3">
                <PlayerAvatar userId={data.user.historical ? undefined : data.user.id} name={data.user.displayName} size={proposal ? "table" : "session"} className="shrink-0" />
                <div className="min-w-0">
                  {!proposal ? <h3 className="text-xs text-[var(--team-muted)]">Jugador solicitante</h3> : null}
                  <p className="mt-1 text-sm font-semibold">{data.user.displayName}</p>
                </div>
              </div>
              <p className="text-sm text-[var(--team-muted)]">#{data.id}{" · "}{date(data.createdAt)}</p>
            </div>
          </ContentSection>
          <ContentSection className={proposal ? "min-w-0 border-t border-[var(--team-line)] pt-5" : "min-w-0"}>
            {request ? <div className="float-left mb-3 mr-4 w-24 sm:w-32"><AchievementMedia name={name} src={`${api}/logros/${request.logro.id}/imagen?size=320`} variant="detail" /></div> : null}
            <h2 className="team-display text-xl font-bold">{request ? "Logro solicitado" : "Descripción"}</h2>
            <p className="mt-3 break-words whitespace-pre-wrap text-sm leading-6 text-[var(--team-muted)]">{description || "Sin descripción."}</p>
            {request ? <div className="clear-both" /> : null}
          </ContentSection>
          <ContentSection className={proposal ? "min-w-0 border-t border-[var(--team-line)] pt-5" : "min-w-0"}>
            <h2 className="team-display text-xl font-bold">Criterios de obtención</h2>
            <ol className="mt-4 list-decimal break-words space-y-3 pl-5 text-sm leading-6">{criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
            {!criteria.length ? <p className="mt-3 text-sm">No hay criterios definidos.</p> : null}
          </ContentSection>
          {proposal && data.status !== "CANCELED" ? <section className="min-w-0 border-t border-[var(--team-line)] pt-5">
            <p role="status" className="mb-3 text-sm">{mediaStatus(media.entry?.state)}</p>
            <div className="w-48 max-w-full"><AchievementMedia name={name} src={media.entry?.state?.imageReady ? `${api}/propuestas/${id}/imagen?v=${encodeURIComponent(media.entry.state.imageVersion ?? "ready")}` : undefined} variant="square" /></div>
            {media.entry?.error ? <p role="alert" className="mt-2 text-sm text-[var(--lb-color-danger)]">{media.entry.error}<button type="button" className="ml-2 min-h-11 underline" onClick={() => void media.refresh()}>Reintentar</button></p> : null}
            {item?.imageRepairAllowed && !media.entry?.state?.imageReady ? <p className="mt-2 text-sm text-[var(--team-muted)]">Propuesta antigua pendiente de imagen del autor.</p> : null}
          </section> : null}
          {request ? <TeamSurface className="min-w-0">
            <h2 className="team-display text-xl font-bold">Contexto de la solicitud</h2>
            <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-sm text-[var(--team-muted)]">Ámbito</dt>
                <dd>{request.season ? request.season.name : request.seasonId !== null ? "Temporada #" + request.seasonId : "Permanente"}</dd>
              </div>
              <div>
                <dt className="text-sm text-[var(--team-muted)]">Puntos</dt>
                <dd>{request.logro.puntos}</dd>
              </div>
              <div>
                <dt className="text-sm text-[var(--team-muted)]">Tipo</dt>
                <dd>{request.logro.kind === "PROGRESSIVE" ? "Progresivo" : request.logro.kind === "LEVELLED" ? "Por niveles" : "Estándar"}</dd>
              </div>
              {request.logro.kind === "PROGRESSIVE" ? <div>
                <dt className="text-sm text-[var(--team-muted)]">Progreso en el contexto original</dt>
                <dd>{request.progress ? request.progress.currentValue + " / " + request.progress.targetValue : "No disponible"}</dd>
                {data.status === "PENDING" ? <p className="mt-2 text-sm text-[var(--team-muted)]">{request.progress?.status === "AWARDED" ? "Ya concedido; el contador está cerrado." : request.progress?.status === "ELIGIBLE" ? "Objetivo alcanzado." : "El objetivo debe estar alcanzado antes de aprobar."}</p> : null}
              </div> : null}
            </dl>
            <Link className={quiet + " mt-5"} href={base + "/logros/" + request.logro.id}>Ver logro en el catálogo →</Link>
          </TeamSurface> : null}
          {item?.logro ? <TeamSurface className="min-w-0">
            <h2 className="team-display text-xl font-bold">Añadida al catálogo</h2>
            <Link className={quiet} href={base + "/logros/" + item.logro.id}>Ver logro →</Link>
          </TeamSurface> : null}
        </Content>
        <div className="min-w-0 space-y-4 break-words">
          <TeamSurface className="min-w-0">
            <h2 className="team-display text-xl font-bold">{data.status === "PENDING" ? proposal ? "Incorporación al catálogo" : "Resolver solicitud" : data.status === "CANCELED" ? "Cancelación" : "Resolución"}</h2>
            {data.status === "PENDING" ? <>
              {item?.moderatedFields?.length ? <p role="status" className="mt-3">Esta propuesta contiene texto retirado y no se puede aprobar.</p> : null}
              {item?.hasCommunitySource && !item.sourceConfiguration ? <p role="alert" className="mt-3">No está disponible la configuración de origen. <button type="button" className="underline" onClick={reload}>Recargar</button></p> : null}
              <fieldset disabled={busy} className="mt-4 space-y-4">
                {proposal ? <div className="grid gap-4 sm:grid-cols-2">
                  {definition !== "LEVELLED" ? <label className="block text-sm">Puntos
                                        <input
                      className={field}
                      type="number"
                      min="0"
                      max="2147483647"
                      step="1"
                      value={points}
                      onChange={e => setPoints(e.target.value)} />
                  </label> : null}
                  <label className="block text-sm">Categoría (opcional)
                                        <input
                      className={field}
                      maxLength={80}
                      value={category}
                      onChange={e => setCategory(e.target.value)} />
                  </label>
                  <label className="block text-sm">Tipo
                                        <select className={field} value={definition} onChange={e => setDefinition(e.target.value)}>
                      <option value="STANDARD">Estándar</option>
                      <option value="PROGRESSIVE">Progresivo</option>
                      <option value="LEVELLED">Por niveles</option>
                    </select>
                  </label>
                  {definition === "LEVELLED" ? <div className="sm:col-span-2"><LevelsEditor levels={levels} onChange={setLevels} /></div> : null}
                  {definition === "PROGRESSIVE" ? <label className="block text-sm">Objetivo obligatorio
                                        <input
                      className={field}
                      type="number"
                      min="1"
                      max="2147483647"
                      step="1"
                      value={target}
                      onChange={e => setTarget(e.target.value)} />
                  </label> : null}
                  <label className="block text-sm">Alcance
                                        <select className={field} value={scope} onChange={e => setScope(e.target.value)}>
                      <option value="PERMANENT">Permanente</option>
                      <option value="SEASONAL">Por temporada</option>
                    </select>
                  </label>
                  <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
                    <input type="checkbox" checked={secret} onChange={e => setSecret(e.target.checked)} />Logro secreto
                                      </label>
                </div> : null}
                {!proposal && request?.logro.kind === "LEVELLED" ? <label className="block text-sm">Nivel a conceder<select className={field} value={grantLevel} onChange={e => setGrantLevel(e.target.value)}><option value="">Selecciona un nivel alcanzado</option>{request.progress?.levels?.map(level => <option key={level.level} value={level.level} disabled={!request.progress || level.targetValue > request.progress.currentValue || order.indexOf(level.level) <= order.indexOf(request.progress.level ?? "")}>{levelLabels[level.level]} · meta {level.targetValue}</option>)}</select></label> : null}
                {!proposal ? <button className={action + " w-full"} disabled={busy || !eligible} onClick={() => resolve(true)}>{busy ? "Guardando…" : "Aprobar y otorgar logro"}</button> : null}
                <label className={`block text-sm ${proposal ? "border-t border-[var(--team-line)] pt-5" : ""}`}>Motivo del rechazo{proposal ? "" : " (obligatorio al rechazar)"}
                                    <textarea
                    className={field + " min-h-28"}
                    maxLength={500}
                    value={reason}
                    onChange={e => setReason(e.target.value)} />
                  <span className="mt-1 block text-right text-xs text-[var(--team-muted)]">{reason.length}/500</span>
                </label>
                <div className={proposal ? "grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}>
                {proposal ? <button className={action + " w-full"} disabled={busy || !eligible} onClick={() => resolve(true)}>{busy ? "Guardando…" : "Aprobar e incorporar"}</button> : null}
                <button
                  className={quiet + " w-full text-[var(--lb-color-danger)]"}
                  disabled={busy || !reason.trim()}
                  onClick={() => resolve(false)}>{proposal ? "Rechazar" : "Rechazar solicitud"}</button>
                </div>
              </fieldset>
              {!proposal ? <p className="mt-4 text-xs leading-5 text-[var(--team-muted)]">La concesión se realiza en el contexto original de esta solicitud.</p> : null}
            </> : <div className="mt-4 space-y-3">
              <Status status={data.status} proposal={proposal} />
              {data.status === "CANCELED" ? <p className="text-sm">Se canceló al eliminar al jugador del equipo.</p> : null}
              {data.reviewedAt ? <p className="text-sm">{data.status === "CANCELED" ? "Cancelada" : "Revisada"} el {date(data.reviewedAt)}</p> : null}
              {data.rejectionReason ? <p className="break-words whitespace-pre-wrap text-sm leading-6">{data.rejectionReason}</p> : null}
            </div>}
          </TeamSurface>
          {!proposal && data.status === "PENDING" ? <TeamSurface className="min-w-0">
            <h2 className="team-display text-xl font-bold">Revisa con criterio</h2>
            <p className="mt-3 text-sm leading-6 text-[var(--team-muted)]">La decisión debe basarse en condiciones claras y comprobables. El motivo de rechazo se conserva en el historial del jugador.</p>
          </TeamSurface> : null}
        </div>
      </div>
    </>
  );
}
