import type { AchievementLevelName } from "@/types/api"

export type ControlAction = "GRANT" | "REVOKE" | "CORRECT_POINTS" | "CORRECT_PROGRESS"
export function operationUUID() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export function controlBody(input: { userId: number; seasonId: number | null; routeId: number | null; version: number; action: ControlAction; level: AchievementLevelName | ""; value: string; reason: string; exception: boolean }) {
  return { userId: input.userId, seasonId: input.seasonId, ...(input.routeId !== null ? { routeId: input.routeId } : {}), expectedVersion: input.version, action: input.action, ...(input.level && (input.action === "GRANT" || input.action === "REVOKE") ? { level: input.level } : {}), ...(input.action === "CORRECT_POINTS" || input.action === "CORRECT_PROGRESS" ? { value: Number(input.value) } : {}), reason: input.reason.trim(), ...(input.exception ? { exception: true } : {}) }
}
