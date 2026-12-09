"use client"

import Link from "next/link"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { maximumAchievementPoints } from "@/lib/achievementPoints"
import type { CatalogAchievement } from "@/types/api"
import styles from "./catalog.module.css"

const levelLabels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }

export function LogroCard({ logro, slug, onOpen }: { logro: CatalogAchievement; slug: string; onOpen: () => void }) {
  if (logro.isHidden) return (
    <article className={styles.card}>
      <div className={styles.hiddenMedia} aria-hidden="true"><MaterialIcon name="lock" /></div>
      <div className={styles.body}><h2 className={styles.title}>Logro secreto</h2></div>
    </article>
  )
  const category = logro.categoria?.trim() || "Sin categoría"
  const progress = logro.progress
  const progressing = progress && progress.status !== "NOT_STARTED" && progress.status !== "AWARDED"
  const status = logro.earnedByMe ? (progress?.level ? levelLabels[progress.level] : "Conseguido") : progressing ? "En progreso" : "Sin conseguir"
  const showProgress = logro.progressAvailable && progress?.targetValue != null && (!logro.earnedByMe || (logro.kind === "LEVELLED" && progress.level !== "PLATINUM"))

  return (
    <Link
      href={`/equipos/${encodeURIComponent(slug)}/logros?logro=${logro.id}`}
      scroll={false}
      onNavigate={event => { event.preventDefault(); onOpen() }}
      className={styles.cardLink}
      aria-label={`Ver logro ${logro.nombre}, ${status}`}
    >
      <article className={styles.card}>
        <div className={styles.mediaWrap}>
          <AchievementMedia name={logro.nombre} src={`/api/equipos/${encodeURIComponent(slug)}/logros/${logro.id}/imagen?size=640`} variant="landscape" className={styles.media} />
          <span className={`${styles.status} ${logro.earnedByMe ? styles.statusEarned : progressing ? styles.statusProgress : ""}`} role="img" aria-label={status}>
            <MaterialIcon name={logro.earnedByMe ? "check" : progressing ? "track_changes" : "lock"} />
          </span>
        </div>

        <div className={styles.body}>
          <h2 className={styles.title} title={logro.nombre}>
            {logro.nombre}
          </h2>
          <p className={styles.description} title={logro.descripcion ?? undefined}>
            {logro.descripcion}
          </p>

          <div className={styles.footer}>
            <div className={styles.pointsRow}>
              <span className={styles.points}>{logro.kind === "LEVELLED" ? "Hasta " : ""}{maximumAchievementPoints(logro)} <small>pts</small></span>
              <span className={styles.categoryBadge} title={category}>{category}</span>
            </div>
            {showProgress ? <div className={styles.progress}>
              <p className={styles.progressValues}><span>{progress.currentValue} / {progress.targetValue}</span>{progress.level ? <span>{levelLabels[progress.level]} · {progress.effectivePoints} pts</span> : null}</p>
              <progress aria-label={`Progreso de ${logro.nombre}`} value={Math.min(progress.currentValue, progress.targetValue!)} max={progress.targetValue!} />
            </div> : null}
            {!logro.progressAvailable && logro.kind !== "STANDARD" ? <p className={styles.unavailable}>Progreso no disponible</p> : null}
            {logro.earnedByMe && logro.statisticLink?.provisional ? <p className={styles.awardNote}>Líder provisional</p> : logro.earnedByMe && progress?.level && !showProgress ? <p className={styles.awardNote}>{levelLabels[progress.level]} · {progress.effectivePoints} pts</p> : null}
            {logro.isSecret ? <p className={styles.unavailable}>Secreto · {logro.isRevealed ? "Revelado" : "Visible para administración"}</p> : null}
          </div>
        </div>
      </article>
    </Link>
  )
}
