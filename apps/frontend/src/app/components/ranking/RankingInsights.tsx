import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import type { RankingInsights } from "@/types/api"
import styles from "./ranking.module.css"

const colors = ["#fa474b", "#59aaff", "#f5a53d", "#68d5bb"]
const number = new Intl.NumberFormat("es-ES")
const date = (value: string) => new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`))

export function RankingEvolution({ insights = null, weeks = 8, onWeeks, error, onRetry }: { insights?: RankingInsights | null; weeks?: number; onWeeks?: (weeks: number) => void; error?: string; onRetry?: () => void }) {
  const data = insights?.evolution
  const series = data?.series ?? []
  const max = Math.max(1, ...series.flatMap(row => row.points.map(point => point.points)))
  const x = (index: number) => 36 + index * 350 / Math.max(1, weeks - 1)
  const y = (points: number) => 151 - points * 130 / max
  return <section className={`${styles.panel} ${styles.evolution}`} aria-labelledby="ranking-evolution-title">
    <div className={styles.sectionTop}><h2 id="ranking-evolution-title" className={styles.heading}>Evolución del ranking</h2>
      {onWeeks && <select aria-label="Intervalo de evolución" value={weeks} onChange={event => onWeeks(Number(event.target.value))}><option value={4}>Últimas 4 semanas</option><option value={8}>Últimas 8 semanas</option></select>}
    </div>
    {error ? <div className={styles.unavailable} role="alert"><p>{error}</p><button type="button" onClick={onRetry}>Reintentar</button></div>
      : !insights ? <div className={styles.unavailable} role="status"><p>Cargando evolución…</p></div>
      : !data?.available ? <div className={styles.unavailable}><MaterialIcon name="leaderboard" /><p>{data?.reason === "NO_PARTICIPATION" ? "Sin participación en esta temporada" : "Histórico temporal no disponible"}</p></div>
      : !series.length ? <div className={styles.unavailable}><p>Sin jugadores en este período</p></div>
      : <>
        <ul className={styles.legend} data-count={series.length}>{series.map((row, index) => <li key={row.id} data-evolution-player={row.id} data-self={row.isSelf}><i style={{ background: colors[index] }} /><span>{row.isSelf ? `Tú · ${row.displayName}` : row.displayName}</span><strong>{number.format(row.points.at(-1)?.points ?? 0)} pts</strong></li>)}</ul>
        <svg className={styles.chart} viewBox="0 0 410 180" role="img" aria-labelledby="ranking-chart-title ranking-chart-desc">
          <title id="ranking-chart-title">Tu evolución y los tres jugadores más cercanos en puntos</title><desc id="ranking-chart-desc">Evolución semanal; los puntos pueden disminuir por retiradas o correcciones. Valores disponibles en la tabla desplegable.</desc>
          {[0, .5, 1].map(factor => <g key={factor}><line x1={36} x2={386} y1={y(max * factor)} y2={y(max * factor)} stroke="currentColor" opacity=".14" /><text x={29} y={y(max * factor) + 4} textAnchor="end">{number.format(max * factor)}</text></g>)}
          {series.map((row, index) => <g key={row.id}><polyline points={row.points.map((point, i) => `${x(i)},${y(point.points)}`).join(" ")} fill="none" stroke={colors[index]} strokeWidth={row.isSelf ? 3.5 : 2} strokeLinejoin="round" />{row.points.map((point, i) => <circle key={point.week} cx={x(i)} cy={y(point.points)} r={row.isSelf ? 4 : 3} fill={colors[index]}><title>{row.isSelf ? "Tú · " : ""}{row.displayName}: {number.format(point.points)} pts · {date(point.week)}</title></circle>)}</g>)}
          {[0, Math.floor((weeks - 1) / 2), weeks - 1].map(index => <text key={index} x={x(index)} y={173} textAnchor="middle">{date(series[0].points[index].week)}</text>)}
        </svg>
        <details className={styles.chartData}><summary>Consultar valores</summary><div tabIndex={0} role="region" aria-label="Valores de evolución"><table><caption className="sr-only">Puntos al finalizar cada semana; la última muestra es el corte consultado</caption><thead><tr><th>Semana</th>{series.map(row => <th key={row.id}>{row.isSelf ? `Tú · ${row.displayName}` : row.displayName}</th>)}</tr></thead><tbody>{series[0].points.map((point, i) => <tr key={point.week}><th>{date(point.week)}</th>{series.map(row => <td key={row.id}>{number.format(row.points[i].points)}</td>)}</tr>)}</tbody></table></div></details>
      </>}
  </section>
}

export function RankingHighlights({ insights = null, error }: { insights?: RankingInsights | null; error?: string }) {
  const progress = insights?.progress, participation = insights?.participation
  return <div className={styles.highlights}>
    <section className={styles.panel} aria-labelledby="ranking-progress-title"><h2 id="ranking-progress-title" className={styles.heading}>Mayor progreso</h2>
      {!progress ? <p className={styles.muted}>{error ? "No disponible" : "Cargando…"}</p> : !progress.available ? <p className={styles.muted}>Histórico temporal no disponible</p> : !progress.players.length ? <p className={styles.muted}>Sin incremento positivo</p>
        : <div className={styles.highlight}><MaterialIcon name="track_changes" /><div><HighlightNames players={progress.players} /><strong>+{number.format(progress.delta ?? 0)} pts</strong><span>Últimas 4 semanas</span></div></div>}
    </section>
    <section className={styles.panel} aria-labelledby="ranking-streak-title"><h2 id="ranking-streak-title" className={styles.heading}>Mayor constancia</h2>
      {!participation ? <p className={styles.muted}>{error ? "No disponible" : "Cargando…"}</p> : !participation.available ? <p className={styles.muted}>Participación pendiente de activación</p> : !participation.winners.length ? <p className={styles.muted}>Sin semanas de participación todavía</p>
        : <div className={styles.highlight}><MaterialIcon name="local_fire_department" /><div><HighlightNames players={participation.winners} /><strong>{participation.best} {participation.best === 1 ? "semana" : "semanas"}</strong><span>Participación web · global</span></div></div>}
    </section>
  </div>
}

function HighlightNames({ players }: { players: { id: number; displayName: string }[] }) {
  if (players.length === 1) return <p>{players[0].displayName}</p>
  return <details className={styles.tiedNames}><summary>{players.length} jugadores empatados</summary><ul>{players.map(player => <li key={player.id}>{player.displayName}</li>)}</ul></details>
}
