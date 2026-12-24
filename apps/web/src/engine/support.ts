import { canEncodeAudio, canEncodeVideo, Quality } from 'mediabunny'
import type { Fps } from '@editor/core'

export const videoBitrate = (fps: Fps) => (fps.num / fps.den > 31 ? 18_000_000 : 12_000_000)
export const AUDIO_BITRATE = 192_000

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

/** Returns why this Short can't be exported here, or null. */
export async function exportProblem(width: number, height: number, fps: Fps, hasAudio: boolean): Promise<string | null> {
  const video = await canEncodeVideo('avc', {
    width, height, frameRate: fps.num / fps.den, quality: new Quality({ bitrate: videoBitrate(fps) }),
  })
  if (!video) return 'This browser has no H.264 encoder. Use Chrome or Edge on Windows or macOS.'
  if (hasAudio && !(await canEncodeAudio('aac'))) {
    return 'This browser has no AAC audio encoder. Use Chrome or Edge on Windows or macOS.'
  }
  return null
}
