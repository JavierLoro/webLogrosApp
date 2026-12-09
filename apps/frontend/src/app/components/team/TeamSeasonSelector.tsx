"use client"
import Link from "next/link"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { useTeamSeason } from "./TeamSeasonProvider"
import styles from "../ranking/ranking.module.css"

export function TeamSeasonSelector() {
  const { selected, seasons, error, select, retry } = useTeamSeason()
  const active = seasons?.find(row => row.status === "ACTIVE")
  return <div className={styles.toolbar}>
    <div className={styles.season}><MaterialIcon name="calendar_today" /><label htmlFor="team-season" className="sr-only">Temporada</label>
      <select id="team-season" value={selected} onChange={event => select(event.target.value)}>
        <option value="current">{active ? `${active.name} · Actual` : seasons ? "Permanentes" : "Actual"}</option>
        {selected !== "current" && seasons && !seasons.some(row => String(row.id) === selected && row.status !== "PLANNED") && <option value={selected} disabled>Temporada no disponible</option>}
        {seasons?.filter(row => row.status !== "PLANNED").map(row => <option key={row.id} value={row.id}>{row.name} · {row.status === "ACTIVE" ? "Activa" : "Cerrada"}</option>)}
      </select>
    </div>
    {!seasons && !error && <p role="status" className="text-sm">Cargando temporadas…</p>}
    {error && <div role="alert" className={styles.seasonError}><span>{error.message}</span>{error.status === 401 ? <Link href="/login">Iniciar sesión</Link> : <button type="button" onClick={retry}>Reintentar temporadas</button>}</div>}
  </div>
}
