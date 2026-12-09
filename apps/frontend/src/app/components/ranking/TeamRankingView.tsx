import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { PlayerAvatar } from "@/app/components/team/PlayerAvatar"
import MaterialIcon, { type MaterialIconName } from "@/app/components/ui/icons/MaterialIcon"
import type { RankingPlayer, DashboardTotals, TeamRanking, RankingInsights, RankingActivityItem } from "@/types/api"
import { RankingEvolution, RankingHighlights } from "./RankingInsights"
import styles from "./ranking.module.css"

const numberFormatter = new Intl.NumberFormat("es-ES")
const decimalFormatter = new Intl.NumberFormat("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const dateFormatter = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Madrid" })

export function TeamRankingView({ ranking, slug, insights = null, insightError, weeks = 8, onWeeks, onRetry, onActivity }: { ranking: TeamRanking; slug: string; insights?: RankingInsights | null; insightError?: string; weeks?: number; onWeeks?: (weeks: number) => void; onRetry?: () => void; onActivity?: () => void }) {

  return (
    <div className={styles.layout} data-ranking-layout="61-39">
      <div className={styles.column}>
      {ranking.players.length ? <RankingPodium players={ranking.players.slice(0, 3)} /> : (
        <section className={`${styles.panel} ${styles.empty}`}>
          <MaterialIcon name="leaderboard" />
          <h2 className={styles.heading}>Todavía no hay miembros en el ranking</h2>
        </section>
      )}
      {ranking.players.length > 0 && <RankingTable players={ranking.players} slug={slug} participation={insights?.participation} />}
      <section className={`${styles.panel} ${styles.latest}`} aria-labelledby="ranking-latest-title"><div className={styles.sectionTop}><h2 id="ranking-latest-title" className={styles.heading}>Últimos logros del equipo</h2>{!!insights?.activity.total && <button type="button" onClick={onActivity}>Ver toda la actividad</button>}</div>
        {!insights ? <p className={styles.muted}>{insightError ? "No se pudo cargar la actividad." : "Cargando actividad…"}</p> : <RankingActivityItems items={insights.activity.items} slug={slug} />}
      </section>
      </div>
      <div className={styles.column}>
      <RankingStats totals={ranking.totals} />
      <div className={styles.insights}>
        <RankingEvolution insights={insights} error={insightError} weeks={weeks} onWeeks={onWeeks} onRetry={onRetry} />
        <RankingHighlights insights={insights} error={insightError} />
      </div>
      <div className={styles.banner} aria-hidden="true" data-ranking-banner="true" />
      </div>
    </div>
  )
}

