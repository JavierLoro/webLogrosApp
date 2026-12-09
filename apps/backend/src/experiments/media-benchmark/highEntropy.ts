import sharp from "sharp"

// 📚 La semilla y el orden de canales son parte de la receta del corpus de calidad:
// repetirlos permite comparar cargas entre ensayos sin introducir otra imagen.
export async function generateHighEntropyAlphaPng(): Promise<Buffer> {
  const texture = Buffer.alloc(1600 * 1200 * 4)
  let seed = 0x4c425141
  for (let i = 0; i < texture.length; i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
    texture[i] = i % 4 === 3 ? 80 + (seed >>> 0) % 176 : seed & 255
  }
  return sharp(texture, { raw: { width: 1600, height: 1200, channels: 4 } }).png().toBuffer()
}
