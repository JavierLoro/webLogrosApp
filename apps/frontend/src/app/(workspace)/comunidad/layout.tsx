"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { useCallback, type ReactNode } from "react"
import { CommunityContext } from "./CommunityContext"
import { teamSelectionUrl } from "./model"
import { useWorkspaceTeam } from "../WorkspaceContext"
import styles from "./community.module.css"

export default function CommunityLayout({ children }: { children: ReactNode }) {
  const team = useWorkspaceTeam()
  const params = useSearchParams(), pathname = usePathname()
  const selectTeam = useCallback((slug: string) => window.history.pushState(null, "", teamSelectionUrl(pathname, params.toString(), slug)), [pathname, params])
  return <div className={`min-w-0 ${styles.shell}`}><div className={`px-[var(--lb-page-gutter)] py-6 ${styles.main}`}><CommunityContext.Provider key={team?.team.slug ?? "none"} value={{ team, selectTeam }}>{children}</CommunityContext.Provider></div></div>
}
