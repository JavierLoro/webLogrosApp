import type { KeyboardEvent, RefObject } from "react"

export const navigationGroup = "space-y-1"
export const navigationGroupLabel = "mb-2 px-3 text-xs font-bold tracking-[.16em] text-[var(--team-muted)]"
export const navigationIcon = "size-5 shrink-0"
export const navigationSeparator = "lb-navigation-section"

export function navigationActive(pathname: string, href: string, exact = false) {
  return pathname === href || (!exact && pathname.startsWith(`${href}/`))
}

export function navigationItem(active: boolean, horizontal = false) {
  return [
    "flex min-h-11 items-center rounded-[var(--lb-radius-control)] px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]",
    horizontal ? "gap-3 border font-bold" : "gap-4 [font-family:var(--font-dm-sans)] font-normal leading-5",
    horizontal
      ? `${active ? "border-[var(--team-primary)]" : "border-[var(--team-line)]"} text-[var(--team-text)] hover:bg-[var(--team-surface-low)]`
      : active ? "bg-[var(--team-primary)] font-medium text-white" : "text-[var(--team-text)] hover:bg-[var(--team-surface-low)]",
  ].join(" ")
}

export function closeNavigationOnEscape(event: KeyboardEvent, open: boolean, close: () => void, trigger: RefObject<HTMLElement | null>) {
  if (event.key !== "Escape" || !open || event.defaultPrevented) return
  event.preventDefault()
  event.stopPropagation()
  close()
  trigger.current?.focus()
}
