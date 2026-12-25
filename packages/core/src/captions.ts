import type { CaptionSettings, Clip, Sequence, TextAnimation, TextStyle, Word } from './model.ts'
import { expandCompounds } from './compound.ts'
import { framesAt, sourceAt, sourceRange } from './speed.ts'
import { framesToUs } from './time.ts'

export type Transcripts = Record<string, Word[]>
/** `index` points into the recording's transcript, so a correction can be written back. */
export interface CueWord { text: string; startFrame: number; endFrame: number; assetId: string; index: number }
export interface Cue { startFrame: number; endFrame: number; words: CueWord[] }
export interface CaptionPlan { cues: Cue[]; settings: CaptionSettings }

export const DEFAULT_FONT = 'Montserrat'
const base: TextStyle = {
  font: DEFAULT_FONT, size: 84, color: '#ffffff', highlight: '#ffe03a', outline: 12, outlineColor: '#000000', background: null, shadow: 0.5, uppercase: false,
}
export interface CaptionPreset { id: string; name: string; settings: CaptionSettings }
const preset = (id: string, name: string, style: Partial<TextStyle>, mode: CaptionSettings['mode'], animation: TextAnimation, maxWords: number): CaptionPreset =>
  ({ id, name, settings: { style: { ...base, ...style }, mode, animation, maxWords, y: 0.62 } })

export const CAPTION_PRESETS: CaptionPreset[] = [
  preset('gaming', 'Bold gaming', { font: 'Luckiest Guy', size: 96, uppercase: true, outline: 16 }, 'highlight', 'pop', 3),
  preset('highlight', 'Word highlight', {}, 'highlight', 'pop', 4),
  preset('karaoke', 'Karaoke', { highlight: '#4be38a' }, 'karaoke', 'none', 5),
  preset('box', 'Word box', { highlight: '#7c5cff', outline: 0, shadow: 0.7 }, 'box', 'none', 4),
  preset('reveal', 'Word by word', { size: 92 }, 'words', 'bounce', 3),
  preset('minimal', 'Minimal', { size: 58, outline: 0, background: '#000000b0', shadow: 0 }, 'plain', 'fade', 7),
]

const PAUSE_US = 700_000
const MAX_CHARS = 26

/** The clips whose sound is heard, or failing that, seen. */
function spokenClips(whole: Sequence): Clip[] {
  const sequence = expandCompounds(whole)
  const heard = sequence.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips).filter((c) => c.assetId)
  const clips = heard.length ? heard : (sequence.tracks.find((t) => t.kind === 'video')?.clips ?? [])
  // Nobody can be understood backwards.
  return clips.filter((c) => !c.content && (c.speed ?? 1) > 0).sort((a, b) => a.startFrame - b.startFrame)
}

export function captionCues(sequence: Sequence, transcripts: Transcripts, maxWords: number): Cue[] {
  const cues: Cue[] = []
  for (const clip of spokenClips(sequence)) {
    const words = transcripts[clip.assetId]
    if (!words?.length) continue
    const [, until] = sourceRange(clip, sequence.fps)
    const at = (us: number) => clip.startFrame + Math.round(framesAt(clip, us, sequence.fps))
    let cue: Cue | null = null
    let previous: Word | null = null
    let chars = 0
    for (let index = firstWordAfter(words, clip.sourceInUs); index < words.length; index++) {
      const word = words[index]!
      if (word.startUs >= until) break
      // A word cut in half belongs to the side with most of it.
      const middle = (word.startUs + word.endUs) / 2
      if (middle < clip.sourceInUs || middle >= until || !word.text.trim()) continue
      const isNew: boolean = !cue || !!word.br || cue.words.length >= maxWords || chars + word.text.length > MAX_CHARS
        || word.startUs - previous!.endUs > PAUSE_US || /[.?!।…]$/.test(previous!.text)
      if (isNew) { cue = { startFrame: 0, endFrame: 0, words: [] }; cues.push(cue); chars = 0 }
      const startFrame = Math.max(clip.startFrame, at(word.startUs))
      cue!.words.push({
        text: word.text, startFrame, assetId: clip.assetId, index,
        endFrame: Math.min(clip.startFrame + clip.durationFrames, Math.max(startFrame + 1, at(word.endUs))),
      })
      chars += word.text.length + 1
      previous = word
    }
  }
  cues.sort((a, b) => a.words[0]!.startFrame - b.words[0]!.startFrame)
  // Stay up through short pauses, so captions don't flicker.
  const linger = Math.round((sequence.fps.num / sequence.fps.den) * 0.35)
  cues.forEach((cue, i) => {
    cue.startFrame = cue.words[0]!.startFrame
    cue.endFrame = Math.min(sequence.durationFrames, cue.words.at(-1)!.endFrame + linger, cues[i + 1]?.words[0]!.startFrame ?? Infinity)
  })
  return cues.filter((c) => c.endFrame > c.startFrame)
}

function firstWordAfter(words: Word[], us: number) {
  let [low, high] = [0, words.length]
  while (low < high) {
    const mid = (low + high) >> 1
    if (words[mid]!.endUs <= us) low = mid + 1
    else high = mid
  }
  return low
}

