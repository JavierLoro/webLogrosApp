// 📚 Client Component (igual que login): corre en el navegador porque usa estado y eventos.
"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AuthError, AuthField, AuthFormHeader, AuthSubmitButton, PasswordField } from "@/app/components/auth/AuthFields"
import { AuthLayout } from "@/app/components/auth/AuthLayout"
import { apiFetch, ApiError } from "@/lib/api"
import { isOldEnough } from "@/lib/ageEligibility"

const passwordMismatchError = "Las contraseñas no coinciden."

export default function RegisterPage() {
  const router = useRouter()
  const [firstName, setFirstName] = useState("")
  const [globalAlias, setGlobalAlias] = useState("")
  const [firstSurname, setFirstSurname] = useState("")
  const [secondSurname, setSecondSurname] = useState("")
  const [birthDate, setBirthDate] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [error, setError] = useState("")
  const [invalidField, setInvalidField] = useState<"password" | "confirmPassword" | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [step, setStep] = useState(1)
  const formRef = useRef<HTMLFormElement>(null)
  const previousStep = useRef(step)
  const submittingRef = useRef(false)

  useEffect(() => {
    const clear = () => { setBirthDate(""); setStep(1) }
    window.addEventListener("pagehide", clear)
    return () => window.removeEventListener("pagehide", clear)
  }, [])

  useEffect(() => {
    if (previousStep.current === step) return
    previousStep.current = step
    formRef.current?.querySelector("input")?.focus()
  }, [step])

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (submittingRef.current || !e.currentTarget.reportValidity()) return

    if (step === 1) {
      if (!isOldEnough(birthDate)) {
        setError("Debes tener al menos 16 años para crear una cuenta.")
        return
      }
      setError("")
      setInvalidField(null)
      setStep(2)
      return
    }

    setError("")
    setInvalidField(null)
    const passwordError = [...password].length < 15
      ? "Escribe al menos 15 caracteres."
      : new TextEncoder().encode(password).length > 72
        ? "La contraseña supera los 72 bytes UTF-8. Usa menos caracteres."
        : ""
    const field = passwordError ? "password" : password !== confirmPassword ? "confirmPassword" : null
    if (field) {
      setError(passwordError || passwordMismatchError)
      setInvalidField(field)
      const input = e.currentTarget.elements.namedItem(field)
      if (input instanceof HTMLInputElement) input.focus()
      return
    }

    submittingRef.current = true
    setSubmitting(true)

    try {
      await apiFetch<void>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ firstName, globalAlias, firstSurname, secondSurname: secondSurname || undefined, email, password, birthDate }),
      })
      setBirthDate("")
      router.push("/login?registro=1")
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo conectar con el servidor")
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      ariaLabelledBy="register-heading"
      asideTitle={<>Únete a la<br />comunidad.</>}
      asideCopy="Los logros también se celebran en equipo."
      footer={<p>¿Ya tienes cuenta? <Link href="/login" className="font-semibold text-[var(--lb-color-accent-hover)] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--lb-color-focus)]">Inicia sesión</Link></p>}
    >
      <AuthFormHeader id="register-heading" title="Crea tu cuenta" subtitle="Empieza a formar parte de LockerBoard." />

      <ol aria-label="Pasos del registro" className="mt-6 grid grid-cols-2 gap-3 text-sm">
        {["Datos personales", "Correo y contraseña"].map((label, index) => (
          <li
            key={label}
            aria-current={step === index + 1 ? "step" : undefined}
            className={`border-b-2 pb-2 ${step === index + 1 ? "border-[var(--lb-color-accent)] font-semibold text-[var(--lb-color-text-primary)]" : "border-[var(--lb-color-border)] text-[var(--lb-color-text-secondary)]"}`}
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>
      <p id="register-step-status" role="status" className="sr-only">Paso {step} de 2: {step === 1 ? "Datos personales" : "Correo y contraseña"}</p>

      <form ref={formRef} onSubmit={handleSubmit} aria-busy={submitting} aria-describedby="register-step-status">
        {step === 1 ? <>
        <AuthField
            id="register-first-name"
            name="firstName"
            label="Nombre"
            type="text"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            placeholder="Tu nombre"
            autoComplete="given-name"
            maxLength={80}
            aria-describedby={error ? "register-error" : undefined}
            disabled={submitting}
            required
          />

        <AuthField
            id="register-global-alias"
            name="globalAlias"
            label="Alias general"
            type="text"
            value={globalAlias}
            onChange={(e) => setGlobalAlias(e.target.value)}
            placeholder="Tu alias"
            autoComplete="nickname"
            maxLength={80}
            aria-describedby={error ? "register-error" : undefined}
            disabled={submitting}
            required
          />
        <AuthField id="register-first-surname" name="firstSurname" label="Primer apellido" type="text" value={firstSurname} onChange={e => setFirstSurname(e.target.value)} autoComplete="family-name" maxLength={120} required disabled={submitting} />
        <AuthField id="register-second-surname" name="secondSurname" label="Segundo apellido (opcional)" type="text" value={secondSurname} onChange={e => setSecondSurname(e.target.value)} autoComplete="off" maxLength={120} disabled={submitting} />

        <AuthField
          id="register-birth-date"
          name="birthDate"
          label="Fecha de nacimiento"
          type="date"
          style={{ colorScheme: "dark" }}
          value={birthDate}
          onChange={(e) => setBirthDate(e.target.value)}
          autoComplete="off"
          max={new Date().toISOString().slice(0, 10)}
          aria-describedby={error ? "register-error" : undefined}
          disabled={submitting}
          required
        />

        </> : <>
        <AuthField
            id="register-email"
            name="email"
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tu@email.com"
            autoComplete="email"
            inputMode="email"
            aria-describedby={error ? "register-error" : undefined}
            disabled={submitting}
            required
          />

        <PasswordField
            id="register-password"
            name="password"
            label="Contraseña"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              if (invalidField) {
                setError("")
                setInvalidField(null)
              }
            }}
            placeholder="Crea una contraseña"
            autoComplete="new-password"
            aria-invalid={invalidField === "password" || undefined}
            aria-describedby={invalidField === "password" ? "register-password-requirements register-error" : "register-password-requirements"}
            disabled={submitting}
            required
          />
        <p id="register-password-requirements" className="mt-2 text-sm text-[var(--lb-color-text-secondary)]">
          Mínimo de 15 caracteres y máximo de 72 bytes UTF-8.
        </p>

        <PasswordField
            id="register-confirm-password"
            name="confirmPassword"
            label="Confirmar contraseña"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value)
              if (invalidField === "confirmPassword") {
                setError("")
                setInvalidField(null)
              }
            }}
            placeholder="Repite tu contraseña"
            autoComplete="new-password"
            aria-invalid={invalidField === "confirmPassword" || undefined}
            aria-describedby={invalidField === "confirmPassword" ? "register-error" : undefined}
            disabled={submitting}
            required
          />
        </>}

        {error ? <AuthError id="register-error">{error}</AuthError> : null}

        <AuthSubmitButton submitting={submitting} idleLabel={step === 1 ? "Continuar" : "Crear cuenta"} busyLabel="Creando cuenta…" />
        {step === 2 ? (
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setError("")
              setInvalidField(null)
              setStep(1)
            }}
            className="mt-3 inline-flex min-h-12 w-full items-center justify-center rounded-[var(--lb-radius-control)] border border-[var(--lb-color-border)] px-4 py-3 text-sm font-semibold text-[var(--lb-color-text-primary)] hover:border-[var(--lb-color-border-strong)] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--lb-color-focus)] disabled:cursor-not-allowed disabled:opacity-65"
          >
            Atrás
          </button>
        ) : null}
      </form>
    </AuthLayout>
  )
}
