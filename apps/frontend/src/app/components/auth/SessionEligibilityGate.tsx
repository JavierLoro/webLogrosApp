"use client"

import { usePathname, useRouter } from "next/navigation"
import { createContext, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { ApiError } from "@/lib/api"
import { authDestination, clearAuthCache, getAuthSession, logoutAuthSession } from "@/lib/authSession"
import { AccountMediaProvider } from "@/app/components/media/MediaProvider"
import Header from "@/app/components/Header"
import { startAuthSync } from "@/lib/authEvents"
import { clearStoredMedia } from "@/lib/browserStorage"

const PUBLIC = new Set(["/", "/login", "/register"])
type Status = "loading" | "anonymous" | "eligible" | "pending" | "identity-pending" | "error"
const IdentitySetupContext = createContext(false)
export const useIdentitySetupRequired = () => useContext(IdentitySetupContext)
type SessionGateValue = { status: Status; validatedPath: string; session: Awaited<ReturnType<typeof getAuthSession>>; revision: number; error?: string; retry: () => void }
const SessionGateContext = createContext<SessionGateValue>({ status: "loading", validatedPath: "", session: null, revision: 0, retry: () => {} })
export const useSessionGate = () => useContext(SessionGateContext)

export function SessionEligibilityGate({ children }: { children: ReactNode }) {
  useEffect(() => startAuthSync(), [])
  const pathname = usePathname()
  const router = useRouter()
  const [check, setCheck] = useState<{ path: string; status: Status; error?: string }>({ path: "", status: "loading" })
  const [session, setSession] = useState<Awaited<ReturnType<typeof getAuthSession>>>(null)
  const [revision, setRevision] = useState(0)
  const sequence = useRef(0)
  const membershipKey = useRef("")
  const refresh = useCallback(async () => {
    const current = ++sequence.current
    setCheck({ path: pathname, status: "loading" })
    try {
      const session = await getAuthSession()
      if (current !== sequence.current) return
      if (!session) {
        setSession(null)
        clearStoredMedia()
        clearAuthCache()
        setCheck({ path: pathname, status: "anonymous" })
        if (!PUBLIC.has(pathname)) router.replace("/login")
      } else if (session.ageCheckRequired !== false) {
        setSession(null)
        clearStoredMedia()
        clearAuthCache()
        setCheck({ path: pathname, status: "pending" })
        if (pathname !== "/age-check") router.replace("/age-check")
      } else if (session.identitySetupRequired !== false) {
        setSession(null)
        clearStoredMedia()
        clearAuthCache(); setCheck({ path: pathname, status: "identity-pending" }); if (pathname !== "/perfil") router.replace("/perfil")
      } else {
        const nextMembershipKey = JSON.stringify(session)
        if (membershipKey.current && membershipKey.current !== nextMembershipKey) setRevision(value => value + 1)
        membershipKey.current = nextMembershipKey
        setSession(session)
        setCheck({ path: pathname, status: "eligible" })
        if (pathname === "/age-check") router.replace(authDestination(session))
      }
    } catch (cause) {
      if (current !== sequence.current) return
      setSession(null)
      clearAuthCache()
      setCheck({ path: pathname, status: "error", error: cause instanceof ApiError ? cause.message : "No se pudo comprobar la sesión." })
    }
  }, [pathname, router])

  useEffect(() => {
    let disposed = false
    queueMicrotask(() => { if (!disposed) void refresh() })
    const invalidate = () => { setSession(null); setRevision(value => value + 1); void refresh() }
    const onAuth = invalidate
    const onVisibility = () => { if (document.visibilityState === "visible") invalidate() }
    window.addEventListener("auth-change", onAuth)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      disposed = true
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Es un contador de peticiones, no una referencia al DOM.
      sequence.current++
      window.removeEventListener("auth-change", onAuth)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [refresh])

  // Una comprobación de la ruta anterior nunca monta los hijos de la nueva ruta.
  const status = check.path === pathname ? check.status : "loading"
  const workspacePath = pathname.startsWith("/equipos/") || pathname === "/comunidad" || pathname.startsWith("/comunidad/")
  const gateValue = { status, validatedPath: check.path, session, revision, error: check.error, retry: () => void refresh() }
  if (PUBLIC.has(pathname)) return <SessionGateContext.Provider value={gateValue}>{pathname === "/" && (status === "eligible" || status === "anonymous") ? <Header /> : null}{children}</SessionGateContext.Provider>
  if (pathname === "/age-check" && status === "pending") return <SessionGateContext.Provider value={gateValue}>{children}</SessionGateContext.Provider>
  if (pathname === "/perfil" && status === "identity-pending") return <IdentitySetupContext.Provider value><SessionGateContext.Provider value={gateValue}>{children}</SessionGateContext.Provider></IdentitySetupContext.Provider>
  if (status === "error" && !workspacePath) return (
    <main className="grid min-h-dvh place-items-center bg-[var(--lb-color-bg-deep)] p-6 text-[var(--lb-color-text-primary)]">
      <section className="max-w-md">
        <h1 className="text-xl font-bold">No se pudo comprobar la sesión</h1>
        <p role="alert" className="mt-2">{check.error}</p>
        <div className="mt-5 flex flex-wrap gap-4">
          <button className="min-h-12 rounded-[var(--lb-radius-control)] bg-[var(--lb-color-accent)] px-4 py-2 text-white" onClick={() => void refresh()}>Reintentar</button>
          <button className="min-h-12 underline" onClick={async () => {
            try { await logoutAuthSession(); router.replace("/login") }
            catch { setCheck({ path: pathname, status: "error", error: "No se pudo cerrar la sesión. Inténtalo de nuevo." }) }
          }}>Cerrar sesión</button>
        </div>
      </section>
    </main>
  )
  if (status !== "eligible" && workspacePath) return <SessionGateContext.Provider value={gateValue}><AccountMediaProvider><Header />{children}</AccountMediaProvider></SessionGateContext.Provider>
  if (status !== "eligible" || pathname === "/age-check") return <main className="grid min-h-dvh place-items-center bg-[var(--lb-color-bg-deep)] p-6 text-[var(--lb-color-text-primary)]"><p role="status">Comprobando tu sesión…</p></main>
  return <SessionGateContext.Provider value={gateValue}><AccountMediaProvider><Header />{children}</AccountMediaProvider></SessionGateContext.Provider>
}