/** Replaces what was known about a stretch of a recording and keeps the rest. */
export function mergeWords(old: Word[], added: Word[], fromUs: number, toUs: number): Word[] {
  const inside = (w: Word) => { const m = (w.startUs + w.endUs) / 2; return m >= fromUs && m < toUs }
  return [...old.filter((w) => !inside(w)), ...added.filter(inside)].sort((a, b) => a.startUs - b.startUs)
}

/** Shortest time a word may be shown. */
const MIN_WORD_US = 40_000
/**
 * Changes when a word is said, by its start, its end or both. The words before and after give way, down to the
 * shortest time a word may take, so the order never changes.
 */
export function retimeWord(words: Word[], index: number, part: 'start' | 'end' | 'move', us: number): Word[] {
  const word = words[index]
  if (!word) return words
  const [previous, next] = [words[index - 1], words[index + 1]]
  const low = previous ? previous.startUs + MIN_WORD_US : 0
  const high = next ? next.endUs - MIN_WORD_US : Infinity
  const clamp = (v: number, from: number, to: number) => Math.round(Math.min(Math.max(from, to), Math.max(from, v)))
  let { startUs, endUs } = word
  if (part === 'start') startUs = clamp(us, low, endUs - MIN_WORD_US)
  else if (part === 'end') endUs = clamp(us, startUs + MIN_WORD_US, high)
  else {
    const length = Math.min(endUs - startUs, high - low)
    startUs = clamp(us, low, high - length)
    endUs = startUs + length
  }
  if (startUs === word.startUs && endUs === word.endUs) return words
  return words.map((w, i) => (i === index ? { ...w, startUs, endUs }
    : w === previous && w.endUs > startUs ? { ...w, endUs: startUs } : w === next && w.startUs < endUs ? { ...w, startUs: endUs } : w))
}

/** Stretches of the recording a Short uses, joined where they touch. */
export function spokenRanges(sequence: Sequence): { assetId: string; fromUs: number; toUs: number }[] {
  const ranges: { assetId: string; fromUs: number; toUs: number }[] = []
  for (const c of spokenClips(sequence).sort((a, b) => a.sourceInUs - b.sourceInUs)) {
    const toUs = Math.round(sourceRange(c, sequence.fps)[1])
    const last = ranges.findLast((r) => r.assetId === c.assetId)
    if (last && c.sourceInUs <= last.toUs + 1000) last.toUs = Math.max(last.toUs, toUs)
    else ranges.push({ assetId: c.assetId, fromUs: c.sourceInUs, toUs })
  }
  return ranges
}

interface Line { startUs: number; endUs: number; text: string }

/** Reads SRT or VTT. */
export function parseSubtitles(text: string): Line[] {
  const time = (s: string) => Math.round(s.replace(',', '.').split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1e6)
  const lines: Line[] = []
  for (const block of text.replace(/^\uFEFF/, '').replaceAll('\r', '').split(/\n{2,}/)) {
    const rows = block.split('\n')
    const at = rows.findIndex((r) => r.includes('-->'))
    const match = at >= 0 && rows[at]!.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/)
    if (!match) continue
    const words = rows.slice(at + 1).join(' ').replace(/<[^>]*>/g, '').trim()
    const [startUs, endUs] = [time(match[1]!), time(match[2]!)]
    if (words && endUs > startUs) lines.push({ startUs, endUs, text: words })
  }
  return lines
}

/** Gives each word a share of its line's time by length. */
export function linesToWords(lines: Line[]): Word[] {
  return lines.flatMap(({ startUs, endUs, text }) => {
    const words = text.split(/\s+/).filter(Boolean)
    const total = words.reduce((n, w) => n + w.length + 1, 0)
    let at = startUs
    return words.map((word, i) => {
      const end = i === words.length - 1 ? endUs : Math.round(at + ((word.length + 1) / total) * (endUs - startUs))
      const result: Word = { text: word, startUs: at, endUs: end, ...(i === 0 && { br: true }) }
      at = end
      return result
    })
  })
}

/** Turns words timed to a Short into words timed to its recordings, so they follow later cuts. */
export function wordsToSource(sequence: Sequence, words: Word[]): Transcripts {
  const result: Transcripts = {}
  for (const clip of spokenClips(sequence)) {
    const from = framesToUs(clip.startFrame, sequence.fps)
    const to = framesToUs(clip.startFrame + clip.durationFrames, sequence.fps)
    for (const w of words) {
      const middle = (w.startUs + w.endUs) / 2
      if (middle < from || middle >= to) continue
      const map = (us: number) => Math.round(sourceAt(clip, ((us - from) * sequence.fps.num) / (sequence.fps.den * 1e6), sequence.fps));
      (result[clip.assetId] ??= []).push({ ...w, startUs: map(w.startUs), endUs: map(w.endUs) })
    }
  }
  return result
}

export function formatSubtitles(cues: Cue[], sequence: Sequence, format: 'srt' | 'vtt'): string {
  const time = (frame: number) => {
    const ms = Math.round(framesToUs(frame, sequence.fps) / 1000)
    const pad = (n: number, w = 2) => String(n).padStart(w, '0')
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${format === 'srt' ? ',' : '.'}${pad(ms % 1000, 3)}`
  }
  const blocks = cues.map((c, i) => `${format === 'srt' ? `${i + 1}\n` : ''}${time(c.startFrame)} --> ${time(c.endFrame)}\n${c.words.map((w) => w.text).join(' ')}`)
  return `${format === 'vtt' ? 'WEBVTT\n\n' : ''}${blocks.join('\n\n')}\n`
}
