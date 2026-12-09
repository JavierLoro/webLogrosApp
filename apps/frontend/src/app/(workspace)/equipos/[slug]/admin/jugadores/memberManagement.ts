import type { Member } from "../AdminUI"
import type { Governance } from "./TeamGovernanceControls"

export type MembershipState = "active" | "archived" | "all"
export type LifecycleOperation = { kind: "archive" | "reactivate" | "delete"; member: Member }

export function memberCounts(members: Member[]) {
  const active = members.filter(member => !member.archivedAt)
  return { members: active.length, administrators: active.filter(member => member.role === "TEAM_ADMIN").length, players: active.filter(member => member.role === "PLAYER").length }
}

export function memberMatches(member: Member, status: MembershipState, role: string, search: string) {
  return (status === "all" || (status === "active" ? !member.archivedAt : Boolean(member.archivedAt))) && (role === "all" || member.role === role)
    && [member.displayName, member.firstName, member.lastName, member.globalAlias, member.firstSurname, member.secondSurname].filter(Boolean).join(" ").toLocaleLowerCase("es").includes(search.toLocaleLowerCase("es"))
}

export function allowedMemberActions(member: Member, currentUserId: number, government: Governance) {
  if (member.id === currentUserId || member.id === government.ownerUserId) return false
  return member.role === "PLAYER" || (government.ownerUserId === currentUserId && government.canManageAdmins)
}

// La ficha nueva se comprueba antes del estado: reactivar otra generación nunca confirma una petición antigua.
export function lifecycleOutcome(operation: LifecycleOperation, roster: Member[], currentUserId: number, government: Governance): "done" | "changed" | "pending" {
  const fresh = roster.find(member => member.id === operation.member.id)
  if (!fresh) return operation.kind === "delete" ? "done" : "changed"
  if (fresh.membershipId !== operation.member.membershipId || fresh.role !== operation.member.role || !allowedMemberActions(fresh, currentUserId, government)) return "changed"
  if (operation.kind === "archive" && fresh.archivedAt) return "done"
  if (operation.kind === "reactivate" && !fresh.archivedAt) return "done"
  return "pending"
}