function RankingPodium({ players }: { players: RankingPlayer[] }) {
  return (
    <section className={styles.podium} aria-labelledby="ranking-podium-title">
      <h2 id="ranking-podium-title" className="sr-only">Podio del equipo</h2>
      <ol aria-label="Primeras posiciones del ranking" data-three={players.length === 3}>
        {players.map(player => (
          <li key={player.id} className={styles.podiumPlayer} data-ranking-position={player.position}>
            <span className={styles.podiumPosition}><span className="sr-only">Posición </span>{player.position}</span>
            <PlayerAvatar userId={player.historical ? undefined : player.id} name={player.displayName} size="identity" className={styles.podiumAvatar} />
            <div className={styles.podiumIdentity}>
              <p className={styles.podiumName} title={player.displayName}>{player.displayName}</p>
              <p className={styles.podiumPoints}>{numberFormatter.format(player.puntos)} <span>pts</span></p>
              <p className={styles.podiumCount}><MaterialIcon name="emoji_events" />{numberFormatter.format(player.logrosCount)} {player.logrosCount === 1 ? "logro" : "logros"}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function RankingStats({ totals }: { totals: DashboardTotals }) {
  const average = totals.members > 0 ? totals.awards / totals.members : 0
  const participation = totals.members > 0 ? Math.round((totals.participants / totals.members) * 100) : 0
  const stats: { label: string; value: string; icon: MaterialIconName }[] = [
    { label: "Jugadores", value: numberFormatter.format(totals.members), icon: "groups" },
    { label: "Logros del equipo", value: numberFormatter.format(totals.catalog), icon: "emoji_events" },
    { label: "Puntos acumulados", value: numberFormatter.format(totals.points), icon: "sports_score" },
    { label: "Logros por jugador", value: decimalFormatter.format(average), icon: "leaderboard" },
    { label: "Logros distintos conseguidos", value: numberFormatter.format(totals.uniqueEarned), icon: "star" },
    { label: "Participación", value: `${participation}%`, icon: "groups" },
  ]
  return (
    <section className={`${styles.panel} ${styles.stats}`} aria-labelledby="ranking-stats-title">
      <h2 id="ranking-stats-title" className={styles.heading}>Estadísticas generales</h2>
      <dl>
        {stats.map(stat => (
          <div key={stat.label}>
            <MaterialIcon name={stat.icon} />
            <dt>{stat.label}</dt>
            <dd>{stat.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function RankingTable({ players, slug, participation }: { players: RankingPlayer[]; slug: string; participation?: RankingInsights["participation"] }) {
  const streaks = new Map((participation?.players ?? []).map(row => [row.id, row.current]))
  return (
    <section className={`${styles.panel} ${styles.tablePanel}`} aria-labelledby="ranking-table-title">
      <h2 id="ranking-table-title" className="sr-only">Clasificación completa</h2>
      <div className={styles.tableScroll} role="region" aria-label="Clasificación completa, desplazable" tabIndex={0}>
        <table className={styles.table}>
          <caption className="sr-only">Ranking completo de {players.length} miembros. Participación: semanas consecutivas consultando logros, enviando propuestas o reclamaciones; global del equipo, sin puntos.</caption>
          <colgroup><col className={styles.positionColumn} /><col className={styles.playerColumn} /><col className={styles.pointsColumn} /><col className={styles.countColumn} /><col /><col className={styles.streakColumn} /></colgroup>
          <thead><tr>
            <th scope="col">#</th><th scope="col">Jugador</th><th scope="col">Puntos</th><th scope="col">Logros</th><th scope="col">Último logro</th><th scope="col" title="Racha de participación web, global del equipo">Participación</th>
          </tr></thead>
          <tbody>
            {players.map(player => {
              const streak = participation?.available ? streaks.get(player.id) : undefined
              return (
              <tr key={player.id} data-ranking-row={player.position}>
                <td><span className={styles.position} data-rank={player.position}>{player.position}</span></td>
                <th scope="row"><span className={styles.member}>
                  <PlayerAvatar userId={player.historical ? undefined : player.id} name={player.displayName} size="table" />
                  <span className={styles.memberName} title={player.displayName}>{player.displayName}</span>
                  {player.historical && <span className="sr-only">Histórico</span>}
                </span></th>
                <td className={styles.points}>{numberFormatter.format(player.puntos)}</td>
                <td className={styles.count}>{numberFormatter.format(player.logrosCount)}</td>
                <td>{player.ultimoLogro ? <span className={styles.latestCell}>
                  <AchievementMedia name={player.ultimoLogro.nombre} src={`/api/equipos/${encodeURIComponent(slug)}/logros/${player.ultimoLogro.id}/imagen?size=320`} variant="square" />
                  <span title={`${player.ultimoLogro.nombre} · ${formatDate(player.ultimoLogro.fecha)}`}>{player.ultimoLogro.nombre}</span>
                </span> : <span className={styles.muted}>Sin logros todavía</span>}</td>
                <td className={styles.streak}><span aria-label={streak === undefined ? "Participación no disponible" : `${streak} ${streak === 1 ? "semana" : "semanas"} de participación web`}>{streak ?? "—"}</span></td>
              </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function RankingActivityItems({ items, slug }: { items: RankingActivityItem[]; slug: string }) {
  const levels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }
  return (
      items.length > 0 ? <ul>
        {items.map(item => (
          <li key={item.id}>
            <AchievementMedia name={item.logro.nombre} src={`/api/equipos/${encodeURIComponent(slug)}/logros/${item.logro.id}/imagen?size=320`} variant="detail" />
            <div>
              <p title={item.logro.nombre}>{item.logro.nombre}{item.level ? ` · ${levels[item.level]}` : ""}</p>
              <span title={item.user.displayName}>{item.user.displayName}</span>
              <time dateTime={item.fecha}>{formatDate(item.fecha)}</time>
            </div>
          </li>
        ))}
      </ul> : <p className={styles.muted}>Todavía no se han concedido logros.</p>
  )
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : dateFormatter.format(date)
}
