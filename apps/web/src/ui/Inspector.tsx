import { ChevronRight, Diamond, PenLine, Snowflake, Spline, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  breakCompound, clipSpeed, EASE_CURVES, EFFECTS, getEffect, getFacecamCrop, getFraming, keyed, LAYOUTS, MASK_SHAPES, MAX_ZOOM, reverseClips, setKey, setSpeed, updateClips,
  type Blend, type Clip, type ColorSettings, type Ease, type EffectTarget, type Keyframe, type KeyProp, type LayoutTransition, type Look, type Mask, type Sequence,
} from '@editor/core'
import { getFile } from '../engine/media.ts'
import { clipPeak } from '../engine/mix.ts'
import { addToLibrary, pickFiles } from '../project.ts'
import useStore, { useActiveSequence, useClip } from '../store.ts'
import { Check, ColorField, NumberField, percent, Section, Select, Slider, usePlayhead } from './controls.tsx'
import { KeyGraph, SpeedGraph } from './Graph.tsx'
import { setMask } from './MaskTools.tsx'
import { program } from './ProgramMonitor.tsx'
import { ANIMATIONS, StyleFields } from './TextPanel.tsx'
import { playhead } from './transport.tsx'

const EASES: { id: Ease; name: string }[] = [
  { id: 'linear', name: 'Linear' }, { id: 'in', name: 'Ease in' }, { id: 'out', name: 'Ease out' }, { id: 'inOut', name: 'Ease in and out' },
  { id: 'hold', name: 'Hold' }, { id: 'bounce', name: 'Bounce' }, { id: 'elastic', name: 'Elastic' }, { id: 'bezier', name: 'Custom curve' },
]
const KEY_NAMES: Record<KeyProp, string> = {
  x: 'Move across', y: 'Move down', scale: 'Scale', scaleX: 'Width', scaleY: 'Height', rotation: 'Rotation', opacity: 'Opacity', zoom: 'Camera zoom', focusX: 'Camera across', focusY: 'Camera down', volume: 'Clip volume', intensity: 'Strength',
}
const COLORS: [keyof ColorSettings, string][] = [
  ['exposure', 'Exposure'], ['contrast', 'Contrast'], ['saturation', 'Saturation'], ['temperature', 'Warmth'], ['tint', 'Tint'], ['highlights', 'Highlights'], ['shadows', 'Shadows'],
]
const FILTERS: { name: string; color: ColorSettings }[] = [
  { name: 'None', color: {} }, { name: 'Vivid', color: { saturation: 0.35, contrast: 0.15 } }, { name: 'Warm', color: { temperature: 0.35, saturation: 0.1 } },
  { name: 'Cold', color: { temperature: -0.35, contrast: 0.1 } }, { name: 'Moody', color: { contrast: 0.25, saturation: -0.25, exposure: -0.08 } },
  { name: 'Bright cam', color: { exposure: 0.15, shadows: 0.3, saturation: 0.1 } }, { name: 'Grey', color: { saturation: -1, contrast: 0.15 } },
]
let copiedKeys: Clip['keys'] | null = null
/** A custom curve starts as the one that was there. */
const withEase = ({ curve, ...key }: Keyframe, ease: Ease): Keyframe =>
  (ease === 'bezier' ? { ...key, ease, curve: curve ?? EASE_CURVES[key.ease] ?? EASE_CURVES.inOut! } : { ...key, ease })

export function Inspector({ onClose, onError }: { onClose: () => void; onError: (error: unknown) => void }) {
  const sequence = useActiveSequence()
  const clip = useClip()
  if (!sequence) return null
  return (
    <aside className="inspector" aria-label="Inspector">
      <div className="line"><b className="grow">{clip ? title(clip, sequence) : 'Nothing selected'}</b><button className="icon" title="Close this panel" onClick={onClose}><ChevronRight size={14} /></button></div>
      {clip ? <ClipFields key={clip.id} clip={clip} sequence={sequence} onError={onError} /> : <p className="dim">Click a clip on the timeline to change it.</p>}
    </aside>
  )
}

