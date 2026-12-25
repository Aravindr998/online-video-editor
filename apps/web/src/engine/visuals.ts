import { allClips, expandCompounds, parseCube, type CaptionPlan, type Sequence, type TextStyle } from '@editor/core'
import type { Compositor } from '@editor/renderer'
import { loadFonts } from './fonts.ts'
import { loadItem } from './storage.ts'

const MAX_GIF_FRAMES = 240

async function decodeImage(blob: Blob): Promise<{ image: ImageBitmap | VideoFrame; seconds: number }[]> {
  if (blob.type === 'image/gif' && 'ImageDecoder' in self) {
    const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type })
    await decoder.tracks.ready
    const count = Math.min(MAX_GIF_FRAMES, decoder.tracks.selectedTrack?.frameCount ?? 1)
    const frames = []
    for (let frameIndex = 0; frameIndex < count; frameIndex++) {
      const { image } = await decoder.decode({ frameIndex })
      frames.push({ image, seconds: (image.duration ?? 100_000) / 1e6 })
    }
    decoder.close()
    return frames
  }
  return [{ image: await createImageBitmap(blob, { premultiplyAlpha: 'none' }), seconds: 0 }]
}

export function textsOf(sequence: Sequence, captions?: CaptionPlan): { style: TextStyle; text: string }[] {
  const texts = allClips(expandCompounds(sequence)).flatMap((c) => (c.content?.type === 'text' ? [{ style: c.content.style, text: c.content.text }] : []))
  if (captions?.cues.length) texts.push({ style: captions.settings.style, text: captions.cues.flatMap((c) => c.words.map((w) => w.text)).join(' ') })
  return texts
}

/** Loads the fonts, images and colour tables a Short needs. Resolves true if anything new arrived. */
export async function loadVisuals(compositor: Compositor, sequence: Sequence, plan: { captions?: CaptionPlan }): Promise<boolean> {
  const images = new Set<string>()
  const luts = new Set<string>()
  for (const clip of allClips(expandCompounds(sequence))) {
    if (clip.content?.type === 'image' && !compositor.hasImage(clip.content.itemId)) images.add(clip.content.itemId)
    if (clip.lutId && !compositor.hasLut(clip.lutId)) luts.add(clip.lutId)
  }
  const fonts = loadFonts(textsOf(sequence, plan.captions)).then((added) => { if (added) compositor.clearTexts(); return added })
  const missing = async (id: string) => {
    const blob = await loadItem(id)
    if (!blob) throw new Error('An image or colour table used in this Short is missing from this browser.')
    return blob
  }
  await Promise.all([
    ...[...images].map(async (id) => {
      const frames = await decodeImage(await missing(id))
      compositor.setImage(id, frames)
      frames.forEach(({ image }) => image.close())
    }),
    ...[...luts].map(async (id) => compositor.setLut(id, parseCube(await (await missing(id)).text()))),
  ])
  return (await fonts) || images.size + luts.size > 0
}
