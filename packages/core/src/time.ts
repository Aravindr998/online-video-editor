import type { Fps } from './model.ts'

export const framesToUs = (frames: number, fps: Fps) => Math.round((frames * fps.den * 1e6) / fps.num)
export const usToFrames = (us: number, fps: Fps) => Math.round((us * fps.num) / (fps.den * 1e6))

const STANDARD_RATES: Fps[] = [
  { num: 24000, den: 1001 }, { num: 24, den: 1 }, { num: 25, den: 1 },
  { num: 30000, den: 1001 }, { num: 30, den: 1 }, { num: 48, den: 1 }, { num: 50, den: 1 },
  { num: 60000, den: 1001 }, { num: 60, den: 1 },
]

/** Livestreams often report odd averages (59.6 fps after dropped frames). Snap to a real rate. */
export function snapFps(value: number): Fps {
  if (!Number.isFinite(value) || value <= 0) return { num: 30, den: 1 }
  if (value > 61) return { num: 60, den: 1 }
  let best = STANDARD_RATES[0]!
  for (const rate of STANDARD_RATES) {
    if (Math.abs(rate.num / rate.den - value) < Math.abs(best.num / best.den - value)) best = rate
  }
  return best
}

export function formatTime(us: number): string {
  const ms = Math.max(0, Math.round(us / 1000))
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`
}

/** Accepts "1:23:45.5", "23:45" or "95". Returns null when it isn't a time. */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':')
  if (parts.length > 3 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p))) return null
  return Math.round(parts.reduce((total, p) => total * 60 + Number(p), 0) * 1e6)
}
