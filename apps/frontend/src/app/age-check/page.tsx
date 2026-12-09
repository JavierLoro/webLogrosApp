"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { AuthError, AuthField, AuthFormHeader, AuthSubmitButton } from "@/app/components/auth/AuthFields"
import { AuthLayout } from "@/app/components/auth/AuthLayout"
import { apiFetch, ApiError } from "@/lib/api"
import { authDestination, clearAuthCache, getAuthSession, logoutAuthSession } from "@/lib/authSession"

export default function AgeCheckPage() {
  const router = useRouter()
  const [birthDate, setBirthDate] = useState("")
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [logoutError, setLogoutError] = useState("")
  const lock = useRef(false)
  useEffect(() => { const clear = () => setBirthDate(""); window.addEventListener("pagehide", clear); return () => window.removeEventListener("pagehide", clear) }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (lock.current || !(event.currentTarget as HTMLFormElement).reportValidity()) return
    lock.current = true; setSubmitting(true); setError(""); clearAuthCache()
    try {
      await apiFetch<void>("/api/auth/age-check", { method: "POST", body: JSON.stringify({ birthDate }) })
      setBirthDate("")
      const session = await getAuthSession()
      if (!session) { router.replace("/login"); return }
      if (session.ageCheckRequired !== false) throw new Error("pending")
      window.dispatchEvent(new Event("auth-change"))
      router.replace(authDestination(session))
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "No se pudo comprobar la fecha. Inténtalo de nuevo.")
    } finally { lock.current = false; setSubmitting(false) }
  }

  async function logout() {
    try { await logoutAuthSession(); setBirthDate(""); router.replace("/login") } catch { setLogoutError("No se pudo cerrar la sesión. Inténtalo de nuevo.") }
  }

  return <AuthLayout ariaLabelledBy="age-check-heading" asideTitle={<>Confirma tu edad.</>} asideCopy="Necesitamos confirmar que cumples la edad mínima para usar LockerBoard." footer={<button type="button" onClick={logout} className="font-semibold text-[var(--lb-color-accent-hover)] underline">Cerrar sesión</button>}>
    <AuthFormHeader id="age-check-heading" title="Confirma tu edad" subtitle="Debes tener al menos 16 años. Usaremos esta fecha solo para comprobar el acceso." />
    <form onSubmit={submit} aria-busy={submitting}>
      <AuthField id="age-check-birth-date" name="birthDate" label="Fecha de nacimiento" type="date" style={{ colorScheme: "dark" }} value={birthDate} onChange={event => setBirthDate(event.target.value)} autoComplete="off" max={new Date().toISOString().slice(0, 10)} required aria-describedby={error ? "age-check-error" : undefined} disabled={submitting} />
      {error ? <AuthError id="age-check-error">{error}</AuthError> : null}
      {logoutError ? <AuthError id="age-check-logout-error">{logoutError}</AuthError> : null}
      <AuthSubmitButton submitting={submitting} idleLabel="Continuar" busyLabel="Comprobando…" />
    </form>
  </AuthLayout>
}
