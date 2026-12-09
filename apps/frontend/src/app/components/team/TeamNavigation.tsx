"use client"

import Link from "next/link"
import Image from "next/image"
import compactLogo from "../../../../LockerBoard-marca/otros/brand/logo/lockerboard-logo-compact-color-on-dark.svg"
import horizontalLogo from "../../../../LockerBoard-marca/otros/brand/logo/lockerboard-logo-horizontal-color-on-dark.svg"
import { usePathname, useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { closeNavigationOnEscape, navigationActive, navigationIcon, navigationItem, navigationSeparator } from "./navigation"
import { TeamIdentity } from "./TeamIdentity"
import MaterialIcon, { type MaterialIconName } from "@/app/components/ui/icons/MaterialIcon"
import type { TeamRole } from "@/types/api"
import { logoutAuthSession } from "@/lib/authSession"

type NavigationItem = {
  label: string
  href: string
  icon: MaterialIconName
  active: (pathname: string) => boolean
}

type TeamNavigationProps = {
  slug?: string
  teamName: string
  role?: TeamRole
  loading?: boolean
}

export function TeamNavigation({ slug, teamName, role, loading = false }: TeamNavigationProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [isOpen, setIsOpen] = useState(false)
  useEffect(() => {
    // El historial también puede cambiar la ruta sin pulsar un enlace del menú.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsOpen(false)
  }, [pathname])
  const menuButton = useRef<HTMLButtonElement>(null)
  const basePath = slug ? `/equipos/${encodeURIComponent(slug)}` : ""
  const navigationId = `team-navigation-${slug ?? "community"}`
  const isAdminActive = navigationActive(pathname, `${basePath}/admin`)

  const items: NavigationItem[] = [
    ...(slug ? [
    { label: "Dashboard", href: basePath, icon: "dashboard", active: (path: string) => navigationActive(path, basePath, true) },
    { label: "Logros", href: `${basePath}/logros`, icon: "emoji_events", active: (path: string) => navigationActive(path, `${basePath}/logros`) },
    { label: "Ranking", href: `${basePath}/ranking`, icon: "leaderboard", active: (path: string) => navigationActive(path, `${basePath}/ranking`) },
    { label: "Jugadores", href: `${basePath}/jugadores`, icon: "groups", active: (path: string) => navigationActive(path, `${basePath}/jugadores`) },
    { label: "Solicitudes", href: `${basePath}/solicitudes`, icon: "assignment" as const, active: (path: string) => navigationActive(path, `${basePath}/solicitudes`) },
    ] as NavigationItem[] : []),
    { label: "Comunidad", href: `/comunidad${slug ? `?team=${encodeURIComponent(slug)}` : ""}`, icon: "forum", active: (path) => navigationActive(path, "/comunidad") },
  ]

  const itemClass = navigationItem

  async function handleLogout() {
    try {
      await logoutAuthSession()
      router.push("/login")
    } catch {
      // Permanecemos en la pantalla si el servidor no confirmó el cierre.
    }
  }

  return (
    <aside onKeyDown={event => closeNavigationOnEscape(event, isOpen && window.matchMedia("(max-width: 767px)").matches, () => setIsOpen(false), menuButton)} className="lb-workspace-navigation sticky top-0 z-30 bg-[var(--lb-color-bg-shell)] md:fixed md:inset-y-0 md:left-0 md:flex md:w-[var(--lb-sidebar-width)] md:flex-col">
      <div className="flex min-h-16 items-center justify-between gap-3 px-4 py-2 md:min-h-32 md:justify-center md:px-3 md:py-3">
        <Link
          href={basePath || "/comunidad"}
          className="flex min-w-0 items-center gap-3 rounded-[var(--lb-radius-control)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--lb-color-focus)] md:w-full md:flex-col md:justify-center md:gap-2 md:text-center"
          aria-label={slug ? `${teamName}, dashboard` : "Comunidad"}
        >
          <span className="min-w-0 md:hidden">
            <Image src={horizontalLogo} alt="LockerBoard" width={180} height={48} className="h-6 w-auto max-w-[180px]" />
            <span className="mt-1 block truncate text-xs leading-3 text-[var(--team-muted)]">{teamName}</span>
          </span>
          <Image src={compactLogo} alt="LockerBoard" width={136} height={100} className="hidden h-auto w-[136px] max-w-full md:block" />
        </Link>

        <button
          type="button"
          ref={menuButton}
          className="grid size-11 place-items-center rounded-[var(--lb-radius-control)] border border-[var(--team-line)] text-[var(--team-text)] hover:bg-[var(--team-surface-low)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)] md:hidden"
          aria-expanded={isOpen}
          aria-controls={navigationId}
          aria-label={isOpen ? "Cerrar navegación del equipo" : "Abrir navegación del equipo"}
          onClick={() => setIsOpen((current) => !current)}
        >
          <MaterialIcon name={isOpen ? "close" : "menu"} className="size-6" />
        </button>
      </div>

      <div id={navigationId} className={`${isOpen ? "flex" : "hidden"} max-h-[calc(100dvh-4rem)] flex-col overflow-y-auto md:flex md:max-h-none md:min-h-0 md:flex-1`}>
        <nav aria-label={`Navegación de ${teamName}`} className="grid gap-1.5 px-3 py-3 md:py-5">
          {items.map((item) => {
            const active = item.active(pathname)
            return (
              <Link key={item.href} href={item.href} className={itemClass(active)} aria-current={active ? "page" : undefined} onClick={() => setIsOpen(false)}>
                <MaterialIcon name={item.icon} className={navigationIcon} />
                <span>{item.label}</span>
              </Link>
            )
          })}
        </nav>

        {role === "TEAM_ADMIN" ? (
          <nav aria-label={`Administración de ${teamName}`} className={`grid gap-1 ${navigationSeparator} px-3 py-3`}>
            <Link
              href={`${basePath}/admin`}
              className={itemClass(isAdminActive)}
              aria-current={isAdminActive ? "page" : undefined}
              onClick={() => setIsOpen(false)}
            >
              <MaterialIcon name="settings" className={navigationIcon} />
              <span>Administración</span>
            </Link>
          </nav>
        ) : null}

        <div className={`mt-auto grid gap-3 ${navigationSeparator} px-3 py-3 md:py-4`}>
          {slug ? <TeamIdentity teamName={teamName} slug={slug} loading={loading} compact onClick={() => setIsOpen(false)} /> : <Link href="/equipos" className={itemClass(false)}>Elegir equipo</Link>}
          <Link href="/perfil" className={`${itemClass(false)} ${slug ? "lg:hidden" : ""}`} onClick={() => setIsOpen(false)}>
            <MaterialIcon name="settings" className={navigationIcon} />
            <span>Mi perfil</span>
          </Link>
          <button type="button" onClick={handleLogout} className={`${itemClass(false)} w-full text-left ${slug ? "lg:hidden" : ""}`}>
            <MaterialIcon name="logout" className={navigationIcon} />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </div>
    </aside>
  )
}
