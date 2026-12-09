"use client"

import Link from "next/link"
import { useEffect, useId, useRef, useState, type MouseEventHandler, type ReactNode } from "react"
import { TeamSeasonSelector } from "./TeamSeasonSelector"
import { usePathname, useRouter } from "next/navigation"
import { Oswald } from "next/font/google"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { logoutAuthSession } from "@/lib/authSession"
import { navigationItem } from "./navigation"
import { PlayerAvatar } from "./PlayerAvatar"
import { TeamLogo } from "./TeamLogo"
import type { TeamRole } from "@/types/api"
import type { WorkspaceSection } from "./workspaceSection"

type TeamIdentityProps = {
  teamName: string
  slug?: string
  userName?: string
  userId?: number
  role?: TeamRole
  loading?: boolean
  compact?: boolean
  onClick?: MouseEventHandler<HTMLAnchorElement>
  section?: WorkspaceSection
  seasonControls?: boolean
  notifications?: ReactNode
}

const roleLabels: Record<TeamRole, string> = {
  PLAYER: "Jugador",
  TEAM_ADMIN: "Administrador",
}
const bannerHeading = Oswald({ subsets: ["latin"], weight: ["500", "600"], display: "swap", variable: "--banner-heading" })

export function TeamIdentity({ teamName, slug, userName, userId, role, loading = false, compact = false, onClick, section, seasonControls = false, notifications }: TeamIdentityProps) {
  const pathname = usePathname()
  const router = useRouter()
  const popoverId = useId()
  const popover = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { popover.current?.hidePopover() }, [pathname, slug])

  useEffect(() => {
    if (!open) return
    const close = () => popover.current?.hidePopover()
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    return () => {
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
    }
  }, [open])

  async function handleLogout() {
    try {
      await logoutAuthSession()
      router.push("/login")
    } catch {
      // Permanecemos en la pantalla si el servidor no confirmó el cierre.
    }
  }

  if (compact) {
    return (
      <Link
        href="/equipos"
        aria-label={`Cambiar equipo, equipo actual: ${loading ? "cargando" : teamName}`}
        title="Cambiar de equipo"
        onClick={onClick}
        className="group relative flex w-full min-w-0 flex-col items-center gap-3 rounded-[var(--lb-radius-control)] px-2 py-4 text-center hover:bg-[var(--team-surface-low)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
      >
        <TeamLogo key={slug} slug={loading ? undefined : slug} className="size-20 shrink-0 text-white"><span className="grid size-full place-items-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)]"><MaterialIcon name="sports_score" className="size-10" /></span></TeamLogo>
        <span className="w-full min-w-0 text-lg font-bold leading-tight tracking-[-0.015em] text-[var(--team-text)] [font-family:var(--lb-font-display)] [overflow-wrap:anywhere]">{loading ? "Cargando…" : teamName}</span>
        <MaterialIcon name="swap_horiz" className="absolute right-2 top-3 size-4 text-[var(--team-muted)] group-hover:text-[var(--team-text)] group-focus-visible:text-[var(--team-text)]" />
      </Link>
    )
  }

  const Title = section?.primaryHeading ? "h1" : "p"
  const catalogAction = section?.primaryHeading && slug && role && pathname === `/equipos/${encodeURIComponent(slug)}/logros`
  return (
    <header aria-label="Cabecera de sección" className={`lb-team-identity-header ${bannerHeading.variable} bg-[var(--lb-color-bg-shell)] px-[var(--lb-page-gutter)]`}>
      <div className={`lb-team-identity-header__content flex min-h-[var(--lb-tenant-header-height)] w-full items-end justify-between gap-4 py-4 lg:pb-2.5 ${catalogAction || seasonControls ? "flex-wrap lg:flex-nowrap" : ""}`}>
        <div className={`min-w-0 flex-1 py-1 ${notifications ? "pr-14 lg:pr-0" : ""}`}>
          <Title className="lb-section-title text-[var(--team-text)] [overflow-wrap:anywhere]">{section?.title ?? "LockerBoard"}</Title>
          {section?.description ? <p className="mt-2 max-w-[65ch] text-sm leading-5 text-[var(--team-muted)] lg:text-base lg:leading-6">{section.description}</p> : null}
        </div>

        {notifications ? <div className="absolute right-[var(--lb-page-gutter)] top-5 lg:right-[14rem]">{notifications}</div> : null}
        {seasonControls ? <div id="team-season-controls" className={`w-full min-w-0 lg:absolute lg:top-5 lg:w-72 ${notifications ? "lg:right-[17.5rem] lg:max-w-[calc(100%-18.5rem)]" : "lg:right-[14rem] lg:max-w-[calc(100%-15rem)]"}`}><TeamSeasonSelector /></div> : null}

        <div className={`flex shrink-0 flex-col items-end gap-3 lg:-mt-4 lg:self-start ${catalogAction ? "w-full lg:w-auto" : "hidden lg:flex"}`}>
        <button type="button" disabled={loading || !userId} popoverTarget={popoverId} aria-expanded={open} aria-controls={popoverId}
          onClick={event => { if (popover.current) popover.current.style.top = `${event.currentTarget.getBoundingClientRect().bottom}px` }}
          className="hidden h-[4.75rem] w-[13rem] shrink-0 items-center gap-3 rounded-b-[var(--lb-radius-control)] border border-t-0 border-[var(--team-line)] bg-[var(--team-surface)] px-4 text-left [font-family:var(--font-dm-sans)] hover:bg-[var(--team-surface-low)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)] lg:flex">
          <PlayerAvatar userId={userId} slug={slug} name={userName} size="session" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-[var(--team-text)]">{loading ? "Cargando identidad…" : userName ?? "Identidad no disponible"}</span>
            <span className="block truncate text-xs text-[var(--team-muted)]">{role ? roleLabels[role] : "Verificando acceso"}</span>
          </span>
          <MaterialIcon name="expand_more" className="size-5 shrink-0 text-[var(--team-text)]" />
        </button>
        {catalogAction ? <Link href={`/equipos/${encodeURIComponent(slug)}/logros/nuevo`} className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--lb-radius-control)] border px-5 py-2.5 text-sm font-medium [font-family:var(--font-dm-sans)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)] lg:w-auto ${role === "TEAM_ADMIN" ? "border-[var(--team-primary)] bg-[var(--team-primary)] text-white hover:bg-[var(--lb-color-accent-hover)]" : "border-[var(--team-outline-strong)] bg-[var(--team-surface)] text-[var(--team-text)] hover:bg-[var(--team-surface-low)]"}`}>
          {role === "TEAM_ADMIN" ? <span aria-hidden="true">+</span> : <MaterialIcon name="send" className="size-5" />}{role === "TEAM_ADMIN" ? "Crear logro" : "Proponer logro"}
        </Link> : null}
        </div>
        <div id={popoverId} ref={popover} popover="auto" onToggle={event => setOpen(event.currentTarget.matches(":popover-open"))}
          className="fixed inset-auto top-[4.75rem] right-[var(--lb-page-gutter)] m-0 w-[17.25rem] max-w-[calc(100vw-2rem)] rounded-[var(--lb-radius-control)] border border-[var(--team-line)] bg-[var(--team-surface)] p-2 text-[var(--team-text)] shadow-xl">
          <nav aria-label="Opciones de sesión" className="grid gap-1">
            <Link className={navigationItem(false)} href="/perfil" onClick={() => popover.current?.hidePopover()}><MaterialIcon name="settings" className="size-5 shrink-0" />Mi perfil</Link>
            <button type="button" className={`${navigationItem(false)} w-full text-left`} onClick={() => void handleLogout()}><MaterialIcon name="logout" className="size-5 shrink-0" />Cerrar sesión</button>
          </nav>
        </div>
      </div>
    </header>
  )
}
