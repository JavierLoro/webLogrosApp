// 📚 El total configurado es acumulado: solo se concede la diferencia positiva del recorrido.
export function additionalLevelPoints(totalPoints: number, effectiveCredit: number): number {
  if (!Number.isSafeInteger(totalPoints) || totalPoints < 0 || !Number.isSafeInteger(effectiveCredit) || effectiveCredit < 0) throw new RangeError("Puntos no válidos")
  return Math.max(0, totalPoints - effectiveCredit)
}

// 📚 La suma parte del crédito legado del mismo recorrido y aplica correcciones firmadas.
export function effectiveRouteCredit(legacyPoints: number, deltas: readonly number[]): number {
  if (!Number.isSafeInteger(legacyPoints) || legacyPoints < 0 || deltas.some(delta => !Number.isSafeInteger(delta))) throw new RangeError("Puntos no válidos")
  const result = deltas.reduce((sum, delta) => sum + delta, legacyPoints)
  if (!Number.isSafeInteger(result) || result < 0) throw new RangeError("Crédito efectivo no válido")
  return result
}

export type LevelName = "BRONZE" | "SILVER" | "GOLD" | "PLATINUM"
export const levelOrder: LevelName[] = ["BRONZE", "SILVER", "GOLD", "PLATINUM"]

// 📚 Repetimos solo hechos reales: una concesión directa de Oro no crea Plata ficticia.
export function activeLevelGrants(events: readonly { action: string; level: LevelName | null; pointsDelta: number }[]) {
  let grants: { level: LevelName; pointsDelta: number }[] = []
  for (const event of events) {
    if (event.action === "GRANT" && event.level) grants.push({ level: event.level, pointsDelta: event.pointsDelta })
    if (event.action === "REVOKE") grants = event.level ? grants.filter(grant => levelOrder.indexOf(grant.level) < levelOrder.indexOf(event.level!)) : []
  }
  return grants
}
