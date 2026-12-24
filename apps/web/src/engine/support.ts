import { canEncodeAudio, canEncodeVideo, Quality, type AudioCodec, type VideoCodec } from 'mediabunny'
import type { ExportSettings, Fps, Sequence } from '@editor/core'

export const DEFAULT_EXPORT: ExportSettings = { format: 'mp4', resolution: 1080, halfRate: false, quality: 'standard' }
export const FORMATS: Record<ExportSettings['format'], { name: string; video: VideoCodec; audio: AudioCodec; extension: string; efficiency: number }> = {
  mp4: { name: 'MP4, H.264 (works everywhere)', video: 'avc', audio: 'aac', extension: 'mp4', efficiency: 1 },
  hevc: { name: 'MP4, H.265 (smaller)', video: 'hevc', audio: 'aac', extension: 'mp4', efficiency: 0.65 },
  av1: { name: 'MP4, AV1 (smallest, slower)', video: 'av1', audio: 'aac', extension: 'mp4', efficiency: 0.55 },
  webm: { name: 'WebM, VP9', video: 'vp9', audio: 'opus', extension: 'webm', efficiency: 0.7 },
}
export const AUDIO_BITRATE = 192_000

export const settingsOf = (sequence: Sequence): ExportSettings => sequence.exportSettings ?? DEFAULT_EXPORT
export const canHalve = (fps: Fps) => fps.num / fps.den > 31

/** Everything about the output file that follows from the settings. */
export function outputOf(sequence: Sequence) {
  const settings = settingsOf(sequence)
  const step = settings.halfRate && canHalve(sequence.fps) ? 2 : 1
  const scale = settings.resolution / Math.min(sequence.width, sequence.height)
  const [width, height] = [sequence.width, sequence.height].map((n) => Math.round((n * scale) / 2) * 2) as [number, number]
  const rate = sequence.fps.num / sequence.fps.den / step
  const format = FORMATS[settings.format]
  // 18 Mb/s for 1080×1920 at 60 fps and 12 at 30, adjusted for size, codec and quality.
  const bitrate = Math.round((rate > 31 ? 18e6 : 12e6) * ((width * height) / (1080 * 1920)) ** 0.85 * format.efficiency * { small: 0.5, standard: 1, high: 1.7 }[settings.quality])
  return { ...format, width, height, scale, step, rate, bitrate }
}
export const estimateBytes = (sequence: Sequence) =>
  ((outputOf(sequence).bitrate + AUDIO_BITRATE) / 8) * ((sequence.durationFrames * sequence.fps.den) / sequence.fps.num)

/** Features the editor can't run without. */
export function missingFeatures(): string[] {
  const checks: [string, boolean][] = [
    ['WebCodecs', 'VideoDecoder' in window && 'VideoEncoder' in window && 'AudioEncoder' in window],
    ['OffscreenCanvas', 'OffscreenCanvas' in window],
    ['WebGL2', !!document.createElement('canvas').getContext('webgl2')],
    ['video frame callbacks', 'requestVideoFrameCallback' in HTMLVideoElement.prototype],
  ]
  return checks.filter(([, ok]) => !ok).map(([name]) => name)
}

export const canEncode = (video: VideoCodec, width = 1080, height = 1920, frameRate = 60, bitrate = 12e6) =>
  canEncodeVideo(video, { width, height, frameRate, quality: new Quality({ bitrate }) })

/** Returns why this Short can't be exported here, or null. */
export async function exportProblem(sequence: Sequence, hasAudio: boolean): Promise<string | null> {
  const { video, audio, width, height, rate, bitrate, name } = outputOf(sequence)
  const other = settingsOf(sequence).format === 'mp4' ? 'Choose WebM in the output settings, or use Chrome or Edge on Windows or macOS.' : 'Choose H.264 in the output settings.'
  if (!(await canEncode(video, width, height, rate, bitrate))) return `This browser can't encode ${name.split(' (')[0]} at ${width}×${height}. ${other}`
  if (hasAudio && !(await canEncodeAudio(audio))) return `This browser has no ${audio.toUpperCase()} audio encoder. ${other}`
  return null
}
