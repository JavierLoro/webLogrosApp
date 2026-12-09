"use client"

import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { AchievementMedia } from "@/app/components/team/AchievementMedia"
import { PageHeader } from "@/app/components/team/PageHeader"
import { TeamSurface } from "@/app/components/team/TeamPrimitives"
import { useTeamContext } from "@/app/components/team/TeamShell"
import MaterialIcon from "@/app/components/ui/icons/MaterialIcon"
import { ApiError, apiFetch } from "@/lib/api"
import { ImageUploader } from "@/app/components/media/ImageUploader"
import { useResourceMedia } from "@/app/components/media/MediaProvider"
import { mediaEndpoint } from "@/lib/media"
import type { AchievementDraft, AchievementDraftFields } from "@/types/api"
import { LevelsEditor } from "./LevelFields"
import {
  draftFields,
  prepareAchievementSubmission,
  type AchievementFormValues,
  type AchievementFormErrors,
  type AchievementFormRole,
  emptyLevels,
} from "./formModel"

type CriterionRow = {
  id: number
  value: string
}

const fieldClass = "min-h-11 w-full rounded-[var(--lb-radius-control)] border border-[var(--team-line)] bg-[var(--team-surface-low)] px-3 py-2 text-sm text-[var(--team-text)] outline-none placeholder:text-[var(--team-muted)] focus-visible:border-[var(--lb-color-focus)] focus-visible:ring-1 focus-visible:ring-[var(--lb-color-focus)]"
const errorFieldClass = "border-[var(--lb-color-danger)]"

export default function NuevoLogroPage() {
  const { slug } = useParams<{ slug: string }>()
  return <AchievementEditor key={slug} slug={slug} />
}

