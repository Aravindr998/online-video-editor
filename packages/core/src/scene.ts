import type { Asset, Rect, Sequence } from './model.ts'
import { clipPixels, visibleSource } from './framing.ts'
import type { SourcePlan } from './timeline.ts'

export interface Layer {
  /** ID of the source run to draw from. */
  source: string
  /** 0–1 of the source frame, already trimmed to the destination's aspect ratio. */
  src: Rect
  /** Canvas pixels, origin top left. */
  dst: Rect
}

export interface Scene { width: number; height: number; layers: Layer[] }

/** What to draw at a frame. Preview and export both go through here. */
export function evaluateFrame(sequence: Sequence, assets: Record<string, Asset>, frame: number, plan: SourcePlan): Scene {
  const { width, height } = sequence
  const layers: Layer[] = []
  for (const track of sequence.tracks) {
    if (track.kind !== 'video' || track.disabled) continue
    for (const clip of track.clips) {
      const local = frame - clip.startFrame
      const asset = assets[clip.assetId]
      if (!asset || local < 0 || local >= clip.durationFrames) continue
      layers.push({
        source: plan.runOfClip.get(clip.id)!.id,
        src: visibleSource(clip, asset, sequence),
        dst: clipPixels(clip, sequence),
      })
    }
  }
  return { width, height, layers }
}
