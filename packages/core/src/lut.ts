export interface Lut { size: number; /** RGBA bytes, red changing fastest. */ data: Uint8Array<ArrayBuffer> }

/** Reads a 3D colour table in the .cube format. */
export function parseCube(text: string): Lut {
  let size = 0
  const values: number[] = []
  let low = [0, 0, 0]
  let high = [1, 1, 1]
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('TITLE')) continue
    const parts = line.split(/\s+/)
    if (parts[0] === 'LUT_3D_SIZE') size = Number(parts[1])
    else if (parts[0] === 'LUT_1D_SIZE') throw new Error('Only 3D .cube files are supported.')
    else if (parts[0] === 'DOMAIN_MIN') low = parts.slice(1).map(Number)
    else if (parts[0] === 'DOMAIN_MAX') high = parts.slice(1).map(Number)
    else if (parts.length >= 3 && parts.every((p) => Number.isFinite(Number(p)))) values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]))
  }
  if (size < 2 || size > 65 || values.length !== size ** 3 * 3) throw new Error('This .cube file is damaged or not supported.')
  const data = new Uint8Array(size ** 3 * 4)
  for (let i = 0; i < size ** 3; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, (values[i * 3 + c]! - low[c]!) / (high[c]! - low[c]!))) * 255)
    data[i * 4 + 3] = 255
  }
  return { size, data }
}