function AchievementEditor({ slug }: { slug: string }) {
  const router = useRouter()
  const { team, me } = useTeamContext()
  const searchParams = useSearchParams()
  const requestedDraftId = searchParams.get("borrador")
  const [draft, setDraft] = useState<AchievementDraft | null>(null)
  const role: AchievementFormRole = draft ? draft.purpose === "DIRECT" ? "TEAM_ADMIN" : "PLAYER" : me.role
  const isTeamAdmin = role === "TEAM_ADMIN"
  const [nombre, setNombre] = useState("")
  const [descripcion, setDescripcion] = useState("")
  const [puntos, setPuntos] = useState("")
  const [categoria, setCategoria] = useState("")
  const [kind, setKind] = useState<"STANDARD" | "PROGRESSIVE" | "LEVELLED">("STANDARD")
  const [levels, setLevels] = useState(emptyLevels)
  const [scope, setScope] = useState<"PERMANENT" | "SEASONAL">("PERMANENT")
  const [targetValue, setTargetValue] = useState("")
  const [isSecret, setIsSecret] = useState(false)
  const [criteria, setCriteria] = useState<CriterionRow[]>([{ id: 1, value: "" }])
  const [fieldErrors, setFieldErrors] = useState<AchievementFormErrors>({})
  const [submitError, setSubmitError] = useState("")
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(!!requestedDraftId)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState("")
  const loadedId = useRef<string | null>(null)
  const knownFields = useRef("")
  const lastSubmission = useRef<{ borradorId: string; version: number } | null>(null)
  const initialValues: AchievementFormValues = { nombre: "", descripcion: "", puntos: "", categoria: "", kind: "STANDARD", scope: "PERMANENT", targetValue: "", levels: emptyLevels(), isSecret: false, criterios: [""] }
  const values: AchievementFormValues = { nombre, descripcion, puntos, categoria, kind, scope, targetValue, levels, isSecret, criterios: criteria.map(criterion => criterion.value) }
  const [savedForm, setSavedForm] = useState(JSON.stringify(initialValues))
  const dirty = JSON.stringify(values) !== savedForm
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const api = `/api/equipos/${encodeURIComponent(slug)}`
  const resource = draft?.status === "DRAFT" ? { kind: "borradores" as const, id: draft.id } : null
  const media = useResourceMedia(resource, false)
  const nextCriterionId = useRef(2)
  const submissionPending = useRef(false)
  const submitting = useRef(false)
  const actionNoun = isTeamAdmin ? "Crear logro" : "Proponer logro"
  const submitLabel = isTeamAdmin ? "Crear logro" : "Enviar propuesta"

  const applyDraft = useCallback((row: AchievementDraft) => {
    setDraft(row); loadedId.current = row.id; knownFields.current = JSON.stringify(row.fields)
    if (row.status !== "DRAFT") return
    const fields = row.fields
    const loaded: AchievementFormValues = { nombre: fields.nombre ?? "", descripcion: fields.descripcion ?? "", puntos: fields.puntos?.toString() ?? "", categoria: fields.categoria ?? "", kind: fields.kind ?? "STANDARD", scope: fields.scope ?? "PERMANENT", targetValue: fields.targetValue?.toString() ?? "", levels: fields.levels?.map(row => ({ level: row.level, targetValue: String(row.targetValue), totalPoints: String(row.totalPoints) })) ?? emptyLevels(), isSecret: fields.isSecret ?? false, criterios: fields.criterios?.length ? fields.criterios : [""] }
    setNombre(loaded.nombre); setDescripcion(loaded.descripcion); setPuntos(loaded.puntos); setCategoria(loaded.categoria)
    setKind(loaded.kind!); setScope(loaded.scope!); setTargetValue(loaded.targetValue!); setIsSecret(loaded.isSecret!)
    setLevels(loaded.levels!)
    setCriteria(loaded.criterios.map((value, index) => ({ id: index + 1, value })))
    nextCriterionId.current = loaded.criterios.length + 1
    setSavedForm(JSON.stringify(loaded)); setConflict(false); setSubmitError("")
  }, [])

  useEffect(() => {
    if (!requestedDraftId || loadedId.current === requestedDraftId) return
    const controller = new AbortController()
    setLoading(true)
    apiFetch<AchievementDraft>(`${api}/borradores/${encodeURIComponent(requestedDraftId)}`, { signal: controller.signal }).then(row => { if (!controller.signal.aborted) applyDraft(row) }).catch(cause => { if (!controller.signal.aborted) setSubmitError(cause instanceof Error ? cause.message : "No se pudo recuperar el borrador.") }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [requestedDraftId, api, applyDraft])

  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) event.preventDefault() }
    const click = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest?.("a[href]") as HTMLAnchorElement | null
      if (!dirtyRef.current || !anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.target === "_blank" || anchor.download || anchor.href === window.location.href) return
      if (!window.confirm("Hay cambios sin guardar. ¿Salir del editor?")) { event.preventDefault(); event.stopPropagation() }
    }
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    const editorUrl = window.location.href
    const editorHistoryState: unknown = window.history.state
    const traverse = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType === "traverse" && event.cancelable && dirtyRef.current && !window.confirm("Hay cambios sin guardar. ¿Salir del editor?")) event.preventDefault()
    }
    const pop = (event: PopStateEvent) => {
      if (!dirtyRef.current || window.location.href === editorUrl) return
      if (!window.confirm("Hay cambios sin guardar. ¿Salir del editor?")) {
        // Restaurar la entrada antes del listener de Next mantiene el editor y su texto.
        event.stopImmediatePropagation()
        window.history.pushState(editorHistoryState, "", editorUrl)
      }
    }
    window.addEventListener("beforeunload", unload)
    document.addEventListener("click", click, true)
    navigation?.addEventListener("navigate", traverse)
    if (!navigation) window.addEventListener("popstate", pop, true)
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", click, true); navigation?.removeEventListener("navigate", traverse); window.removeEventListener("popstate", pop, true) }
  }, [requestedDraftId])

  const synchronizeImageVersion = useCallback(async () => {
    if (!loadedId.current) return
    try {
      const row = await apiFetch<AchievementDraft>(`${api}/borradores/${loadedId.current}`)
      if (row.status === "DRAFT" && JSON.stringify(row.fields) !== knownFields.current) { setConflict(true); setSubmitError("El borrador cambió en otra pestaña. Tus cambios siguen aquí."); return }
      setDraft(row)
    } catch (cause) { setSubmitError(cause instanceof Error ? cause.message : "No se pudo actualizar la versión del borrador.") }
  }, [api])

  async function saveDraft(finalFields?: AchievementDraftFields) {
    if (submissionPending.current || lastSubmission.current || conflict || loading || (requestedDraftId && !draft) || (isTeamAdmin && me.role !== "TEAM_ADMIN")) throw new Error("No se puede guardar en el estado actual.")
    submissionPending.current = true; setSaving(true); setSubmitError(""); setNotice("")
    try {
      const fields = finalFields ?? draftFields(role, values)
      let version = draft?.version
      if (draft) {
        const current = await apiFetch<AchievementDraft>(`${api}/borradores/${draft.id}`)
        if (current.status !== "DRAFT" || JSON.stringify(current.fields) !== knownFields.current) throw new ApiError("El borrador cambió. Tus cambios locales se conservan; recarga para usar la versión del servidor.", 409)
        version = current.version
      }
      const row = draft
        ? await apiFetch<AchievementDraft>(`${api}/borradores/${draft.id}`, { method: "PATCH", body: JSON.stringify({ version, fields }) })
        : await apiFetch<AchievementDraft>(`${api}/borradores`, { method: "POST", body: JSON.stringify({ purpose: isTeamAdmin ? "DIRECT" : "PROPOSAL", fields }) })
      loadedId.current = row.id; knownFields.current = JSON.stringify(row.fields); setDraft(row); setSavedForm(JSON.stringify(values)); setNotice("Borrador guardado")
      const params = new URLSearchParams(searchParams.toString()); params.set("borrador", row.id)
      window.history.replaceState(null, "", `?${params}`)
      return row
    } catch (cause) {
      if (draft && cause instanceof ApiError && cause.status === 409) setConflict(true)
      setSubmitError(cause instanceof Error ? cause.message : "No se pudo guardar el borrador.")
      throw cause
    } finally { submissionPending.current = false; setSaving(false) }
  }

  function clearFieldError(field: keyof AchievementFormErrors) {
    setFieldErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  function updateCriterion(id: number, value: string) {
    setCriteria((current) => current.map((criterion) => criterion.id === id ? { ...criterion, value } : criterion))
    clearFieldError("criterios")
  }

  function addCriterion() {
    if (criteria.length >= 10) return
    setCriteria((current) => [...current, { id: nextCriterionId.current++, value: "" }])
    clearFieldError("criterios")
  }

  function removeCriterion(id: number) {
    setCriteria((current) => {
      if (current.length === 1) return [{ ...current[0], value: "" }]
      return current.filter((criterion) => criterion.id !== id)
    })
    clearFieldError("criterios")
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submissionPending.current || submitting.current) return
    if (draft?.hasCommunitySource && !draft.sourceConfiguration) { setSubmitError("Recarga el borrador para recuperar la configuración de origen."); return }

    const prepared = prepareAchievementSubmission(role, values)

    if ((draft?.moderatedFields?.includes("NOMBRE") && !nombre.trim()) || (draft?.moderatedFields?.includes("DESCRIPCION") && !descripcion.trim()) || (draft?.moderatedFields?.includes("CRITERIOS") && !criteria.some(row => row.value.trim()))) { setSubmitError("Corrige los campos retirados antes de enviar."); return }

    if (!prepared.ok) {
      setFieldErrors(prepared.errors)
      setSubmitError("Revisa los campos indicados antes de continuar.")
      return
    }

    if (!lastSubmission.current && (!draft || conflict || !media.entry?.state?.imageReady || media.entry.state.busy || media.entry.uploading || media.entry.recoveringUntil)) return

    setFieldErrors({})
    setSubmitError("")
    submitting.current = true
    setSaving(true)
    try {
      let body = lastSubmission.current
      if (!body) {
        const state = await media.refresh()
        if (!state?.imageReady || state.busy) throw new Error("La imagen debe estar lista y sin cambios activos antes de enviar.")
        const saved = await saveDraft(prepared.body)
        body = { borradorId: saved.id, version: saved.version }
      }
      setSaving(true); submissionPending.current = true; lastSubmission.current = body
      const result = await apiFetch<{ id: number }>(`${api}/${prepared.endpoint}`, {
        method: "POST",
        body: JSON.stringify(body),
      })
      dirtyRef.current = false
      router.push(prepared.endpoint === "logros" ? `/equipos/${slug}/logros/${result.id}?compartir=1` : `/equipos/${slug}/solicitudes?pestana=propuestas`)
    } catch (cause: unknown) {
      setSubmitError(submissionErrorMessage(cause, isTeamAdmin))
      if (cause instanceof ApiError && cause.status < 500) lastSubmission.current = null
    } finally {
      submissionPending.current = false
      submitting.current = false
      setSaving(false)
    }
  }

  if (loading) return <div className="p-[var(--lb-page-gutter)]" role="status">Cargando borrador…</div>
  if (draft && draft.status !== "DRAFT") return <div className="p-[var(--lb-page-gutter)]"><TeamSurface><h1 className="team-display text-2xl font-bold">{draft.status === "DISCARDED" ? "Borrador descartado" : draft.purpose === "DIRECT" ? "Logro publicado" : "Propuesta enviada"}</h1><Link className="mt-4 inline-flex min-h-11 items-center underline" href={draft.resultId ? draft.purpose === "DIRECT" ? `/equipos/${slug}/logros/${draft.resultId}` : `/equipos/${slug}/solicitudes?tipo=propuesta&detalle=${draft.resultId}` : `/equipos/${slug}/solicitudes?pestana=borradores`}>Ver resultado</Link></TeamSurface></div>
  const blockedFieldsComplete = !draft?.moderatedFields?.some(field => field === "NOMBRE" ? !nombre.trim() : field === "DESCRIPCION" ? !descripcion.trim() : !criteria.some(row => row.value.trim()))
  const canSubmit = !!lastSubmission.current || (!(draft?.hasCommunitySource && !draft.sourceConfiguration) && blockedFieldsComplete && prepareAchievementSubmission(role, values).ok && !!media.entry?.state?.imageReady && !media.entry.state.busy && !media.entry.uploading && !media.entry.recoveringUntil && !media.entry.error && !conflict && !(isTeamAdmin && me.role !== "TEAM_ADMIN"))

  const criteriaEditor = (
    <CriteriaEditor
      rows={criteria}
      error={fieldErrors.criterios}
      required={!isTeamAdmin}
      onAdd={addCriterion}
      onChange={updateCriterion}
      onRemove={removeCriterion}
    />
  )

  return (
    <div className="w-full px-[var(--lb-page-gutter)] py-[var(--lb-page-gutter)]">
      <PageHeader
        breadcrumbs={[
          { label: team.nombre, href: `/equipos/${slug}` },
          { label: "Logros", href: `/equipos/${slug}/logros` },
          { label: actionNoun },
        ]}
        title={actionNoun}
        actions={(
          <Link
            href={`/equipos/${slug}/logros`}
            className="inline-flex min-h-10 items-center gap-2 rounded-[var(--lb-radius-control)] px-2 text-sm font-semibold text-[var(--team-muted)] hover:text-[var(--team-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
          >
            <span aria-hidden="true">←</span> Volver al catálogo
          </Link>
        )}
      />

      <div className="mt-3 grid items-start gap-[var(--lb-panel-gap)] xl:grid-cols-[minmax(0,69fr)_minmax(18rem,29fr)]">
        <form onSubmit={submit} noValidate aria-label={actionNoun}>
          <TeamSurface className="overflow-hidden p-0">

            <div className="p-[var(--lb-panel-padding)]">
              {!isTeamAdmin && draft?.sourceConfiguration ? <section className="mb-4 border-b border-[var(--team-line)] pb-4"><h2 className="font-semibold">Configuración de origen</h2><p className="mt-2 text-sm">{draft.sourceConfiguration.scope === "SEASONAL" ? "Por temporada" : "Permanente"} · {draft.sourceConfiguration.kind === "LEVELLED" ? "Por niveles" : `${draft.sourceConfiguration.puntos} puntos`}</p>{draft.sourceConfiguration.levels?.map(level => <p className="mt-1 text-sm" key={level.level}>{({ BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino" })[level.level]} · Meta {level.targetValue} · {level.totalPoints} puntos</p>)}</section> : null}
              {draft?.hasCommunitySource && !draft.sourceConfiguration ? <p role="alert" className="mb-4">No se pudo cargar la configuración de origen. <button type="button" className="min-h-11 underline" onClick={async () => { if (dirty && !window.confirm("Se sustituirán tus cambios locales. ¿Recargar?")) return; try { applyDraft(await apiFetch<AchievementDraft>(`${api}/borradores/${draft.id}`)) } catch (cause) { setSubmitError(cause instanceof Error ? cause.message : "No se pudo recargar.") } }}>Recargar borrador</button></p> : null}
              {draft?.moderatedFields?.length ? <p role="status" className="mb-4">Corrige el contenido retirado: {draft.moderatedFields.map(value => ({ NOMBRE: "nombre", DESCRIPCION: "descripción", CRITERIOS: "criterios" })[value]).join(", ")}.</p> : null}
              {submitError ? (
                <div role="alert" className="mb-4 rounded-[var(--lb-radius-control)] border border-[var(--lb-color-danger)] bg-[var(--lb-color-danger-surface)] px-4 py-3 text-sm text-[var(--lb-color-danger)]">
                  {submitError}
                  <Link className="ml-3 inline-flex min-h-11 items-center underline" href={`/equipos/${slug}/solicitudes?pestana=borradores`}>Ver borradores</Link>
                  {conflict && draft ? <button type="button" className="mt-2 block min-h-11 underline" onClick={async () => { if (window.confirm("¿Recargar el borrador y sustituir tus cambios locales?")) { try { applyDraft(await apiFetch<AchievementDraft>(`${api}/borradores/${draft.id}`)) } catch (cause) { setSubmitError(cause instanceof Error ? cause.message : "No se pudo recargar.") } } }}>Recargar borrador</button> : null}
                </div>
              ) : null}

              <fieldset disabled={saving || !!lastSubmission.current} className={`grid gap-5 ${isTeamAdmin ? "lg:grid-cols-[minmax(0,59fr)_minmax(15rem,39fr)]" : ""}`}>
                <div className="space-y-5">
                  <TextField
                    id="achievement-name"
                    label="Nombre del logro"
                    value={nombre}
                    error={fieldErrors.nombre}
                    maxLength={120}
                    required
                    placeholder="Ej. Organizador nato"
                    onChange={(value) => {
                      setNombre(value)
                      clearFieldError("nombre")
                    }}
                  />

                  <TextAreaField
                    id="achievement-description"
                    label="Descripción"
                    value={descripcion}
                    error={fieldErrors.descripcion}
                    maxLength={1000}
                    required={!isTeamAdmin}
                    placeholder="Explica qué reconoce este logro y por qué importa al equipo."
                    onChange={(value) => {
                      setDescripcion(value)
                      clearFieldError("descripcion")
                    }}
                  />

                  {isTeamAdmin ? criteriaEditor : null}
                </div>

                <div className="space-y-5">
                  {isTeamAdmin ? (
                    <>
                    <AdminMetadata
                      hidePoints={kind === "LEVELLED"}
                      puntos={puntos}
                      categoria={categoria}
                      errors={fieldErrors}
                      onPointsChange={(value) => {
                        setPuntos(value)
                        clearFieldError("puntos")
                      }}
                      onCategoryChange={(value) => {
                        setCategoria(value)
                        clearFieldError("categoria")
                      }}
                    />
                    <div className="space-y-4">
                      <label className="block text-sm font-semibold text-[var(--team-text)]">Tipo de logro<select className={`mt-2 ${fieldClass}`} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}><option value="STANDARD">Estándar</option><option value="PROGRESSIVE">Progresivo</option><option value="LEVELLED">Por niveles</option></select></label>
                      {kind === "LEVELLED" ? <LevelsEditor levels={levels} onChange={setLevels} error={fieldErrors.levels} /> : null}
                      {kind === "PROGRESSIVE" ? <div><label className="block text-sm font-semibold text-[var(--team-text)]" htmlFor="achievement-target">Objetivo</label><input id="achievement-target" type="number" min="1" max="2147483647" step="1" value={targetValue} onChange={(event) => { setTargetValue(event.target.value); clearFieldError("targetValue") }} aria-invalid={Boolean(fieldErrors.targetValue)} aria-describedby={fieldErrors.targetValue ? "achievement-target-error" : undefined} className={`mt-2 ${fieldClass}`} />{fieldErrors.targetValue ? <FieldError id="achievement-target-error">{fieldErrors.targetValue}</FieldError> : null}</div> : null}
                      <label className="block text-sm font-semibold text-[var(--team-text)]">Ámbito<select className={`mt-2 ${fieldClass}`} value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}><option value="PERMANENT">Permanente</option><option value="SEASONAL">Por temporada</option></select></label>
                      <label className="flex min-h-11 items-center gap-3 text-sm text-[var(--team-text)]"><input type="checkbox" checked={isSecret} onChange={(event) => setIsSecret(event.target.checked)} className="size-4 accent-[var(--team-primary)]" /><span>Logro secreto</span></label>
                    </div>
                    </>
                  ) : criteriaEditor}
                </div>
              </fieldset>
              <div className="mt-6"><ImageUploader resource={resource} disabled={saving || !!lastSubmission.current || conflict || (requestedDraftId !== null && !draft) || (isTeamAdmin && me.role !== "TEAM_ADMIN")} name={nombre} ensureResource={async () => ({ kind: "borradores", id: (await saveDraft()).id })} onReady={synchronizeImageVersion} /></div>
              {notice ? <p role="status" className="mt-3 text-sm text-[var(--team-muted)]">{notice}</p> : null}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-[var(--team-line)] bg-[var(--team-surface-low)] px-[var(--lb-panel-padding)] py-3 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={saving || !!lastSubmission.current || conflict || (requestedDraftId !== null && !draft) || (isTeamAdmin && me.role !== "TEAM_ADMIN")}
                onClick={() => { void saveDraft().catch(() => {}) }}
                className="inline-flex min-h-11 items-center justify-center rounded-[var(--lb-radius-control)] border border-[var(--team-outline-strong)] px-5 py-2 text-sm font-semibold text-[var(--team-text)] hover:bg-[var(--team-surface-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
              >
                Guardar borrador
              </button>
              <button
                type="submit"
                disabled={saving || !canSubmit}
                aria-busy={saving}
                className="inline-flex min-h-11 items-center justify-center rounded-[var(--lb-radius-control)] bg-[var(--team-primary)] px-5 py-2 text-sm font-semibold text-white hover:bg-[var(--lb-color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)] disabled:cursor-wait disabled:opacity-60"
              >
                {saving ? (isTeamAdmin ? "Creando…" : "Enviando…") : lastSubmission.current ? "Reintentar envío" : submitLabel}
              </button>
            </div>
          </TeamSurface>
        </form>

        <aside className="grid gap-[var(--lb-panel-gap)] xl:sticky xl:top-4" aria-label="Vista previa">
          <AchievementPreview
            role={role}
            nombre={nombre}
            descripcion={descripcion}
            puntos={kind === "LEVELLED" ? levels[3].totalPoints : puntos}
            levelled={kind === "LEVELLED"}
            categoria={categoria}
            src={resource && media.entry?.state?.imageReady ? `${mediaEndpoint(slug, resource)}?v=${encodeURIComponent(media.entry.state.imageVersion ?? "ready")}` : undefined}
          />
        </aside>
      </div>
    </div>
  )
}

type TextFieldProps = {
  id: string
  label: string
  value: string
  error?: string
  maxLength: number
  required?: boolean
  placeholder: string
  onChange: (value: string) => void
}

function TextField({ id, label, value, error, maxLength, required = false, placeholder, onChange }: TextFieldProps) {
  const helpId = `${id}-help`
  const errorId = `${id}-error`

  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold text-[var(--team-text)]">
        {label}{required ? <span className="ml-1 text-[var(--team-primary)]" aria-hidden="true">*</span> : <span className="ml-1 text-xs font-normal text-[var(--team-muted)]">(opcional)</span>}
      </label>
      <input
        id={id}
        name={id}
        type="text"
        value={value}
        required={required}
        maxLength={maxLength}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : helpId}
        placeholder={placeholder}
        className={`mt-2 ${fieldClass} ${error ? errorFieldClass : ""}`.trim()}
        onChange={(event) => onChange(event.target.value)}
      />
      <div id={helpId} className="mt-1 flex justify-end text-[0.6875rem] text-[var(--team-muted)]">
        <span className="font-[var(--lb-font-data)] tabular-nums">{value.length}/{maxLength}</span>
      </div>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  )
}

function TextAreaField({ id, label, value, error, maxLength, required = false, placeholder, onChange }: TextFieldProps) {
  const helpId = `${id}-help`
  const errorId = `${id}-error`

  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold text-[var(--team-text)]">
        {label}{required ? <span className="ml-1 text-[var(--team-primary)]" aria-hidden="true">*</span> : <span className="ml-1 text-xs font-normal text-[var(--team-muted)]">(opcional)</span>}
      </label>
      <textarea
        id={id}
        name={id}
        value={value}
        required={required}
        maxLength={maxLength}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : helpId}
        placeholder={placeholder}
        className={`mt-2 min-h-24 resize-y ${fieldClass} ${error ? errorFieldClass : ""}`.trim()}
        onChange={(event) => onChange(event.target.value)}
      />
      <div id={helpId} className="mt-1 flex justify-end text-[0.6875rem] text-[var(--team-muted)]">
        <span className="font-[var(--lb-font-data)] tabular-nums">{value.length}/{maxLength}</span>
      </div>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  )
}

