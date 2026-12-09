import type { VisibleAchievement } from "@/types/api"

export function maximumAchievementPoints(achievement: Pick<VisibleAchievement, "kind" | "levels" | "puntos">) {
  return achievement.kind === "LEVELLED" && achievement.levels.length
    ? Math.max(...achievement.levels.map(level => level.totalPoints))
    : achievement.puntos
}
