"use client"

import Link from "next/link"
import Image from "next/image"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { TeamLogo } from "@/app/components/team/TeamLogo"
import type { TeamCatalogs } from "@/types/api"
import { useCommunityContext } from "../CommunityContext"
import type { CommunityItem } from "../model"
import styles from "./detail.module.css"

const button = "inline-flex min-h-11 items-center justify-center rounded-md bg-[var(--team-primary)] px-4 py-2 font-semibold text-white disabled:opacity-50"
export default function CommunityDetail() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const { team, selectTeam } = useCommunityContext()
  const slug = team?.team.slug
  const [item, setItem] = useState<CommunityItem | null>(null)
  const [catalogs, setCatalogs] = useState<TeamCatalogs | null>(null)
  const [catalogError, setCatalogError] = useState(false)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [reason, setReason] = useState("")
  const [comment, setComment] = useState("")
  const request = useRef<AbortController | null>(null)
  const pending = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    setCatalogError(false)
    apiFetch<TeamCatalogs>("/api/equipos/catalogos", { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setCatalogs(value) }).catch(() => { if (!controller.signal.aborted) setCatalogError(true) })
    return () => controller.abort()
  }, [catalogRevision])
  useEffect(() => {
    const controller = new AbortController(); setItem(null); setError("")
    const query = slug ? `?team=${encodeURIComponent(slug)}` : ""
    apiFetch<CommunityItem>(`/api/comunidad/${encodeURIComponent(id)}${query}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setItem(value) }).catch(cause => { if (!controller.signal.aborted) { if (cause instanceof ApiError && cause.status === 403 && slug) selectTeam(""); setError(cause instanceof Error ? cause.message : "No se pudo cargar el logro.") } })
    return () => { controller.abort(); request.current?.abort() }
  }, [id, slug, revision, selectTeam])
  async function action(kind: "vote" | "adopt" | "variation" | "report") {
    if (!item || busy || pending.current || (kind !== "vote" && kind !== "report" && !slug)) return
    if (kind === "report" && !reason.trim()) return
    const controller = new AbortController(); request.current = controller; pending.current = true; setBusy(true); setError(""); setNotice("")
    try {
      const tenant = slug ? `/api/equipos/${encodeURIComponent(slug)}/comunidad` : ""
      if (kind === "vote") await apiFetch(`/api/comunidad/${item.id}/positivo`, { method: item.positiveByMe ? "DELETE" : "PUT", signal: controller.signal })
      if (kind === "variation") { const draft = await apiFetch<{ id: string }>(`${tenant}/versiones/${item.versionId}/variacion`, { method: "POST", signal: controller.signal, body: "{}" }); if (!controller.signal.aborted) router.push(`/equipos/${encodeURIComponent(slug!)}/logros/nuevo?borrador=${encodeURIComponent(draft.id)}`); return }
      if (kind === "adopt") {
        if (team?.me.role === "TEAM_ADMIN") { const copy = await apiFetch<{ logroId: number }>(`${tenant}/versiones/${item.versionId}/incorporar`, { method: "POST", signal: controller.signal, body: JSON.stringify({ expectedVersionId: item.versionId }) }); if (!controller.signal.aborted) router.push(`/equipos/${encodeURIComponent(slug!)}/logros/${copy.logroId}`); return }
        await apiFetch(`${tenant}/propuestas`, { method: "POST", signal: controller.signal, body: JSON.stringify({ kind: "ADOPT", versionId: item.versionId }) }); setNotice("Propuesta enviada al equipo.")
      }
      if (kind === "report") { await apiFetch(`/api/comunidad/${item.id}/denuncias`, { method: "POST", signal: controller.signal, body: JSON.stringify({ reason: reason.trim(), ...(comment.trim() ? { comment: comment.trim() } : {}) }) }); setReporting(false); setReason(""); setComment(""); setNotice("Denuncia enviada.") }
      if (!controller.signal.aborted && kind === "vote") setRevision(n => n + 1)
    } catch (cause) { if (!controller.signal.aborted) { if (cause instanceof ApiError && cause.status === 403 && slug) selectTeam(""); setError(cause instanceof Error ? cause.message : "No se pudo completar la acción.") } }
    finally { pending.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  if (!item) return <div>{error ? <p role="alert">{error} <button className="underline" onClick={() => setRevision(n => n + 1)}>Reintentar</button></p> : <p role="status">Cargando logro…</p>}</div>
  const labels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }
  const classification = item.classification.isGeneral ? ["General"] : item.classification.sportIds.map(id => catalogs?.deportes.find(entry => entry.id === id)?.nombre).filter(Boolean)
  const categories = item.classification.categoryIds.map(id => catalogs?.categorias.find(entry => entry.id === id)?.nombre).filter(Boolean)
  return <><Link href={`/comunidad${slug ? `?team=${encodeURIComponent(slug)}` : ""}`} className="inline-flex min-h-11 items-center underline">← Comunidad</Link><div className="mt-4 grid gap-5 xl:grid-cols-[minmax(18rem,1fr)_minmax(18rem,1fr)_minmax(16rem,.8fr)]">
    <AchievementMedia name={item.definition.nombre} src={`/api${item.imageUrl}`} variant="detail" className={styles.media} />
    <div className={styles.definition}><h1 className="team-display">{item.definition.nombre}</h1><p className="mt-2 text-sm">{item.team.nombre} · {item.signature ?? "Anónimo"}</p>{item.variationOf ? <p className="mt-2 text-sm">Variación de {item.variationOf.available && item.variationOf.id ? <Link className="underline" href={`/comunidad/${item.variationOf.id}${slug ? `?team=${encodeURIComponent(slug)}` : ""}`}>{item.variationOf.nombre}</Link> : "Publicación retirada"} · {item.variationOf.team.nombre} · {item.variationOf.signature ?? "Anónimo"}</p> : null}<p className="mt-5 whitespace-pre-wrap">{item.definition.descripcion}</p><div className={styles.classification}>{[...classification, ...categories, item.definition.scope === "SEASONAL" ? "Por temporada" : "Permanente"].map((value, index) => <span key={index}>{value}</span>)}</div>{catalogError ? <p role="alert" className="mt-2">No se pudo cargar la clasificación. <button className="underline" onClick={() => setCatalogRevision(n => n + 1)}>Reintentar</button></p> : null}{item.definition.kind === "PROGRESSIVE" ? <p className="mt-2">Objetivo: {item.definition.targetValue}</p> : null}<h2 className="mt-6 text-lg font-bold">Criterios</h2><ol className={styles.criteria}>{item.definition.criterios.map((criterion, index) => <li key={index}><span>{index + 1}</span><p>{criterion}</p></li>)}</ol>{item.definition.kind === "LEVELLED" ? <table className={styles.levels}><thead><tr><th>Nivel</th><th>Meta</th><th>Puntos totales</th></tr></thead><tbody>{item.definition.levels?.map(level => <tr key={level.level}><td><span className={styles[level.level]} aria-hidden="true" />{labels[level.level]}</td><td>{level.targetValue}</td><td>{level.totalPoints}</td></tr>)}</tbody></table> : <p className="mt-4">{item.definition.puntos} puntos</p>}</div>
    <div className={styles.actions}><h2 className="text-xl font-bold">Equipo de origen</h2><div className={styles.originIdentity}><TeamLogo slug={item.team.slug} className={styles.originLogo} /><span>{item.team.nombre}</span></div><div className={styles.metrics}><button type="button" aria-pressed={item.positiveByMe} aria-label={`${item.positiveByMe ? "Quitar positivo" : "Dar positivo"}: ${item.positiveCount} positivos`} disabled={busy} onClick={() => action("vote")}><svg aria-hidden="true" viewBox="0 0 24 24" fill={item.positiveByMe ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" /></svg>{item.positiveCount} positivos</button><span><MaterialIcon name="groups" />{item.adoptionCount} equipos</span></div><div className="mt-4 grid gap-3">{item.ownCopy && slug ? <Link className={button} href={`/equipos/${encodeURIComponent(slug)}/logros/${item.ownCopy.logroId}`}>Ver logro</Link> : <button className={button} disabled={!team || busy} onClick={() => action("adopt")}>{team?.me.role === "PLAYER" ? "Proponer incorporación" : "Incorporar a mi equipo"}</button>}<button className="min-h-11 rounded-md border border-[var(--team-line)] px-4 disabled:opacity-50" disabled={!team || busy} onClick={() => action("variation")}>Crear variación</button><button className="min-h-11 underline" onClick={() => setReporting(value => !value)}>Denunciar</button></div></div>
  </div>{reporting ? <form className="mt-5 max-w-xl space-y-3" onSubmit={event => { event.preventDefault(); void action("report") }}><label className="block">Motivo<input className="mt-2 min-h-11 w-full rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3" maxLength={120} value={reason} onChange={event => setReason(event.target.value)} required /></label><label className="block">Comentario (opcional)<textarea className="mt-2 min-h-24 w-full rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] p-3" maxLength={1000} value={comment} onChange={event => setComment(event.target.value)} /></label><button className={button} disabled={busy || !reason.trim()}>Enviar denuncia</button></form> : null}{error ? <p role="alert" className="mt-4">{error}</p> : null}{notice ? <p role="status" className="mt-4">{notice}</p> : null}<div className={styles.detailBanner}><Image src="/images/community/library-close-20261112/library-detail-banner.webp" alt="" aria-hidden width={1920} height={360} sizes="(max-width: 767px) 100vw, 1200px" /></div></>
}