type CriteriaEditorProps = {
  rows: CriterionRow[]
  error?: string
  required: boolean
  onAdd: () => void
  onChange: (id: number, value: string) => void
  onRemove: (id: number) => void
}

function CriteriaEditor({ rows, error, required, onAdd, onChange, onRemove }: CriteriaEditorProps) {
  return (
    <fieldset aria-describedby={error ? "criteria-error" : undefined}>
      <legend className="text-sm font-semibold text-[var(--team-text)]">
        Criterios{required ? <span className="ml-1 text-[var(--team-primary)]" aria-hidden="true">*</span> : <span className="ml-1 text-xs font-normal text-[var(--team-muted)]">(opcionales)</span>}
      </legend>
      <div className="mt-2 grid gap-2">
        {rows.map((criterion, index) => (
          <div key={criterion.id} className="grid grid-cols-[2rem_minmax(0,1fr)_2.75rem] items-center gap-2">
            <span className="grid size-8 place-items-center rounded-full border border-[var(--team-line)] bg-[var(--team-surface-strong)] font-[var(--lb-font-data)] text-xs text-[var(--team-muted)]" aria-hidden="true">{index + 1}</span>
            <label className="min-w-0">
              <span className="sr-only">Criterio {index + 1}</span>
              <input
                type="text"
                value={criterion.value}
                maxLength={300}
                required={required && index === 0}
                aria-invalid={Boolean(error)}
                placeholder="Describe un criterio verificable"
                className={`${fieldClass} ${error ? errorFieldClass : ""}`.trim()}
                onChange={(event) => onChange(criterion.id, event.target.value)}
              />
            </label>
            <button
              type="button"
              onClick={() => onRemove(criterion.id)}
              className="grid size-11 place-items-center rounded-[var(--lb-radius-control)] text-[var(--lb-color-danger)] hover:bg-[var(--lb-color-danger-surface)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)]"
              aria-label={`Eliminar criterio ${index + 1}`}
            >
              <MaterialIcon name="close" className="size-5" />
            </button>
          </div>
        ))}
      </div>
      {error ? <FieldError id="criteria-error">{error}</FieldError> : null}
      <div className="mt-3 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onAdd}
          disabled={rows.length >= 10}
          className="inline-flex min-h-10 items-center gap-2 rounded-[var(--lb-radius-control)] border border-[var(--team-outline-strong)] px-3 py-2 text-sm font-semibold text-[var(--team-text)] hover:bg-[var(--team-surface-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lb-color-focus)] disabled:opacity-50"
        >
          <span aria-hidden="true">+</span> Añadir criterio
        </button>
        <span className="font-[var(--lb-font-data)] text-[0.6875rem] tabular-nums text-[var(--team-muted)]">{rows.length}/10</span>
      </div>
    </fieldset>
  )
}