function title(clip: Clip, sequence: Sequence) {
  const { content } = clip
  if (content?.type === 'effect') return getEffect(content.effect)?.name ?? 'Effect'
  if (content) return { text: 'Text', image: 'Image', sound: 'Sound', layout: 'Layout change', compound: 'Compound clip' }[content.type]
  return sequence.tracks.find((t) => t.clips.includes(clip))?.name ?? 'Clip'
}

function ClipFields({ clip, sequence, onError }: { clip: Clip; sequence: Sequence; onError: (error: unknown) => void }) {
  const { edit } = useStore.getState()
  const library = useStore((s) => s.library)
  const asset = useStore((s) => s.assets[clip.assetId])
  const [wholeLayer, setWholeLayer] = useState(true)
  const track = sequence.tracks.find((t) => t.clips.some((c) => c.id === clip.id))!
  const { content } = clip
  // Keyframes belong to one clip, but its look usually belongs to the whole layer.
  const targets = wholeLayer && !content ? track.clips.map((c) => c.id) : [clip.id]
  const set = (change: Partial<Clip> | ((c: Clip) => Clip), key: string, ids = targets) =>
    edit((q) => updateClips(q, ids, typeof change === 'function' ? change : (c) => ({ ...c, ...change })), `${key}${clip.id}`)
  const look = clip.look ?? {}
  const setLook = (change: Partial<Look>, key = 'look') => set((c) => ({ ...c, look: { ...c.look, ...change } }), key)
  const framing = asset ? getFraming(clip, asset, sequence) : { x: 0.5, y: 0.5, zoom: 1 }
  const local = usePlayhead((frame) => (clip.keys ? Math.max(0, Math.min(clip.durationFrames - 1, frame - clip.startFrame)) : 0))
  const here = () => Math.max(0, Math.min(clip.durationFrames - 1, playhead.frame - clip.startFrame))

  const animated = (prop: KeyProp, base: number, min: number, max: number, setBase: (value: number) => void, show = percent, reset?: number, step?: number) => {
    const keys = clip.keys?.[prop]
    const value = keyed(clip, prop, local, base)
    const write = (v: number | null) => set((c) => setKey(c, prop, here(), v), prop, [clip.id])
    return (
      <Slider key={prop} label={KEY_NAMES[prop]} value={value} min={min} max={max} step={step} show={show} reset={reset} onChange={(v) => (keys ? write(v) : setBase(v))}>
        <button className="icon tiny" aria-pressed={!!keys?.some((k) => k.frame === local)} title={`Keyframe for ${KEY_NAMES[prop].toLowerCase()} at the playhead`}
          onClick={() => write(keys?.some((k) => k.frame === here()) ? null : keyed(clip, prop, here(), base))}><Diamond size={11} fill={keys ? 'currentColor' : 'none'} /></button>
      </Slider>
    )
  }
  const setContent = (change: object) => set((c) => ({ ...c, content: { ...c.content, ...change } as Clip['content'] }), 'content')
  const region = (key: 'x' | 'y' | 'w' | 'h', size: number, label: string) => (
    <NumberField label={label} value={Math.round(clip.region[key] * size)} onChange={(v) => set((c) => ({ ...c, region: { ...c.region, [key]: Math.max(key === 'w' || key === 'h' ? 0.01 : -2, v / size) } }), 'region')} />
  )
  const visual = (track.kind === 'video' || track.kind === 'overlay') && content?.type !== 'compound'
  const several = track.clips.length > 1 && !content && visual

  return (
    <>
      {several && <Check label="Change the whole layer" on={wholeLayer} title="When off, only this clip changes" onChange={setWholeLayer} />}
      {content?.type === 'text' && (
        <Section title="Text">
          <textarea aria-label="Text" rows={3} value={content.text} onChange={(e) => setContent({ text: e.target.value })} />
          <Select label="Appear" value={content.animation} options={ANIMATIONS} onChange={(animation) => setContent({ animation })} />
          <StyleFields style={content.style} onChange={(style) => setContent({ style })} />
        </Section>
      )}
      {content?.type === 'effect' && (
        <Section title="Effect">
          <Select label="Effect" value={content.effect} options={EFFECTS} onChange={(effect) => setContent({ effect })} />
          <Select<EffectTarget> label="Apply to" value={content.target} options={[{ id: 'all', name: 'Both' }, { id: 'facecam', name: 'Facecam' }, { id: 'gameplay', name: 'Gameplay' }]} onChange={(target) => setContent({ target })} />
          {animated('intensity', content.intensity, 0, 2, (intensity) => setContent({ intensity }), percent, 1)}
          {getEffect(content.effect)?.speed && <Slider label="Speed" value={content.speed ?? 1} min={0.2} max={3} show={(v) => `${v.toFixed(1)}×`} reset={1} onChange={(speed) => setContent({ speed })} />}
          {getEffect(content.effect)?.direction && <Slider label="Direction" value={content.direction ?? 0} min={0} max={360} step={15} show={(v) => `${v}°`} onChange={(direction) => setContent({ direction })} />}
          <p className="dim">Drag its edges on the timeline to change how long it lasts.</p>
        </Section>
      )}
      {content?.type === 'layout' && (
        <Section title="Layout change">
          <Select label="Layout" value={content.layout} options={LAYOUTS} onChange={(layout) => setContent({ layout })} />
          <Select<LayoutTransition> label="Transition" value={content.transition} onChange={(transition) => setContent({ transition })}
            options={[{ id: 'cut', name: 'Cut' }, { id: 'smooth', name: 'Smooth' }, { id: 'snap', name: 'Snap' }, { id: 'bounce', name: 'Bounce' }, { id: 'elastic', name: 'Elastic' }]} />
          <Slider label="Frames" value={content.transitionFrames} min={2} max={60} step={1} show={String} onChange={(transitionFrames) => setContent({ transitionFrames })} />
        </Section>
      )}
      {content?.type === 'compound' && (
        <Section title="Compound clip">
          <input className="wide" aria-label="Name of the compound clip" value={content.name} onChange={(e) => setContent({ name: e.target.value })} />
          <p className="dim">{content.tracks.reduce((n, t) => n + t.clips.length, 0)} clips that move, cut and trim as one.</p>
          <button className="wide" onClick={() => edit((q) => breakCompound(q, clip.id))}>Take apart</button>
        </Section>
      )}
      {!content && (
        <Section title="Speed">
          <div className="chips">
            {[0.25, 0.5, 1, 1.5, 2, 4].map((s) => <button key={s} aria-pressed={!clip.curve && Math.abs(clipSpeed(clip)) === s} disabled={clipSpeed(clip) === 0} onClick={() => edit((q) => setSpeed(q, [clip.id], s))}>{s}×</button>)}
          </div>
          {clipSpeed(clip) === 0 ? <p className="dim"><Snowflake size={12} /> Frozen frame</p> : (
            <>
              <Check label="Play backwards" on={clipSpeed(clip) < 0} title="Picture and sound (R)" onChange={() => edit((q) => reverseClips(q, [clip.id]))} />
              <SpeedGraph clip={clip} sequence={sequence} />
            </>
          )}
        </Section>
      )}
      {track.kind === 'audio' && (
        <Section title="Sound">
          {animated('volume', clip.volume ?? 1, 0, 3, (volume) => set({ volume }, 'volume', [clip.id]), percent, 1)}
          {([['fadeInFrames', 'Fade in'], ['fadeOutFrames', 'Fade out']] as const).map(([key, label]) => (
            <Slider key={key} label={label} value={clip[key] ?? 0} min={0} max={Math.min(clip.durationFrames, 240)} step={1} show={(v) => `${((v * sequence.fps.den) / sequence.fps.num).toFixed(2)} s`} onChange={(v) => set({ [key]: v }, key, [clip.id])} />
          ))}
          <button className="wide" title="Raises or lowers the clip so its loudest moment is just below the limit" onClick={async () => {
            try {
              const peak = await clipPeak(clip, sequence, clip.assetId ? getFile(clip.assetId) : null)
              if (peak > 0) set({ volume: Math.min(8, 0.9 / peak) }, 'normalise', [clip.id])
            } catch (error) { onError(error) }
          }}>Normalise</button>
        </Section>
      )}
      {visual && (
        <Section title="Position and look">
          <div className="numbers">
            {region('x', sequence.width, 'Left')}{region('y', sequence.height, 'Top')}{region('w', sequence.width, 'Box width')}{region('h', sequence.height, 'Box height')}
          </div>
          {animated('scale', look.scale ?? 1, 0.1, 3, (scale) => setLook({ scale }), percent, 1)}
          {animated('rotation', look.rotation ?? 0, -180, 180, (rotation) => setLook({ rotation }), (v) => `${Math.round(v)}°`, 0, 1)}
          {content?.type !== 'text' && (
            <details open={[look.scaleX, look.scaleY, look.anchor, clip.keys?.scaleX, clip.keys?.scaleY].some(Boolean)}><summary>Stretch and anchor point</summary>
              {animated('scaleX', look.scaleX ?? 1, 0.1, 3, (scaleX) => setLook({ scaleX }), percent, 1)}
              {animated('scaleY', look.scaleY ?? 1, 0.1, 3, (scaleY) => setLook({ scaleY }), percent, 1)}
              {(['x', 'y'] as const).map((axis) => (
                <Slider key={axis} label={axis === 'x' ? 'Anchor across' : 'Anchor down'} value={look.anchor?.[axis] ?? 0.5} min={0} max={1} show={percent} reset={0.5}
                  onChange={(v) => setLook({ anchor: { x: 0.5, y: 0.5, ...look.anchor, [axis]: v } }, 'anchor')} />
              ))}
              <p className="dim">The clip turns and grows around its anchor point.</p>
            </details>
          )}
          {animated('opacity', look.opacity ?? 1, 0, 1, (opacity) => setLook({ opacity }), percent, 1)}
          {animated('x', 0, -1, 1, (v) => set((c) => setKey(c, 'x', here(), v), 'x', [clip.id]))}
          {animated('y', 0, -1, 1, (v) => set((c) => setKey(c, 'y', here(), v), 'y', [clip.id]))}
          {content?.type !== 'text' && (
            <>
              <Slider label="Round corners" value={look.radius ?? 0} min={0} max={0.5} show={percent} onChange={(radius) => setLook({ radius })} />
              <Slider label="Border" value={look.border ?? 0} min={0} max={40} step={1} show={String} onChange={(border) => setLook({ border })} />
              {!!look.border && <ColorField label="Border color" value={look.borderColor ?? '#ffffff'} onChange={(borderColor) => setLook({ borderColor })} />}
              <Slider label="Drop shadow" value={look.shadow ?? 0} min={0} max={1} show={percent} onChange={(shadow) => setLook({ shadow })} />
              <Check label="Mirror" on={!!look.flip} onChange={(flip) => setLook({ flip })} />
            </>
          )}
          <Select<Blend> label="Blend" value={look.blend ?? 'normal'} options={[{ id: 'normal', name: 'Normal' }, { id: 'screen', name: 'Screen' }, { id: 'add', name: 'Add' }, { id: 'multiply', name: 'Multiply' }]} onChange={(blend) => setLook({ blend })} />
        </Section>
      )}
      {visual && content?.type !== 'text' && <MaskFields clip={clip} sequence={sequence} whole={wholeLayer} />}
      {track.kind === 'video' && !content && (
        <>
          {clip.role !== 'facecam' && clip.role !== 'broll' && (
            <Section title="Camera" open={!!clip.keys?.zoom || !!clip.keys?.focusX}>
              <p className="dim">Add keyframes to follow the action.</p>
              {animated('zoom', framing.zoom, 1, MAX_ZOOM, (zoom) => set({ framing: { ...framing, zoom } }, 'zoom'))}
              {animated('focusX', framing.x, 0, 1, (x) => set({ framing: { ...framing, x } }, 'focus'))}
              {animated('focusY', framing.y, 0, 1, (y) => set({ framing: { ...framing, y } }, 'focus'))}
              <Select label="Hide the webcam" value={clip.cover?.mode ?? 'none'} options={[{ id: 'none', name: 'No' }, { id: 'blur', name: 'Blur' }, { id: 'pixelate', name: 'Pixelate' }, { id: 'solid', name: 'Cover' }]}
                onChange={(mode) => set((c) => { const { cover: _, ...rest } = c; const rect = getFacecamCrop(sequence); return mode === 'none' || !rect ? rest : { ...rest, cover: { rect, mode } } }, 'cover')} />
            </Section>
          )}
          <Section title="Color" open={!!clip.color || !!clip.lutId}>
            <div className="chips">{FILTERS.map((f) => <button key={f.name} onClick={() => set((c) => { const { color: _, ...rest } = c; return Object.keys(f.color).length ? { ...rest, color: f.color } : rest }, 'filter')}>{f.name}</button>)}</div>
            {COLORS.map(([key, label]) => <Slider key={key} label={label} value={clip.color?.[key] ?? 0} min={-1} max={1} reset={0} onChange={(v) => set((c) => ({ ...c, color: { ...c.color, [key]: v } }), key)} />)}
            <Select label="LUT" value={clip.lutId ?? ''} options={[{ id: '', name: 'None' }, ...library.filter((i) => i.kind === 'lut')]}
              onChange={(id) => set((c) => { const { lutId: _, ...rest } = c; return id ? { ...rest, lutId: id } : rest }, 'lut')} />
            <button className="wide" onClick={async () => { try { const [f] = await pickFiles('.cube'); if (f) { const { id } = await addToLibrary(f); set({ lutId: id }, 'lut') } } catch (error) { onError(error) } }}>Add a .cube LUT</button>
          </Section>
          <Section title="Green screen" open={!!clip.key}>
            <Check label="Remove a color" on={!!clip.key} onChange={(on) => set((c) => { const { key: _, ...rest } = c; return on ? { ...rest, key: { color: '#00c040', similarity: 0.2, smoothness: 0.1 } } : rest }, 'key')} />
            {clip.key && (
              <>
                <ColorField label="Key color" value={clip.key.color} onChange={(color) => set({ key: { ...clip.key!, color } }, 'key')} />
                <Slider label="Range" value={clip.key.similarity} min={0} max={0.6} onChange={(similarity) => set({ key: { ...clip.key!, similarity } }, 'key')} />
                <Slider label="Softness" value={clip.key.smoothness} min={0} max={0.4} onChange={(smoothness) => set({ key: { ...clip.key!, smoothness } }, 'key')} />
              </>
            )}
          </Section>
        </>
      )}
      <Keyframes clip={clip} sequence={sequence} />
    </>
  )
}

