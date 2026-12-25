import type { Word } from './model.ts'

/** Loudness of a recording: one value per `LEVEL_SECONDS`, 0–1. */
export const LEVEL_SECONDS = 0.1

export type Reason = 'loud' | 'chat' | 'keyword' | 'laughter' | 'picture'
export interface Suggestion { inUs: number; outUs: number; peakUs: number; score: number; reasons: Reason[] }

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0

/**
 * How far each second stands out from the minutes around it, so a loud game doesn't hide a scream.
 * `floor` is a difference too small to matter: one message in a quiet chat is not a moment.
 */
function standout(perSecond: number[], window: number, floor: number): number[] {
  const result: number[] = []
  let [middle, spread] = [0, 1]
  for (let s = 0; s < perSecond.length; s++) {
    if (s % 10 === 0) {
      const around = perSecond.slice(Math.max(0, s - window), s + window)
      middle = median([...around])
      spread = median(around.map((v) => Math.abs(v - middle)))
    }
    result.push(Math.max(0, (perSecond[s]! - middle) / (spread * 1.5 + middle * 0.1 + floor)))
  }
  return result
}

export interface SuggestInput {
  levels: Float32Array
  /** How sure we are of laughter in each second, 0–1. */
  laughter?: ArrayLike<number>
  /** How much the picture changed in each second, 0–1. */
  changes?: ArrayLike<number>
  /** Messages, in microseconds from the start of the recording. */
  chat?: number[]
  words?: Word[]
  keywords?: string[]
  durationUs: number
  count: number
  /** Seconds kept before and after the moment. */
  before: number
  after: number
}

/** Moments worth checking, best first in time order. Suggestions only: nothing is cut. */
export function suggestHighlights({ levels, laughter, changes, chat, words, keywords, durationUs, count, before, after }: SuggestInput): Suggestion[] {
  const seconds = Math.ceil(durationUs / 1e6)
  const perSecond = Array.from({ length: seconds }, (_, s) => {
    let sum = 0
    const n = Math.round(1 / LEVEL_SECONDS)
    for (let i = 0; i < n; i++) sum += (levels[s * n + i] ?? 0) ** 2
    return Math.sqrt(sum / n)
  })
  const loud = standout(perSecond, 120, 1e-4)
  const chatRate = new Array<number>(seconds).fill(0)
  // Viewers type a few seconds after something happens.
  for (const us of chat ?? []) { const s = Math.floor(us / 1e6) - 5; if (s >= 0 && s < seconds) chatRate[s]!++ }
  const smooth = chatRate.map((_, s) => chatRate.slice(Math.max(0, s - 2), s + 3).reduce((a, b) => a + b, 0) / 5)
  const chatty = chat?.length ? standout(smooth, 300, 0.3) : []
  const said = new Array<number>(seconds).fill(0)
  const wanted = (keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  if (wanted.length) for (const w of words ?? []) if (wanted.some((k) => w.text.toLowerCase().includes(k))) said[Math.min(seconds - 1, Math.floor(w.startUs / 1e6))]! += 6

  const laughs = Array.from({ length: seconds }, (_, s) => { const p = laughter?.[s] ?? 0; return p >= 0.3 ? p * 14 : 0 })
  const picture = changes?.length ? standout(Array.from({ length: seconds }, (_, s) => changes[s] ?? 0), 120, 0.02) : []

  const score = loud.map((v, s) => Math.min(20, v) + Math.min(20, chatty[s] ?? 0) * 1.3 + said[s]! + laughs[s]! + Math.min(12, picture[s] ?? 0) * 0.8)
  const order = score.map((_, s) => s).sort((a, b) => score[b]! - score[a]!)
  const chosen: Suggestion[] = []
  for (const s of order) {
    if (chosen.length >= count || score[s]! < 3) break
    const peakUs = (s + 0.5) * 1e6
    if (chosen.some((c) => peakUs > c.inUs - after * 1e6 && peakUs < c.outUs + before * 1e6)) continue
    const reasons: Reason[] = []
    if (loud[s]! >= 3) reasons.push('loud')
    if ((chatty[s] ?? 0) >= 2) reasons.push('chat')
    if (said[s]) reasons.push('keyword')
    if (laughs[s]) reasons.push('laughter')
    if ((picture[s] ?? 0) >= 3) reasons.push('picture')
    if (!reasons.length) {
      const most = ([['loud', loud[s]!], ['chat', chatty[s] ?? 0], ['picture', picture[s] ?? 0]] as const).reduce((a, b) => (b[1] > a[1] ? b : a))
      reasons.push(most[0])
    }
    chosen.push({
      inUs: Math.round(Math.max(0, s - before) * 1e6), outUs: Math.round(Math.min(durationUs, (s + 1 + after) * 1e6)), peakUs, score: score[s]!, reasons,
    })
  }
  return chosen.sort((a, b) => a.inUs - b.inUs)
}

/** Quiet stretches between two points of a recording, in microseconds. */
export function findSilence(levels: Float32Array, fromUs: number, toUs: number, minimumUs = 600_000, padUs = 120_000): [number, number][] {
  const step = LEVEL_SECONDS * 1e6
  const [first, last] = [Math.ceil(fromUs / step), Math.min(levels.length, Math.floor(toUs / step))]
  const part = Array.from(levels.subarray(first, last)).sort((a, b) => a - b)
  if (!part.length) return []
  // Relative to this stretch: near its quietest level and well under its loud parts.
  const threshold = Math.max(0.003, Math.min(part[Math.floor(part.length * 0.9)]! * 0.12, part[Math.floor(part.length * 0.05)]! * 2.5))
  const found: [number, number][] = []
  let start = -1
  for (let i = first; i <= last; i++) {
    const quiet = i < last && levels[i]! <= threshold
    if (quiet && start < 0) start = i
    if (!quiet && start >= 0) {
      const range: [number, number] = [start * step + padUs, i * step - padUs]
      if (range[1] - range[0] >= minimumUs - 2 * padUs && range[1] > range[0]) found.push(range)
      start = -1
    }
  }
  return found
}

/** Message times from a YouTube live chat file saved by yt-dlp, or any text with a time on each line. */
export function parseChat(text: string): number[] {
  const times: number[] = []
  for (const line of text.split('\n')) {
    const offset = line.match(/"videoOffsetTimeMsec"\s*:\s*"?(\d+)/)
    if (offset) { times.push(Number(offset[1]) * 1000); continue }
    if (line.startsWith('{')) continue
    const clock = line.match(/^\W{0,2}(?:(\d+):)?(\d{1,2}):(\d{2})\b/)
    if (clock) times.push((Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) * 1e6)
  }
  return times.sort((a, b) => a - b)
}