type AdminMetadataProps = {
  hidePoints: boolean
  puntos: string
  categoria: string
  errors: AchievementFormErrors
  onPointsChange: (value: string) => void
  onCategoryChange: (value: string) => void
}

function AdminMetadata({ puntos, categoria, errors, onPointsChange, onCategoryChange, hidePoints }: AdminMetadataProps) {
  return (
    <fieldset className="rounded-[var(--lb-radius-control)] border border-[var(--team-line)] bg-[var(--team-surface-low)] p-4">
      <legend className="px-1 text-sm font-semibold text-[var(--team-text)]">Datos de catálogo</legend>
      {!hidePoints ? <div>
        <label htmlFor="achievement-points" className="text-sm font-semibold text-[var(--team-text)]">Puntos <span className="text-[var(--team-primary)]" aria-hidden="true">*</span></label>
        <input
          id="achievement-points"
          name="achievement-points"
          type="number"
          min="0"
          step="1"
          inputMode="numeric"
          value={puntos}
          required
          aria-invalid={Boolean(errors.puntos)}
          aria-describedby={errors.puntos ? "achievement-points-error" : undefined}
          placeholder="Ej. 40"
          className={`mt-2 ${fieldClass} ${errors.puntos ? errorFieldClass : ""}`.trim()}
          onChange={(event) => onPointsChange(event.target.value)}
        />
        {errors.puntos ? <FieldError id="achievement-points-error">{errors.puntos}</FieldError> : null}
      </div> : null}

      <div className="mt-5">
        <label htmlFor="achievement-category" className="text-sm font-semibold text-[var(--team-text)]">Categoría <span className="ml-1 text-xs font-normal text-[var(--team-muted)]">(opcional)</span></label>
        <input
          id="achievement-category"
          name="achievement-category"
          type="text"
          value={categoria}
          maxLength={80}
          aria-invalid={Boolean(errors.categoria)}
          aria-describedby={errors.categoria ? "achievement-category-error" : undefined}
          placeholder="Ej. Equipo"
          className={`mt-2 ${fieldClass} ${errors.categoria ? errorFieldClass : ""}`.trim()}
          onChange={(event) => onCategoryChange(event.target.value)}
        />
        {errors.categoria ? <FieldError id="achievement-category-error">{errors.categoria}</FieldError> : null}
      </div>
    </fieldset>
  )
}

