import type { LevelFields } from "./formModel"

export const levelLabels = { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" } as const
const field = "mt-1 min-h-11 w-full rounded-md border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 py-2 text-sm"

export function LevelsEditor({ levels, onChange, error }: { levels: LevelFields[]; onChange: (levels: LevelFields[]) => void; error?: string }) {
  return <fieldset><legend className="text-sm font-semibold">Niveles</legend><div className="mt-2 divide-y divide-[var(--team-line)] rounded-md border border-[var(--team-line)]">
    <div aria-hidden="true" className="hidden grid-cols-[1fr_1fr_1fr] gap-2 px-3 py-2 text-sm font-semibold sm:grid"><span>Nivel</span><span>Meta acumulada</span><span>Puntos totales</span></div>
    {levels.map((row, index) => <div key={row.level} className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1fr_1fr_1fr] sm:items-end"><strong className="text-sm sm:self-center">{levelLabels[row.level]}</strong>{(["targetValue", "totalPoints"] as const).map(key => <label key={key} className="text-sm"><span className="sm:sr-only">{key === "targetValue" ? "Meta acumulada" : "Puntos totales"}</span><input type="number" className={field} min={key === "targetValue" ? 1 : 0} max="2147483647" step="1" value={row[key]} onChange={event => onChange(levels.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))} aria-label={`${key === "targetValue" ? "Meta acumulada" : "Puntos totales"} de ${levelLabels[row.level]}`} aria-invalid={!!error} /></label>)}</div>)}
  </div>{error ? <p role="alert" className="mt-2 text-sm text-[var(--lb-color-danger)]">{error}</p> : null}</fieldset>
}
