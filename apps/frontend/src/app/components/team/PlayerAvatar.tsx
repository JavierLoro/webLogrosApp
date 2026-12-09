"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"

type PlayerAvatarSize = "table" | "session" | "identity" | "podium"

type PlayerAvatarProps = {
  name?: string
  size?: PlayerAvatarSize
  className?: string
  userId?: number
  slug?: string | null
  imageSize?: 96 | 256
}

const sizeStyles: Record<PlayerAvatarSize, string> = {
  table: "size-8 text-[0.625rem]",
  session: "size-11 text-xs",
  identity: "size-20 text-xl sm:size-24 sm:text-2xl",
  podium: "size-[5.625rem] text-2xl sm:size-[7.5rem] sm:text-3xl",
}

function initialsFor(name?: string) {
  const parts = name?.trim().split(/\s+/).filter(Boolean) ?? []
  if (parts.length === 0) return "LB"
  if (parts.length === 1) return parts[0].slice(0, 2).toLocaleUpperCase("es")
  return `${parts[0][0]}${parts.at(-1)?.[0] ?? ""}`.toLocaleUpperCase("es")
}

export function PlayerAvatar({ name, size = "table", className = "", userId, slug, imageSize = 96 }: PlayerAvatarProps) {
  const params = useParams<{ slug?: string }>()
  const team = slug === undefined ? params?.slug : slug
  const [versions, setVersions] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState<string[]>([])
  const [loaded, setLoaded] = useState<string>()
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: number; slug: string | null; version: string | null }>).detail
      if (detail?.userId !== userId) return
      const scope = detail.slug ?? "general"
      setVersions(old => ({ ...old, [scope]: detail.version ?? String(Date.now()) }))
      setFailed([])
    }
    window.addEventListener("avatar-change", changed)
    return () => window.removeEventListener("avatar-change", changed)
  }, [userId])
  const version = team ? `${versions[team] ?? ""}-${versions.general ?? ""}` : versions.general ?? ""
  const rawSource = userId
    ? team
      ? `/api/equipos/${encodeURIComponent(team)}/jugadores/${userId}/avatar?fallback=general&size=${imageSize}&v=${encodeURIComponent(version)}`
      : `/api/usuarios/${userId}/avatar?size=${imageSize}&v=${encodeURIComponent(version)}`
    : undefined
  const source = rawSource && !failed.includes(rawSource) ? rawSource : undefined
  return (
    <span
      aria-hidden="true"
      className={`lb-avatar-placeholder relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full border border-[var(--lb-color-border)] bg-[var(--lb-color-surface-strong)] font-mono text-[var(--lb-color-text-primary)] ${sizeStyles[size]} ${className}`.trim()}
      data-avatar-size={size}
    >
      {loaded !== source || !source ? <span>{initialsFor(name)}</span> : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {source ? <img key={source} src={source} alt="" className={`absolute inset-0 size-full rounded-full object-cover ${loaded === source ? "" : "opacity-0"}`} onLoad={() => setLoaded(source)} onError={() => setFailed(old => old.includes(source) ? old : [...old, source])} /> : null}
    </span>
  )
}

export type { PlayerAvatarProps, PlayerAvatarSize }