function AchievementPreview({ role, nombre, descripcion, puntos, categoria, src, levelled }: { role: AchievementFormRole; nombre: string; descripcion: string; puntos: string; categoria: string; src?: string; levelled: boolean }) {
  const isTeamAdmin = role === "TEAM_ADMIN"
  const displayName = nombre.trim() || "Nombre del logro"
  const displayDescription = descripcion.trim() || "La descripción aparecerá aquí mientras preparas el contenido."

  return (
    <TeamSurface>
      <p className="team-display text-lg font-extrabold text-[var(--team-text)]">Vista previa {isTeamAdmin ? "del logro" : "de la propuesta"}</p>
      <div className="mt-3 overflow-hidden rounded-[var(--lb-radius-control)] border border-[var(--team-line)] bg-[var(--team-surface-low)]">
        <div className="relative">
          <AchievementMedia name={nombre} src={src} variant="landscape" className="rounded-none" />
          {!isTeamAdmin ? (
            <span className="absolute left-2 top-2 rounded-[var(--lb-radius-status)] border border-[color:color-mix(in_srgb,var(--lb-color-proposal)_45%,transparent)] bg-[var(--lb-color-warning-surface)] px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-[var(--lb-color-proposal)]">Propuesta</span>
          ) : null}
        </div>
        <div className="p-3">
          {isTeamAdmin && categoria.trim() ? <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-[var(--team-primary)]">{categoria.trim()}</p> : null}
          <h2 className="team-display mt-1 text-xl font-extrabold leading-tight text-[var(--team-text)]">{displayName}</h2>
          <p className="mt-2 text-sm leading-5 text-[var(--team-muted)]">{displayDescription}</p>
          {isTeamAdmin && puntos.trim() ? <p className="mt-4 border-t border-[var(--team-line)] pt-3 font-[var(--lb-font-data)] text-lg font-semibold tabular-nums text-[var(--team-text)]">{levelled ? "Hasta " : ""}{puntos} <span className="text-xs font-normal text-[var(--team-muted)]">pts</span></p> : null}
        </div>
      </div>
    </TeamSurface>
  )
}

function FieldError({ id, children }: { id: string; children: string }) {
  return <p id={id} className="mt-1 text-xs leading-5 text-[var(--lb-color-danger)]">{children}</p>
}

function submissionErrorMessage(cause: unknown, isTeamAdmin: boolean) {
  if (!(cause instanceof ApiError)) return isTeamAdmin ? "No se pudo crear el logro. Inténtalo de nuevo." : "No se pudo enviar la propuesta. Inténtalo de nuevo."
  if (cause.status === 401) return "Tu sesión ha caducado. Inicia sesión de nuevo para continuar."
  if (cause.status === 403) return isTeamAdmin ? "Ya no tienes permisos para crear logros en este equipo." : "Ya no puedes proponer logros en este equipo."
  if (cause.status === 400) return "Revisa los campos: alguno no cumple los límites permitidos."
  if (cause.status === 409) return "La operación entra en conflicto con el estado actual. Recarga la página antes de reintentarlo."
  return cause.message || (isTeamAdmin ? "No se pudo crear el logro." : "No se pudo enviar la propuesta.")
}
