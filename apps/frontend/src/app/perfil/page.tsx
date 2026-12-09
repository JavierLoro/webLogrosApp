"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { OnboardingHeader } from "@/app/components/onboarding/OnboardingHeader"
import { apiFetch, ApiError } from "@/lib/api"
import styles from "./profile.module.css"
import { AvatarEditor } from "@/app/components/media/AvatarEditor"
import { notifyProfileUpdated, sameIdentityUpdate } from "@/lib/authEvents"
import { useAccountMediaRecovery } from "@/app/components/media/MediaProvider"
import { useIdentitySetupRequired } from "@/app/components/auth/SessionEligibilityGate"
import { authDestination, getAuthSession, logoutAuthSession } from "@/lib/authSession"

type Membership = { team: { slug: string; nombre: string; identityDisplayMode: "ALIAS" | "NAMES" }; showSecondSurname: boolean; role: "PLAYER" | "TEAM_ADMIN"; displayName: string | null }
type Profile = { id: number; email: string; firstName: string | null; lastName: string | null; globalAlias: string | null; firstSurname: string | null; secondSurname: string | null; identitySetupRequired?: boolean; memberships: Membership[] }
const asError = (cause: unknown) => cause instanceof ApiError ? cause : new ApiError("No se pudo completar la petición. Comprueba la conexión e inténtalo de nuevo.", 500)

