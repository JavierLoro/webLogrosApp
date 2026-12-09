"use client"

import { useEffect, useState } from "react"
import { getAuthSession } from "@/lib/authSession"
import type { LoginResponse } from "@/types/api"

export function useAuthSession() {
  const [session, setSession] = useState<LoginResponse | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    let sequence = 0

    async function refresh() {
      const currentSequence = ++sequence
      try {
        const current = await getAuthSession()
        if (active && currentSequence === sequence) setSession(current)
      } catch {
        if (active && currentSequence === sequence) setSession(null)
      } finally {
        if (active && currentSequence === sequence) setLoading(false)
      }
    }

    function changed() { setLoading(true); setSession(null); void refresh() }
    void refresh()
    window.addEventListener("auth-change", changed)
    window.addEventListener("storage", changed)
    return () => {
      active = false
      sequence++
      window.removeEventListener("auth-change", changed)
      window.removeEventListener("storage", changed)
    }
  }, [])

  return { session, loading }
}