/** Shows only part of a clip: a ready shape, or one drawn on the picture. */
function MaskFields({ clip, sequence, whole }: { clip: Clip; sequence: Sequence; whole: boolean }) {
  const masking = useStore((s) => (s.masking?.clipId === clip.id ? s.masking : null))
  const { mask } = clip
  const change = (next: Mask | undefined, key?: string) => useStore.getState().edit((q) => setMask(q, clip, next, whole), key && `${key}${clip.id}`)
  const start = (drawing: boolean) => {
    // The shape can only be changed where the clip is in view.
    if (playhead.frame < clip.startFrame || playhead.frame >= clip.startFrame + clip.durationFrames) program.player?.seek(clip.startFrame)
    useStore.setState({ masking: { clipId: clip.id, drawing } })
  }
  const stop = () => useStore.setState({ masking: null })
  return (
    <Section title="Mask" open={!!mask}>
      <div className="chips">
        {MASK_SHAPES.map((s) => <button key={s.id} onClick={() => { change({ ...s.mask, feather: mask?.feather ?? 0, ...(mask?.invert && { invert: true }) }); start(false) }}>{s.name}</button>)}
        <button aria-pressed={!!masking?.drawing} title="Draw around the part to keep, on the picture" onClick={() => (masking?.drawing ? stop() : start(true))}><PenLine size={12} /> Draw</button>
      </div>
      {masking?.drawing && <p className="dim">Draw around the part to keep, on the picture.</p>}
      {mask && (
        <>
          <button className="wide" aria-pressed={!!masking && !masking.drawing} onClick={() => (masking && !masking.drawing ? stop() : start(false))}><Spline size={14} /> {masking && !masking.drawing ? 'Done' : 'Change the shape on the picture'}</button>
          <Slider label="Soft edge" value={mask.feather} min={0} max={0.5} show={percent} reset={0} onChange={(feather) => change({ ...mask, feather }, 'feather')} />
          <Check label="Round the corners" on={mask.smooth} onChange={(smooth) => change({ ...mask, smooth })} />
          <Check label="Hide the inside instead" on={!!mask.invert} onChange={(invert) => { const { invert: _, ...rest } = mask; change(invert ? { ...rest, invert } : rest) }} />
          <button className="wide" onClick={() => { stop(); change(undefined) }}><Trash2 size={12} /> Remove the mask</button>
        </>
      )}
    </Section>
  )
}

