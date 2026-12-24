import type { TextBlock, TextStyle } from '@editor/core'

/** Fonts that cover the scripts most display fonts lack. The browser falls through them word by word. */
const FALLBACK = '"Baloo Chettan 2", "Baloo Thambi 2", "Baloo 2", "Noto Sans Malayalam", "Noto Sans Tamil", "Noto Sans Devanagari", system-ui, sans-serif'
/**
 * In a worker, Chrome never looks at a font string again: used once before its font has loaded, it shows the
 * fallback for ever. A made-up last family makes the string new. Call this after adding fonts.
 */
let version = 0
export const fontsChanged = () => { version++ }
export const cssFont = (style: TextStyle, size: number) => `800 ${size}px "${style.font}", ${FALLBACK}, "v${version}"`

export const textKey = (text: TextBlock, scale: number, shadow = 0) => JSON.stringify([text, scale, shadow])

interface Placed { text: string; state: TextBlock['words'][number]['state']; x: number; width: number }

/** Breaks words into centred lines. Sizes are in output pixels. */
function layOut(block: TextBlock, scale: number) {
  const { style } = block
  const size = style.size * scale
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  context.font = cssFont(style, size)
  const space = context.measureText(' ').width
  const lines: { words: Placed[]; width: number }[] = [{ words: [], width: 0 }]
  for (const word of block.words) {
    const breaks = word.text.endsWith('\n')
    const text = style.uppercase ? word.text.trimEnd().toLocaleUpperCase() : word.text.trimEnd()
    const width = context.measureText(text).width
    let line = lines.at(-1)!
    if (line.words.length && line.width + space + width > block.maxWidth * scale) lines.push(line = { words: [], width: 0 })
    if (text) {
      const x = line.words.length ? line.width + space : 0
      line.words.push({ text, state: word.state, x, width })
      line.width = x + width
    }
    if (breaks) lines.push({ words: [], width: 0 })
  }
  const lineHeight = size * 1.2
  const pad = Math.ceil(style.outline * scale + size * 0.35)
  const inner = Math.max(1, ...lines.map((l) => l.width))
  return { lines, size, lineHeight, pad, inner, width: Math.ceil(inner + pad * 2), height: Math.ceil(lines.length * lineHeight + pad * 2) }
}

/** Size of the drawn text in canvas pixels, including the room around it. */
export function measureText(block: TextBlock) {
  const { width, height, pad } = layOut(block, 1)
  return { width: width - pad, height: height - pad }
}

export function drawText(block: TextBlock, scale: number): OffscreenCanvas | null {
  const { style, mode } = block
  if (!block.words.some((w) => w.state !== 'hidden')) return null
  const { lines, size, lineHeight, pad, inner, width, height } = layOut(block, scale)
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.font = cssFont(style, size)
  context.textBaseline = 'middle'
  context.lineJoin = 'round'
  const place = (visit: (word: Placed, x: number, y: number) => void) => lines.forEach((line, i) => {
    const left = pad + (inner - line.width) / 2
    for (const word of line.words) if (word.state !== 'hidden') visit(word, left + word.x, pad + (i + 0.5) * lineHeight)
  })

  if (style.background) {
    context.fillStyle = style.background
    lines.forEach((line, i) => {
      if (!line.words.length) return
      context.beginPath()
      context.roundRect(pad + (inner - line.width) / 2 - size * 0.25, pad + i * lineHeight - 1, line.width + size * 0.5, lineHeight + 2, size * 0.15)
      context.fill()
    })
  }
  if (mode === 'box') {
    context.fillStyle = style.highlight
    place((word, x, y) => {
      if (word.state !== 'current') return
      context.beginPath()
      context.roundRect(x - size * 0.14, y - lineHeight * 0.5, word.width + size * 0.28, lineHeight, size * 0.18)
      context.fill()
    })
  }
  if (style.shadow) {
    context.shadowColor = `rgba(0, 0, 0, ${style.shadow})`
    context.shadowBlur = size * 0.12
    context.shadowOffsetY = size * 0.05
  }
  if (style.outline) {
    context.strokeStyle = style.outlineColor
    context.lineWidth = style.outline * scale * 2
    place((word, x, y) => context.strokeText(word.text, x, y))
    context.shadowColor = 'transparent'
  }
  place((word, x, y) => {
    const lit = mode === 'highlight' || mode === 'words' ? word.state === 'current' : mode === 'karaoke' && word.state !== 'normal'
    context.fillStyle = lit ? style.highlight : style.color
    context.fillText(word.text, x, y)
  })
  return canvas
}
