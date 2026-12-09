"use client"
import { createContext, useContext } from "react"
import type { TeamContext } from "@/types/api"
export type WorkspaceTeamValue = TeamContext & { refreshIdentity: () => void }
export const WorkspaceTeamContext = createContext<WorkspaceTeamValue | null>(null)
export const WorkspaceSectionTitleContext = createContext<string | null>(null)
export const useWorkspaceTeam = () => useContext(WorkspaceTeamContext)
