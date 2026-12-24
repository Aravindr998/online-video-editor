import { useEffect, useRef, useState } from 'react'
import type { Asset, Clip, Sequence } from '@editor/core'
import { getPeaks, getThumbnail, onStrips } from '../engine/strips.ts'
import { PEAK_CHUNK, PEAKS_PER_SECOND } from '../engine/strips-format.ts'

interface Props { clip: Clip; sequence: Sequence; asset: Asset; audio: boolean; scale: number; height: number; view: { left: number; width: number } }

/** Thumbnails or waveform for the part of a clip that is on screen, however long the clip is. */
export function ClipStrip({ clip, sequence, asset, audio, scale, height, view }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [, redraw] = useState(0)
  useEffect(() => onStrips(() => redraw((n) => n + 1)), [])

  const left = clip.startFrame * scale
  const from = Math.max(0, view.left - left)
  const to = Math.min(clip.durationFrames * scale, view.left + view.width - left)
  const width = Math.ceil(to - from)

  useEffect(() => {
    const el = canvas.current
    if (!el || width <= 0) return
    const ratio = devicePixelRatio
    el.width = width * ratio
    el.height = height * ratio
    const context = el.getContext('2d')!
    context.scale(ratio, ratio)
    const pxPerSecond = (scale * sequence.fps.num) / sequence.fps.den
    const start = clip.sourceInUs / 1e6
    const toX = (second: number) => (second - start) * pxPerSecond - from
    const first = start + from / pxPerSecond
    const last = start + to / pxPerSecond

    if (audio) {
      context.fillStyle = '#7fd0b5'
      for (let x = 0; x < width; x++) {
        const second = first + x / pxPerSecond
        let peak = 0
        const count = Math.max(1, Math.round(PEAKS_PER_SECOND / pxPerSecond))
        for (let i = 0; i < count; i++) {
          const bucket = Math.floor(second * PEAKS_PER_SECOND) + i
          const chunk = Math.floor(bucket / (PEAK_CHUNK * PEAKS_PER_SECOND))
          const data = getPeaks(asset.id, chunk * PEAK_CHUNK)
          if (data) peak = Math.max(peak, data[bucket - chunk * PEAK_CHUNK * PEAKS_PER_SECOND] ?? 0)
        }
        const size = Math.max(1, Math.min(1, peak) * (height - 6))
        context.fillRect(x, (height - size) / 2, 1, size)
      }
      return
    }
    const crop = clip.role === 'facecam' ? clip.crop : { x: 0, y: 0, w: 1, h: 1 }
    const tile = Math.max(8, height * ((crop.w * asset.width) / (crop.h * asset.height)))
    // Fixed spacing in source time, so thumbnails stay put while trimming and can be reused.
    const spacing = [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600].find((s) => s * pxPerSecond >= tile) ?? 1800
    for (let second = Math.floor(first / spacing) * spacing; second < last; second += spacing) {
      const image = getThumbnail(asset.id, second)
      if (!image) continue
      // Repeat it up to the next thumbnail, which is then drawn over any excess.
      for (let x = toX(second); x < toX(second + spacing); x += tile) {
        context.drawImage(image, crop.x * image.width, crop.y * image.height, crop.w * image.width, crop.h * image.height, x, 0, tile, height)
      }
    }
  })

  return width > 0 ? <canvas ref={canvas} style={{ left: from, width }} /> : null
}
