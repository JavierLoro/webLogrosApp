import type { AchievementProgressView, StatisticLink } from "@/types/api"

const labels = { NOT_STARTED: "Sin empezar", IN_PROGRESS: "En progreso", ELIGIBLE: "Objetivo alcanzado · pendiente de concesión", AWARDED: "Conseguido" }

export function AchievementProgressDisplay({ progress, available = true, statisticLink, awarded = false }: { progress: AchievementProgressView | null; available?: boolean; statisticLink?: StatisticLink; awarded?: boolean }) {
  if (!available) return <p className="mb-3 text-xs leading-5 text-[var(--team-muted)]">Progreso no disponible para este período.</p>
  if (!progress) return null
  return <div className="mb-3 space-y-1.5 text-xs text-[var(--team-muted)]">
    <p>{labels[progress.status]}{progress.level ? ` · ${ { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" }[progress.level]}` : ""}{awarded && statisticLink?.provisional ? " · Líder provisional" : ""}</p>
    {statisticLink ? <p>Vinculado a {statisticLink.name}: {statisticLink.sourceValue ?? "—"}{statisticLink.threshold !== null ? ` / ${statisticLink.threshold}` : ""}</p> : null}
    {progress.levels?.length ? <p>{progress.effectivePoints} puntos obtenidos</p> : null}
    {progress.targetValue !== null ? <>
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-1 font-[var(--lb-font-data)] tabular-nums text-[var(--team-text)]">
      <span className="min-w-0 [overflow-wrap:anywhere]">{progress.currentValue}</span>
      <span>/</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{progress.targetValue}</span>
    </p>
    <progress aria-label="Progreso del logro" value={Math.min(progress.currentValue, progress.targetValue)} max={progress.targetValue} className="block h-2 w-full accent-[var(--team-primary)]" />
    </> : null}
  </div>
}
