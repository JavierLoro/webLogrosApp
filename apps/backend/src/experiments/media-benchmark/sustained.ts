export function parseSustainedMinutes(value: string | undefined): number {
  if (value === undefined) return 0
  const minutes = Number(value)
  // 📚 Cero explícito conserva el modo histórico; los demás valores quedan acotados
  // para que una ejecución sostenida no pueda crecer sin límite operativo.
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 30) throw new Error("SUSTAINED_MINUTES_MUST_BE_0_TO_30")
  return minutes
}

// 📚 Una selección fija hace comparable cada tanda y evita diferencias accidentales.
export const sustainedCorpusSelection = [0, 1, 2, 0] as const
