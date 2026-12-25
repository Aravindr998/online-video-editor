import { useEffect, useRef } from 'react'
import { evaluateFrame, getEffect, planSources, type Asset, type EffectTarget, type Sequence } from '@editor/core'
import { Compositor } from '@editor/renderer'

const [WIDTH, HEIGHT] = [270, 480]
const FPS = { num: 30, den: 1 }
/** Stillness before and after the effect, so it is clear what it does. */
const REST = 8

/** One for all previews: browsers allow only a few graphics contexts. */
let shared: { canvas: OffscreenCanvas; compositor: Compositor } | undefined

/** A picture to try effects on: what the program monitor shows now, or a simple drawing. */
function sample(): OffscreenCanvas {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT)
  const context = canvas.getContext('2d')!
  const shown = document.querySelector<HTMLCanvasElement>('.stage > canvas')
  if (shown?.dataset.settled) context.drawImage(shown, 0, 0, WIDTH, HEIGHT)
  if (shown?.dataset.settled && context.getImageData(WIDTH / 2, HEIGHT / 2, 1, 1).data.some((v, i) => i < 3 && v > 8)) return canvas
  context.fillStyle = '#31446e'
  context.fillRect(0, 0, WIDTH, HEIGHT)
  context.fillStyle = '#43305a'
  context.fillRect(0, 0, WIDTH, HEIGHT * 0.3)
  context.fillStyle = '#e3c39a'
  context.beginPath(); context.arc(WIDTH / 2, HEIGHT * 0.15, 38, 0, 7); context.fill()
  for (let i = 0; i < 9; i++) { context.fillStyle = i % 2 ? '#4fb286' : '#e3a83b'; context.fillRect((i * 67) % WIDTH, HEIGHT * 0.36 + ((i * 97) % 280), 34, 34) }
  return canvas
}

const asset: Asset = { id: 'sample', name: '', size: 0, width: WIDTH, height: HEIGHT, fps: FPS, durationUs: 1e9, videoCodec: '', audioCodec: null }

function tryOut(effect: string, target: EffectTarget): Sequence {
  const length = Math.max(6, Math.round((getEffect(effect)!.seconds * FPS.num) / FPS.den))
  const total = length + 2 * REST
  // Both layers show the same picture, each its own part, just like in a Short.
  const layer = (id: string, role: 'facecam' | 'gameplay', y: number, h: number) => ({
    id, kind: 'video' as const, name: id,
    clips: [{ id, assetId: asset.id, startFrame: 0, durationFrames: total, sourceInUs: 0, role, linkId: null, crop: { x: 0, y, w: 1, h }, region: { x: 0, y, w: 1, h } }],
  })
  const whole = { x: 0, y: 0, w: 1, h: 1 }
  return {
    id: 'sample', name: '', width: WIDTH, height: HEIGHT, fps: FPS, durationFrames: total,
    tracks: [layer('gameplay', 'gameplay', 0.3, 0.7), layer('facecam', 'facecam', 0, 0.3), {
      id: 'effects', kind: 'effect', name: 'effects',
      clips: [{ id: 'effect', assetId: '', startFrame: REST, durationFrames: length, sourceInUs: 0, role: 'none', linkId: null, crop: whole, region: whole, content: { type: 'effect', effect, target, intensity: 1 } }],
    }],
  }
}

/** Plays an effect over and over on a small picture, with the same code that draws the Short. */
export function EffectPreview({ effect, target, at }: { effect: string; target: EffectTarget; at: DOMRect }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let handle = 0
    try {
      if (!shared) { const made = new OffscreenCanvas(WIDTH, HEIGHT); shared = { canvas: made, compositor: new Compositor(made) } }
      const { compositor } = shared
      const sequence = tryOut(effect, target)
      const plan = planSources(sequence)
      const picture = new VideoFrame(sample(), { timestamp: 0 })
      compositor.keepSources(new Set())
      for (const run of plan.runs) compositor.setSource(run.id, picture)
      picture.close()
      const context = canvas.current!.getContext('2d')!
      const start = performance.now()
      const draw = () => {
        const frame = Math.floor(((performance.now() - start) / 1000) * (FPS.num / FPS.den)) % sequence.durationFrames
        compositor.render(evaluateFrame(sequence, { [asset.id]: asset }, frame, plan))
        context.drawImage(shared!.canvas, 0, 0, canvas.current!.width, canvas.current!.height)
        handle = requestAnimationFrame(draw)
      }
      draw()
    } catch { shared = undefined /* Only a preview: the effect itself still works. */ }
    return () => cancelAnimationFrame(handle)
  }, [effect, target])
  return (
    <div className="effect-preview" aria-hidden style={{ left: at.right + 10, top: Math.max(48, Math.min(innerHeight - 290, at.top - 100)) }}>
      <canvas ref={canvas} width={WIDTH / 2} height={HEIGHT / 2} /><small>{getEffect(effect)?.name}</small>
    </div>
  )
}
