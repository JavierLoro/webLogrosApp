export interface Logro {
  id: number
  createdAt: string
  nombre: string
  puntos: number
  criterios: string[]
  descripcion?: string | null
  categoria?: string | null
  icono?: string | null
  teamId: number
  moderatedFields?: ("NOMBRE" | "DESCRIPCION" | "CRITERIOS")[]
}

export type AchievementLevelName = "BRONZE" | "SILVER" | "GOLD" | "PLATINUM"
export interface AchievementLevel { level: AchievementLevelName; targetValue: number; totalPoints: number }
export interface SourceConfiguration { puntos: number; scope: "PERMANENT" | "SEASONAL"; kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED"; targetValue: number | null; levels: AchievementLevel[] | null }
export interface AchievementProgress {
  currentValue: number
  targetValue: number | null
  status: "NOT_STARTED" | "IN_PROGRESS" | "ELIGIBLE" | "AWARDED"
  seasonId: number | null
  routeId: number | null
  version: number
  level: AchievementLevelName | null
  effectivePoints: number
  levels: AchievementLevel[]
  statisticLink?: StatisticLink
}

export interface StatisticLink {
  statisticId: number
  name: string
  mode: "THRESHOLD" | "MAXIMUM"
  threshold: string | null
  sourceValue: string | null
  provisional: boolean
}

export type AchievementProgressView = Omit<AchievementProgress, "routeId" | "version"> & Partial<Pick<AchievementProgress, "routeId" | "version">>

export interface HiddenAchievement {
  id: number
  isSecret: true
  isHidden: true
}

export interface VisibleAchievement extends Logro {
  isHidden: false
  isSecret: boolean
  isRevealed: boolean
  kind: "STANDARD" | "PROGRESSIVE" | "LEVELLED"
  scope: "PERMANENT" | "SEASONAL"
  targetValue: number | null
  levels: AchievementLevel[]
  definitionHash: string
  progress: AchievementProgressView | null
  progressAvailable: boolean
  holdersCount: number
  earnedByMe: boolean
  statisticLink?: StatisticLink
}

export type CatalogAchievement = HiddenAchievement | VisibleAchievement

export interface ApiErrorBody {
  error?: string
  message?: string
  code?: string
}

export interface LoginResponse {
  teams: TeamMembershipSummary[]
  isSuperAdmin: boolean
  ageCheckRequired: boolean
  identitySetupRequired: boolean
}

export interface TeamMembershipSummary {
  slug: string
  nombre: string
  role: "TEAM_ADMIN" | "PLAYER"
}

export interface TeamSummary extends TeamMembershipSummary {
  deporte: CatalogItem | null
  stats: {
    achievements: number
    players: number
  }
}

export type TeamRole = TeamMembershipSummary["role"]

export interface TeamContext {
  team: {
    id: number
    slug: string
    nombre: string
    deporte: CatalogItem | null
  }
  me: {
    id: number
    displayName: string
    role: TeamRole
  }
}

export interface DashboardTotals {
  members: number
  catalog: number
  awards: number
  points: number
  uniqueEarned: number
  participants: number
}

export interface DashboardPlayer {
  id: number
  displayName: string
  role: TeamRole
  joinedAt: string
  puntos: number
  logrosCount: number
  position: number
  ultimoLogro: {
    id: number
    nombre: string
    fecha: string
  } | null
  historical?: boolean
}

export interface DashboardAchievement extends Logro {
  createdAt: string
  holdersCount: number
}

export interface DashboardAward {
  id: number
  fecha: string
  user: {
    id: number
    displayName: string
    historical?: boolean
  }
  logro: Logro & {
    createdAt: string
  }
}

export interface TeamDashboard {
  totals: DashboardTotals
  me: Pick<DashboardPlayer, "puntos" | "logrosCount"> & {
    position: number | null
    visibleCatalog: number
    progressCounts: { notStarted: number; inProgress: number; eligible: number; awarded: number; unavailable?: number }
  }
  topPlayers: RankingPlayer[]
  recentAchievements: DashboardAchievement[]
  recentAwards: DashboardAward[]
  mostEarned: DashboardAchievement | null
  rarestEarned: DashboardAchievement | null
}

export interface Season {
  id: number
  teamId: number
  name: string
  startsAt: string
  endsAt: string
  status: "PLANNED" | "ACTIVE" | "CLOSED"
}

export interface AchievementDraftFields {
  nombre?: string
  descripcion?: string
  criterios?: string[]
  puntos?: number
  categoria?: string
  kind?: "STANDARD" | "PROGRESSIVE" | "LEVELLED"
  scope?: "PERMANENT" | "SEASONAL"
  targetValue?: number | null
  levels?: AchievementLevel[] | null
  isSecret?: boolean
}
export interface AchievementDraft {
  id: string
  purpose: "PROPOSAL" | "DIRECT"
  status: "DRAFT" | "SUBMITTED" | "PUBLISHED" | "DISCARDED"
  fields: AchievementDraftFields
  version: number
  createdAt: string
  updatedAt: string
  resultId: number | null
  submittedVersion: number | null
  moderatedFields?: ("NOMBRE" | "DESCRIPCION" | "CRITERIOS")[]
  sourceConfiguration?: SourceConfiguration | null
  hasCommunitySource?: boolean
}
export interface GlobalDrafts {
  borradores: (AchievementDraft & { team: { slug: string; nombre: string } })[]
  totalOcupado: number
  limite: number
  inaccesibles: number
}
export interface MediaJobView {
  id: string
  status: "RECEIVING" | "QUEUED" | "PROCESSING" | "PUBLISHING" | "SUCCEEDED" | "FAILED" | "CANCELED" | "INTERRUPTED"
  createdAt: string
  updatedAt: string
  completedAt: string | null
  failureCode: string | null
}
export interface MediaResourceState {
  imageReady: boolean
  imageVersion: string | null
  busy: boolean
  job: (MediaJobView & { cancelRequested: boolean }) | null
}

export interface TeamRanking {
  season: Season | null
  players: RankingPlayer[]
  totals: DashboardTotals
}
export type RankingPlayer = Omit<DashboardPlayer, "role" | "joinedAt"> & { role: TeamRole | null; joinedAt: string | null }

export interface RankingActivityItem {
  id: string; fecha: string; user: { id: number; displayName: string; historical: boolean }
  logro: { id: number; nombre: string }; level: "BRONZE" | "SILVER" | "GOLD" | "PLATINUM" | null
}
export interface RankingActivityPage { items: RankingActivityItem[]; total: number; offset: number; limit: number }
export interface RankingInsights {
  ranking: TeamRanking
  asOf: string | null; weeks: number
  evolution: { available: boolean; reason: "NO_PARTICIPATION" | "INCOMPLETE_HISTORY" | null; series: { id: number; displayName: string; isSelf: boolean; historical: boolean; points: { week: string; points: number }[] }[] }
  progress: { available: boolean; delta: number | null; players: { id: number; displayName: string }[] }
  participation: { available: boolean; scope: "TEAM_ALL_TIME"; best: number; players: { id: number; current: number; best: number }[]; winners: { id: number; displayName: string }[] }
  activity: { items: RankingActivityItem[]; total: number }
}

export interface PlayerProfile {
  player: Omit<Pick<DashboardPlayer, "id" | "displayName" | "role" | "joinedAt" | "puntos" | "logrosCount" | "position">, "puntos" | "position"> & { puntos: number | null; position: number | null; participated?: boolean }
  season: Pick<Season, "id" | "name" | "status"> | null
  ranking: { total: number; players: Pick<RankingPlayer, "id" | "displayName" | "puntos" | "position" | "role" | "historical">[] }
  summary: { earnedAchievementsCount: number | null }
  achievements: { id: number; nombre: string; descripcion: string | null; categoria: string | null; icono: string | null; puntos: number; kind: VisibleAchievement["kind"]; scope: VisibleAchievement["scope"]; isSecret: boolean; progressAvailable: boolean; progress: Omit<AchievementProgress, "routeId" | "version"> | null; earnedByPlayer: boolean; earnedAt: string | null; statisticLink?: StatisticLink }[]
  recentAwards: { id: number; fecha: string; logro: { id: number; nombre: string; icono: string | null } }[]
  statistics?: { catalogBasis: "CURRENT_VISIBLE"; progressBasis: "ACTIVE_PERIOD" | "REQUESTED_PERIOD_WHERE_AVAILABLE"; progressCounts: { notStarted: number; inProgress: number; eligible: number; awarded: number; unavailable?: number }; visibleAchievements: number; earnedVisibleAchievements: number; earnedPercentage: number; levelledAchievements: number; reachedLevels: number; highestLevelCounts?: { BRONZE: number; SILVER: number; GOLD: number; PLATINUM: number } }
  seasons?: { id: number; name: string; status: "ACTIVE" | "CLOSED" }[]
  seasonComparisons?: { seasonId: number; name: string; status: "ACTIVE" | "CLOSED"; available: boolean; participated: boolean; puntos: number | null; position: number | null; earnedAchievementsCount: number | null }[]
}

export interface TeamStatisticValue {
  userId: number
  value: string
  previousValue?: string | null
  updatedAt?: string
  updatedById?: number
  version?: number
}
export interface TeamStatistic {
  id: number
  name: string
  unit: string | null
  sortOrder: number
  seasonId: number | null
  global: string | null
  values: TeamStatisticValue[]
  achievementLinks?: { logroId: number; mode: "THRESHOLD" | "MAXIMUM"; threshold: string | null }[]
  archivedAt?: string | null
}

export interface PlatformTeam {
  id: number
  slug: string
  nombre: string
  deporte: CatalogItem | null
  _count: {
    miembros: number
    logros: number
  }
}

export interface TeamRequest {
  id: number
  userId: number
  teamName: string
  deporteId: string | null
  deporte: CatalogItem | null
  officialEmail: string
  message: string | null
  status: "PENDING" | "ACCEPTED" | "REJECTED"
  createdAt: string
  reviewedAt: string | null
  user: {
    id: number
  }
}

export interface CatalogItem { id: string; nombre: string }
export interface TeamCatalogs { deportes: CatalogItem[]; categorias: CatalogItem[] }

export interface AchievementRequest {
  id: number
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "CANCELED"
  createdAt: string
  reviewedAt: string | null
  logro: Logro | HiddenAchievement
  user?: { id: number; displayName: string }
}

export interface TeamMember {
  id: number
  displayName: string
  role: "TEAM_ADMIN" | "PLAYER"
}
