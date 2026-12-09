"use client"

import { useEffect, useState, type ReactNode } from "react"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"

export function TeamLogo({ slug, src, className = "", children }: { slug?: string; src?: string; className?: string; children?: ReactNode }) {
  const [revision, setRevision] = useState<{ ready: boolean; version: string | null }>()
  const [failed, setFailed] = useState<string>()
  const [loaded, setLoaded] = useState<string>()
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ slug: string; ready: boolean; version: string | null }>).detail
      if (detail.slug === slug) { setRevision(detail); setFailed(undefined); setLoaded(undefined) }
    }
    window.addEventListener("team-logo-change", changed)
    return () => window.removeEventListener("team-logo-change", changed)
  }, [slug])
  const image = src ?? (slug && revision?.ready !== false ? `/api/equipos/${encodeURIComponent(slug)}/logo?size=128${revision?.version ? `&v=${encodeURIComponent(revision.version)}` : ""}` : undefined)
  return <span aria-hidden="true" className={`relative inline-grid min-w-0 place-items-center ${className}`}>
    {(!image || failed === image || loaded !== image) ? children ?? <MaterialIcon name="sports_score" className="size-1/2" /> : null}
    {image && failed !== image ? (
      // Lectura privada con cookies, sin optimizador y sin recortar la transparencia.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={image} alt="" className={`absolute inset-0 size-full object-contain ${loaded === image ? "" : "opacity-0"}`} onLoad={() => setLoaded(image)} onError={() => setFailed(image)} />
    ) : null}
  </span>
}