export default function ProfilePage() {
  const router = useRouter()
  const completingIdentity = useIdentitySetupRequired()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [version, setVersion] = useState(0)
  const mediaRecovery = useAccountMediaRecovery()
  useEffect(() => {
    let controller: AbortController | undefined
    let identity: number | null = null
    const load = () => {
      controller?.abort()
      controller = new AbortController()
      const signal = controller.signal
      apiFetch<Profile>("/api/auth/profile", { signal, cache: "no-store" }).then(value => {
        if (signal.aborted) return
        identity = value.id; setProfile(value)
      }).catch((cause: unknown) => { if (!signal.aborted) setError(asError(cause)) })
    }
    const changed = (event?: Event) => {
      if (event && identity !== null && sameIdentityUpdate(event, identity)) return
      identity = null; setProfile(null); setError(null); load()
    }
    load()
    window.addEventListener("auth-change", changed)
    return () => { controller?.abort(); window.removeEventListener("auth-change", changed) }
  }, [version])
  async function finishSetup(signal: AbortSignal) {
    const session = await getAuthSession()
    if (signal.aborted) return
    if (!session) throw new ApiError("Tu sesión ha caducado.", 401)
    if (session.ageCheckRequired === false && session.identitySetupRequired !== false) throw new ApiError("No se pudo confirmar tu identidad. Vuelve a intentarlo.", 503)
    window.dispatchEvent(new Event("auth-change"))
    router.replace(authDestination(session))
  }
  return <div className={styles.page}>{!completingIdentity && <OnboardingHeader />}<main className={styles.main}>
    {completingIdentity ? <button className={styles.back} onClick={async () => {
      try { await logoutAuthSession(); router.replace("/login") }
      catch (cause) { setError(asError(cause)) }
    }}>Cerrar sesión</button> : <Link href="/equipos" className={styles.back}>← Mis equipos</Link>}
    <header className={styles.heading}><h1>{completingIdentity ? "Completa tu perfil" : "Mi perfil"}</h1></header>
    {error ? <div className={styles.panel}><Feedback error={error} />{error.status !== 401 && <button className={styles.button} onClick={() => { setError(null); setVersion(v => v + 1); mediaRecovery.retry() }}>Reintentar</button>}</div>
      : profile === null ? <div className={styles.panel} role="status">Cargando tu perfil…</div>
      : <div className={styles.columns}>
        <PersonalDetails key={profile.id} profile={profile} completingIdentity={completingIdentity} onSaved={async (saved, signal) => {
          if (completingIdentity) await finishSetup(signal)
          else { setProfile(current => current?.id === saved.id ? { ...current, ...saved } : current); notifyProfileUpdated(saved.id) }
        }} />
        {!completingIdentity && <section className={styles.panel} aria-labelledby="aliases-title"><h2 id="aliases-title">Alias por equipo</h2>
          {profile.memberships.length === 0 ? <p className={styles.empty}>Todavía no perteneces a ningún equipo. <Link href="/unirse">Unirse a un equipo</Link></p> : <div className={styles.aliases}>{profile.memberships.map(membership => <AliasForm key={`${profile.id}:${membership.team.slug}`} userId={profile.id} membership={membership} globalAlias={profile.globalAlias ?? ""} globalName={[profile.firstName, profile.firstSurname, membership.showSecondSurname ? profile.secondSurname : null].filter(Boolean).join(" ")} />)}</div>}
        </section>}
      </div>}
  </main></div>
}
function PersonalDetails({ profile, completingIdentity, onSaved }: { profile: Profile; completingIdentity: boolean; onSaved: (profile: Profile, signal: AbortSignal) => Promise<void> }) {
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const [firstName, setFirstName] = useState(profile.firstName ?? "")
  const [globalAlias, setGlobalAlias] = useState(profile.globalAlias ?? "")
  const [firstSurname, setFirstSurname] = useState(profile.firstSurname ?? "")
  const [secondSurname, setSecondSurname] = useState(profile.secondSurname ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [saved, setSaved] = useState(false)
  const lock = useRef(false)
  const changed = firstName.trim() !== (profile.firstName ?? "") || globalAlias.trim() !== (profile.globalAlias ?? "") || firstSurname.trim() !== (profile.firstSurname ?? "") || secondSurname.trim() !== (profile.secondSurname ?? "")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    lock.current = true; setBusy(true); setError(null); setSaved(false)
    const controller = new AbortController(); request.current = controller
    try {
      const result = await apiFetch<Profile>("/api/auth/profile", { method: "PATCH", signal: controller.signal, body: JSON.stringify({ firstName: firstName.trim(), globalAlias: globalAlias.trim(), firstSurname: firstSurname.trim(), secondSurname: secondSurname.trim() }) })
      if (controller.signal.aborted) return
      await onSaved(result, controller.signal)
      if (controller.signal.aborted) return
      setFirstName(result.firstName ?? ""); setGlobalAlias(result.globalAlias ?? ""); setFirstSurname(result.firstSurname ?? ""); setSecondSurname(result.secondSurname ?? ""); setSaved(true)
    } catch (cause) { if (!controller.signal.aborted) setError(asError(cause)) } finally { lock.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  return <section className={styles.panel} aria-labelledby="personal-title"><h2 id="personal-title">Datos personales</h2>
    {!completingIdentity && <AvatarEditor userId={profile.id} name={[profile.firstName, profile.firstSurname].filter(Boolean).join(" ")} />}
    <form onSubmit={submit} className={styles.form}>
      <label htmlFor="profile-email">Correo electrónico<input id="profile-email" type="email" value={profile.email} readOnly autoComplete="email" /></label>
      <fieldset disabled={busy}>
        <label htmlFor="first-name">Nombre<input id="first-name" name="firstName" autoComplete="given-name" required maxLength={80} value={firstName} onChange={event => { setFirstName(event.target.value); setSaved(false) }} /></label>
        <label htmlFor="global-alias">Alias general<input id="global-alias" name="globalAlias" autoComplete="nickname" required maxLength={80} value={globalAlias} onChange={event => { setGlobalAlias(event.target.value); setSaved(false) }} /></label>
        <label htmlFor="first-surname">Primer apellido<input id="first-surname" name="firstSurname" autoComplete="family-name" required maxLength={120} value={firstSurname} onChange={event => { setFirstSurname(event.target.value); setSaved(false) }} /></label>
        <label htmlFor="second-surname">Segundo apellido (opcional)<input id="second-surname" name="secondSurname" autoComplete="off" maxLength={120} value={secondSurname} onChange={event => { setSecondSurname(event.target.value); setSaved(false) }} /></label>
        {profile.lastName && !profile.firstSurname ? <label>Apellidos anteriores<input value={profile.lastName} readOnly /></label> : null}
        <button className={styles.button} disabled={(!changed && !completingIdentity) || !firstName.trim() || !globalAlias.trim() || !firstSurname.trim()}>{busy ? "Guardando…" : completingIdentity ? "Continuar" : "Guardar datos personales"}</button>
      </fieldset><Feedback error={error} saved={saved ? "Datos personales guardados." : undefined} />
    </form></section>
}
function AliasForm({ membership, globalName, globalAlias, userId }: { membership: Membership; globalName: string; globalAlias: string; userId: number }) {
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const [alias, setAlias] = useState(membership.displayName ?? "")
  const [persisted, setPersisted] = useState(membership.displayName ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [saved, setSaved] = useState(false)
  const lock = useRef(false)
  const id = `alias-${membership.team.slug}`
  const shownName = membership.team.identityDisplayMode === "NAMES" ? globalName : alias.trim() || globalAlias || `Miembro ${userId}`
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    lock.current = true; setBusy(true); setError(null); setSaved(false)
    const controller = new AbortController(); request.current = controller
    try {
      const result = await apiFetch<{ displayName: string | null }>(`/api/equipos/${encodeURIComponent(membership.team.slug)}/mi-alias`, { method: "PATCH", signal: controller.signal, body: JSON.stringify({ displayName: alias.trim() || null }) })
      if (controller.signal.aborted) return
      setAlias(result.displayName ?? ""); setPersisted(result.displayName ?? ""); setSaved(true)
      notifyProfileUpdated(userId)
    } catch (cause) { if (!controller.signal.aborted) setError(asError(cause)) } finally { lock.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  return <form onSubmit={submit} className={styles.alias} aria-label={`Alias en ${membership.team.nombre}`}>
    <div className={styles.teamHeading}><h3>{membership.team.nombre}</h3><Link href={`/equipos/${encodeURIComponent(membership.team.slug)}`}>Ir al equipo →</Link></div>
    <p className={styles.hint}>{membership.role === "TEAM_ADMIN" ? "Administrador" : "Jugador"}</p>
    <AvatarEditor userId={userId} name={shownName} team={membership.team} />
    <fieldset disabled={busy}>
      <label htmlFor={id}>Alias en {membership.team.nombre}<input id={id} name="displayName" autoComplete="off" maxLength={80} placeholder="Sin alias" value={alias} onChange={event => { setAlias(event.target.value); setSaved(false) }} aria-describedby={`${id}-hint`} /></label>
      <p id={`${id}-hint`} className={styles.hint}>En el equipo: <strong>{shownName}</strong></p>
      <button className={styles.secondary} disabled={alias.trim() === persisted}>{busy ? "Guardando…" : "Guardar alias"}</button>
    </fieldset><Feedback error={error} saved={saved ? `Alias guardado en ${membership.team.nombre}.` : undefined} />
  </form>
}
function Feedback({ error, saved }: { error: ApiError | null; saved?: string }) {
  return <>{error && <div role="alert" className={styles.error}>{error.status === 401 ? <>Tu sesión ha caducado. <Link href="/login">Iniciar sesión</Link></> : error.message}</div>}<p role="status" className={styles.success}>{saved}</p></>
}
