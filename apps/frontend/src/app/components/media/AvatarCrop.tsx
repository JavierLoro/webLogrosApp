"use client"

import { useEffect, useRef, useState, type RefObject } from "react"
import { avatarHeader, cropGeometry, type ImageHeader } from "@/lib/avatarCrop"
import { validateImage } from "@/lib/media"
import styles from "./avatar.module.css"

export async function prepareAvatar(file: File) {
  const error = validateImage(file)
  if (error) throw new Error(error)
  const header = avatarHeader(new Uint8Array(await file.arrayBuffer()))
  if (header.type !== file.type) throw new Error("El contenido no coincide con el formato del archivo.")
  return header
}
export function AvatarCrop({ file, header, title, opener, onCancel, onSave }: { file: File; header: ImageHeader; title: string; opener: RefObject<HTMLInputElement | null>; onCancel: () => void; onSave: (file: File) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null)
  const [url, setUrl] = useState("")
  const [size, setSize] = useState({ width: header.width, height: header.height })
  const [position, setPosition] = useState({ x: .5, y: .5 })
  const [zoom, setZoom] = useState(1)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const crop = cropGeometry(size.width, size.height, zoom, position.x, position.y)
  useEffect(() => {
    const previous = opener.current
    const element = dialog.current
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl); element?.showModal()
    return () => { element?.close(); URL.revokeObjectURL(objectUrl); if (previous?.isConnected) previous.focus() }
  }, [file, opener])
  const move = (x: number, y: number) => { if (!busy) setPosition(old => ({ x: Math.max(0, Math.min(1, old.x + x)), y: Math.max(0, Math.min(1, old.y + y)) })) }
  async function save() {
    if (!image.current || !ready || busy) return
    pointer.current = null
    setBusy(true); setError("")
    try {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = crop.output
      const context = canvas.getContext("2d")
      if (!context) throw new Error("No se pudo preparar la foto.")
      context.drawImage(image.current, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.output, crop.output)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, header.type, 1))
      if (!blob) throw new Error("No se pudo preparar la foto.")
      onSave(new File([blob], header.type === "image/png" ? "avatar.png" : "avatar.jpg", { type: header.type }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo preparar la foto."); setBusy(false) }
  }
  return <dialog ref={dialog} tabIndex={-1} className={styles.dialog} aria-labelledby="avatar-crop-title" onCancel={event => { event.preventDefault(); if (!busy) onCancel() }} onKeyDown={event => {
    if (event.key !== "Tab") return
    event.preventDefault()
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]'))
    const index = controls.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : (index + 1) % controls.length
    ;(controls[next] ?? event.currentTarget).focus()
  }}>
    <h2 id="avatar-crop-title">{title}</h2>
    <div className={styles.crop} tabIndex={busy ? -1 : 0} role="group" aria-disabled={busy} aria-label="Encuadre de la foto" onKeyDown={event => {
      const delta: Record<string, [number, number]> = { ArrowLeft: [-.04, 0], ArrowRight: [.04, 0], ArrowUp: [0, -.04], ArrowDown: [0, .04] }
      if (delta[event.key]) { event.preventDefault(); move(...delta[event.key]) }
    }} onPointerDown={event => { if (busy) return; event.currentTarget.setPointerCapture(event.pointerId); pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY } }} onPointerUp={() => { pointer.current = null }} onPointerCancel={() => { pointer.current = null }} onPointerMove={event => {
      const previous = pointer.current
      if (busy || !previous || previous.id !== event.pointerId) return
      const pixels = event.currentTarget.clientWidth
      move(size.width > crop.side ? -(event.clientX - previous.x) * crop.side / pixels / (size.width - crop.side) : 0, size.height > crop.side ? -(event.clientY - previous.y) * crop.side / pixels / (size.height - crop.side) : 0)
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={image} src={url || undefined} alt="" draggable={false} onLoad={event => { setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); setReady(true) }} onError={() => setError("No se pudo abrir la imagen.")} style={{ width: `${size.width / crop.side * 100}%`, height: `${size.height / crop.side * 100}%`, left: `${-crop.sx / crop.side * 100}%`, top: `${-crop.sy / crop.side * 100}%` }} />
      <span className={styles.mask} />
    </div>
    <label className={styles.zoom}>Zoom<input aria-label="Zoom de la foto" type="range" min="1" max="3" step="0.01" disabled={busy} value={zoom} onChange={event => { if (!busy) setZoom(Number(event.target.value)) }} /></label>
    <div className={styles.arrows}>{([["Izquierda", -1, 0, "←"], ["Arriba", 0, -1, "↑"], ["Abajo", 0, 1, "↓"], ["Derecha", 1, 0, "→"]] as const).map(([label, x, y, glyph]) => <button key={label} type="button" disabled={busy} aria-label={`Mover encuadre: ${label.toLowerCase()}`} onClick={() => move(x * .04, y * .04)}>{glyph}</button>)}</div>
    {error ? <p role="alert">{error}</p> : null}
    <div className={styles.actions}><button type="button" disabled={busy} onClick={onCancel}>Cancelar</button><button type="button" className={styles.primary} disabled={!ready || busy} onClick={() => void save()}>Guardar foto</button></div>
  </dialog>
}
