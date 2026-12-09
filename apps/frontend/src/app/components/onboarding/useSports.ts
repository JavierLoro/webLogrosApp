"use client"

import { useEffect, useState } from "react"
import { apiFetch, ApiError } from "@/lib/api"
import type { CatalogItem, TeamCatalogs } from "@/types/api"

export function useSports() {
  const [sports, setSports] = useState<CatalogItem[] | null>(null)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    function invalidate() { controller.abort(); setSports(null); setError("La sesión ha cambiado. Vuelve a cargar los deportes.") }
    window.addEventListener("auth-change", invalidate)
    apiFetch<TeamCatalogs>("/api/equipos/catalogos", { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSports(data.deportes) })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setSports(null)
        setError(cause instanceof ApiError && cause.status === 401 ? "Inicia sesión para cargar los deportes." : "No se pudieron cargar los deportes.")
      })
    return () => { controller.abort(); window.removeEventListener("auth-change", invalidate) }
  }, [revision])
  function retry() { setSports(null); setError(""); setRevision((value) => value + 1) }
  return { sports, error, retry }
}
