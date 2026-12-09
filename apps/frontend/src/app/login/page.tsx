// 📚 "use client": marca este archivo como CLIENT COMPONENT → se ejecuta en el navegador
//    del visitante. Necesario porque usa estado y eventos del navegador, que no existen
//    en un Server Component (que corre en el servidor).
"use client"

import { Suspense, useRef, useState } from "react"
import Link from "next/link"
// 📚 useRouter (de next/navigation): permite navegar por código desde un Client Component.
import { useRouter, useSearchParams } from "next/navigation"
import { AuthError, AuthField, AuthFormHeader, AuthSubmitButton, PasswordField } from "@/app/components/auth/AuthFields"
import { AuthLayout } from "@/app/components/auth/AuthLayout"
import { apiFetch, ApiError } from "@/lib/api"
import type { LoginResponse } from "@/types/api"
import { authDestination, clearAuthCache } from "@/lib/authSession"

function RegistrationNotice() {
  const showNotice = useSearchParams().get("registro") === "1"
  if (!showNotice) return null
  return (
    <p role="status" className="mt-4 text-sm leading-5 text-[var(--lb-color-text-secondary)]">
      Puedes intentar iniciar sesión con tu correo y contraseña.
    </p>
  )
}

export default function LoginPage() {
  const router = useRouter()
  // 📚 useState: React re-renderiza el componente cuando cambian estos valores. Cada input
  //    es "controlado": su value viene del estado y onChange lo actualiza.
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  async function handleSubmit(e: React.FormEvent) {
    // 📚 preventDefault evita que el form recargue la página (comportamiento HTML por defecto).
    e.preventDefault()
    if (submittingRef.current) return

    submittingRef.current = true
    setError("")
    setSubmitting(true)

    try {
      const data = await apiFetch<LoginResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      })
      clearAuthCache()
      window.dispatchEvent(new Event("auth-change"))
      router.push(authDestination(data))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo conectar con el servidor")
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      ariaLabelledBy="login-heading"
      asideTitle={<>Mismo deporte.<br />Más logros.</>}
      asideCopy="Tu equipo, sus hitos y todo lo que habéis conseguido juntos."
      footer={<p>¿Aún no tienes cuenta? <Link href="/register" className="font-semibold text-[var(--lb-color-accent-hover)] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--lb-color-focus)]">Regístrate</Link></p>}
    >
      <AuthFormHeader id="login-heading" title="Bienvenido de nuevo" subtitle="Entra en tu equipo y sigue sumando." />
      <Suspense fallback={null}>
        <RegistrationNotice />
      </Suspense>

      <form onSubmit={handleSubmit} aria-busy={submitting}>
        <AuthField
            id="login-email"
            name="email"
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tu@email.com"
            autoComplete="email"
            inputMode="email"
            aria-describedby={error ? "login-error" : undefined}
            disabled={submitting}
            required
          />

        <PasswordField
            id="login-password"
            name="password"
            label="Contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Tu contraseña"
            autoComplete="current-password"
            aria-describedby={error ? "login-error" : undefined}
            disabled={submitting}
            required
          />

        {error ? <AuthError id="login-error">{error}</AuthError> : null}

        <AuthSubmitButton submitting={submitting} idleLabel="Entrar" busyLabel="Entrando…" />
      </form>
    </AuthLayout>
  )
}