function Keyframes({ clip, sequence }: { clip: Clip; sequence: Sequence }) {
  const { edit } = useStore.getState()
  const change = (next: (c: Clip) => Clip) => edit((q) => updateClips(q, [clip.id], next))
  const rows = Object.entries(clip.keys ?? {}) as [KeyProp, NonNullable<Clip['keys']>[KeyProp] & object][]
  if (!rows.length && !copiedKeys) return null
  return (
    <Section title="Keyframes">
      {rows.map(([prop, keys]) => (
        <div key={prop}>
          <small>{KEY_NAMES[prop]}</small>
          <KeyGraph clip={clip} sequence={sequence} prop={prop} keys={keys} name={KEY_NAMES[prop]} />
          {keys.map((k) => (
            <div key={k.frame} className="line">
              <button className="clock" title="Go to this keyframe" onClick={() => program.player?.seek(clip.startFrame + k.frame)}>{((k.frame * sequence.fps.den) / sequence.fps.num).toFixed(2)}</button>
              <span className="grow clock">{k.value.toFixed(2)}</span>
              <select aria-label="Way to the next keyframe" value={k.ease} onChange={(e) => change((c) => ({ ...c, keys: { ...c.keys, [prop]: c.keys![prop]!.map((o) => (o.frame === k.frame ? withEase(o, e.target.value as Ease) : o)) } }))}>
                {EASES.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
              <button className="icon" title="Remove keyframe" onClick={() => change((c) => setKey(c, prop, k.frame, null))}><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      ))}
      <div className="chips">
        <button disabled={!rows.length} onClick={() => { copiedKeys = clip.keys ?? null }}>Copy keyframes</button>
        <button disabled={!copiedKeys} onClick={() => change((c) => ({ ...c, keys: { ...c.keys, ...copiedKeys } }))}>Paste keyframes</button>
      </div>
    </Section>
  )
}
