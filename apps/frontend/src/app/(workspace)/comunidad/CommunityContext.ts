"use client"
import { createContext, useContext } from "react"
import type { TeamContext } from "@/types/api"
export type CommunityContextValue = { team: TeamContext | null; selectTeam: (slug: string) => void }
export const CommunityContext = createContext<CommunityContextValue>({ team: null, selectTeam: () => {} })
export const useCommunityContext = () => useContext(CommunityContext)
