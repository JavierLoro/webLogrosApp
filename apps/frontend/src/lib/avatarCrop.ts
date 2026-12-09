export type ImageHeader = { width: number; height: number; type: "image/png" | "image/jpeg" }
const invalid = () => new Error("Elige un JPEG o PNG estático válido.")
function dimensions(width: number, height: number, type: ImageHeader["type"]): ImageHeader {
  if (!width || !height || width * height > 24_000_000) throw new Error("La imagen no puede superar los 24 megapíxeles.")
  return { width, height, type }
}

// Leer las cabeceras antes de decodificar evita reservar un bitmap desproporcionado.
export function avatarHeader(bytes: Uint8Array): ImageHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 33 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
    let header: ImageHeader | undefined
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = view.getUint32(offset)
      if (length > bytes.length - offset - 12) throw invalid()
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
      if (offset === 8 && (type !== "IHDR" || length !== 13)) throw invalid()
      if (type === "IHDR") {
        if (header || length !== 13) throw invalid()
        header = dimensions(view.getUint32(offset + 8), view.getUint32(offset + 12), "image/png")
      }
      if (type === "acTL") throw new Error("Los PNG animados no están permitidos.")
      if (type === "IEND") { if (!header || length !== 0 || offset + 12 !== bytes.length) throw invalid(); return header }
      offset += length + 12
    }
    throw invalid()
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    let header: ImageHeader | undefined
    for (let offset = 2; offset + 1 < bytes.length;) {
      if (bytes[offset++] !== 255) throw invalid()
      while (bytes[offset] === 255) offset++
      const marker = bytes[offset++]
      if (marker === 217 || marker === 218) { if (header) return header; throw invalid() }
      if (marker === 1 || marker >= 208 && marker <= 215) continue
      if (offset + 2 > bytes.length) throw invalid()
      const length = view.getUint16(offset)
      if (length < 2 || offset + length > bytes.length) throw invalid()
      if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)) {
        if (length < 8) throw invalid()
        header = dimensions(view.getUint16(offset + 5), view.getUint16(offset + 3), "image/jpeg")
      }
      offset += length
    }
  }
  throw invalid()
}

export function cropGeometry(width: number, height: number, zoom: number, x: number, y: number) {
  const shortest = Math.min(width, height)
  const side = shortest / Math.max(1, Math.min(shortest, zoom))
  return { sx: Math.max(0, Math.min(width - side, (width - side) * Math.max(0, Math.min(1, x)))), sy: Math.max(0, Math.min(height - side, (height - side) * Math.max(0, Math.min(1, y)))), side, output: Math.max(1, Math.min(256, Math.floor(side))) }
}
