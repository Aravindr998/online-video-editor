import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { clipSpeed, framesAt, sourceAt, sourceRange, type Asset, type Clip, type Fps } from '@editor/core'
import { getPeaks, getThumbnail, onStrips } from '../engine/strips.ts'
import { PEAK_CHUNK, PEAKS_PER_SECOND } from '../engine/strips-format.ts'

interface Props {
  clip: Clip; fps: Fps; asset: Asset; audio: boolean; scale: number; height: number
  /** The part of the clip to draw, in pixels from its start. */
  from: number; to: number
}

/** Thumbnails or waveform for the part of a clip that is on screen, however long the clip is. */
export const ClipStrip = memo(function ClipStrip({ clip, fps, asset, audio, scale, height, from, to }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [version, redraw] = useState(0)
  useEffect(() => {
    // Several thumbnails can arrive between two frames of the screen; draw them together.
    let waiting = 0
    const stop = onStrips(() => { waiting ||= requestAnimationFrame(() => { waiting = 0; redraw((n) => n + 1) }) })
    return () => { stop(); cancelAnimationFrame(waiting) }
  }, [])

  const width = Math.ceil(to - from)

  // Drawn only when the picture itself changes, not when the clip moves: that keeps dragging smooth.
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || width <= 0) return
    const ratio = devicePixelRatio
    el.width = width * ratio
    el.height = height * ratio
    const context = el.getContext('2d')!
    context.scale(ratio, ratio)
    const speed = clipSpeed(clip)
    /** The moment of the recording under a pixel, and the reverse. Clips may play fast, backwards or along a curve. */
    const toSecond = (x: number) => sourceAt(clip, (x + from) / scale, fps) / 1e6
    const toX = (second: number) => framesAt(clip, second * 1e6, fps) * scale - from

    if (audio) {
      context.fillStyle = '#7fd0b5'
      let known = NaN
      let data: Float32Array | null = null
      for (let x = 0; x < width; x++) {
        const [a, b] = [toSecond(x), toSecond(x + 1)]
        let peak = 0
        const count = Math.max(1, Math.round(Math.abs(b - a) * PEAKS_PER_SECOND))
        for (let i = 0; i < count; i++) {
          const bucket = Math.floor(Math.min(a, b) * PEAKS_PER_SECOND) + i
          if (bucket < 0) continue
          const chunk = Math.floor(bucket / (PEAK_CHUNK * PEAKS_PER_SECOND))
          if (chunk !== known) { known = chunk; data = getPeaks(asset.id, chunk * PEAK_CHUNK) }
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
    const draw = (second: number, start: number, end: number) => {
      const image = getThumbnail(asset.id, second)
      if (!image) return
      // Repeat it up to the next thumbnail, which is then drawn over any excess.
      for (let x = start; x < end; x += tile) {
        context.drawImage(image, crop.x * image.width, crop.y * image.height, crop.w * image.width, crop.h * image.height, x, 0, tile, height)
      }
    }
    // A frozen frame is the same picture all along.
    if (speed === 0) return draw(Math.floor(clip.sourceInUs / 250_000) / 4, -(from % tile), width)
    const [earliest, latest] = sourceRange(clip, fps)
    const pxPerSecond = (clip.durationFrames * scale * 1e6) / (latest - earliest)
    const spacing = [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600].find((s) => s * pxPerSecond >= tile) ?? 1800
    const [a, b] = [toSecond(0), toSecond(width)]
    const [low, high] = [Math.max(0, Math.floor(Math.min(a, b) / spacing)), Math.ceil(Math.max(a, b) / spacing)]
    // From left to right, whichever way the clip plays.
    if (speed > 0) for (let i = low; i < high; i++) draw(i * spacing, toX(i * spacing), toX((i + 1) * spacing))
    else for (let i = high - 1; i >= low; i--) draw(i * spacing, toX((i + 1) * spacing), toX(i * spacing))
  }, [clip.sourceInUs, clip.durationFrames, clip.speed, clip.curve, clip.role, clip.crop, fps, asset, audio, scale, height, from, to, width, version])

  return width > 0 ? <canvas ref={canvas} style={{ left: from, width }} /> : null
})
