import { Star, Trash2 } from 'lucide-react'
import { addLayoutChange, backdrop, BACKDROPS, gameplayFade, getLayout, hasShortsLayout, LAYOUTS, setGameplayFade, makeTemplate, type Layout, type LayoutTransition, type Sequence } from '@editor/core'
import { useState } from 'react'
import useStore, { useActiveSequence } from '../store.ts'
import { ColorField, percent, Section, Select, Slider } from './controls.tsx'
import { playhead } from './transport.tsx'

const TRANSITIONS: { id: LayoutTransition; name: string }[] = [
  { id: 'cut', name: 'Cut' }, { id: 'smooth', name: 'Smooth' }, { id: 'snap', name: 'Snap' }, { id: 'bounce', name: 'Bounce' }, { id: 'elastic', name: 'Elastic' },
]

/** A tiny drawing of a layout. */
function Thumb({ layout }: { layout: Layout }) {
  const box = (p: Layout['facecam'], className: string) => p && (
    <i className={className} style={{ left: `${p.region.x * 100}%`, top: `${p.region.y * 100}%`, width: `${p.region.w * 100}%`, height: `${p.region.h * 100}%`,
      borderRadius: p.look?.radius ? `${p.look.radius * 100}%` : 0,
      maskImage: p.look?.fade ? `linear-gradient(${p.region.y > 0 ? 'to bottom' : 'to top'}, transparent, #000 35%)` : undefined }} />
  )
  const behind = layout.background?.type === 'animated' ? `linear-gradient(135deg, ${layout.background.colors.join()})` : undefined
  return <span className="thumb" style={{ background: behind }}>{box(layout.gameplay, 'game')}{box(layout.facecam, 'cam')}</span>
}

export function LayoutPanel() {
  const sequence = useActiveSequence()
  const { chooseLayout, useTemplate: applyIt, setTemplates, edit } = useStore.getState()
  const templates = useStore((s) => s.templates)
  const [transition, setTransition] = useState<LayoutTransition>('smooth')
  const [length, setLength] = useState('2')
  if (!sequence) return <p className="dim">Open a Short to arrange it.</p>

  const change = (layout: string) => edit((q) => {
    const seconds = length === 'end' ? Infinity : Number(length)
    const frames = Math.min(q.durationFrames - playhead.frame, Math.round((seconds * q.fps.num) / q.fps.den))
    return addLayoutChange(q, playhead.frame, layout, frames, transition)
  })
  const background = sequence.background?.type ?? 'none'
  const moving = sequence.background?.type === 'animated' ? sequence.background : null
  const setBackground = (next: Sequence['background']) => edit((q) => { const { background: _, ...rest } = q; return next ? { ...rest, background: next } : rest }, 'background')

  return (
    <>
      <Section title="Layout of the whole Short">
        <div className="grid">
          {LAYOUTS.map((l) => <button key={l.id} className="tile" title={l.name} onClick={() => chooseLayout(l)}><Thumb layout={l} /><small>{l.name}</small></button>)}
        </div>
        <Select label="Background" value={background} options={[{ id: 'none', name: 'Black' }, { id: 'blur', name: 'Blurred gameplay' }, { id: 'color', name: 'Color' }, { id: 'animated', name: 'Moving backdrop' }]}
          onChange={(v) => setBackground(v === 'blur' ? { type: 'blur' } : v === 'color' ? { type: 'color', color: '#1a1033' } : v === 'animated' ? backdrop('liquid') : undefined)} />
        {sequence.background?.type === 'color' && <ColorField label="Background color" value={sequence.background.color} onChange={(color) => setBackground({ type: 'color', color })} />}
        {moving && <>
          <div className="chips">
            {BACKDROPS.map((b) => <button key={b.id} aria-pressed={moving.style === b.id} onClick={() => setBackground({ ...backdrop(b.id), speed: moving.speed })}>{b.name}</button>)}
          </div>
          <ColorField label="First color" value={moving.colors[0]} onChange={(c) => setBackground({ ...moving, colors: [c, moving.colors[1]] })} />
          <ColorField label="Second color" value={moving.colors[1]} onChange={(c) => setBackground({ ...moving, colors: [moving.colors[0], c] })} />
          <Slider label="Backdrop speed" value={moving.speed} min={0} max={3} step={0.1} reset={1} show={(v) => (v ? `${v.toFixed(1)}×` : 'Still')} onChange={(speed) => setBackground({ ...moving, speed })} />
        </>}
        {hasShortsLayout(sequence) && <Slider label="Soften gameplay edge" value={gameplayFade(sequence)} min={0} max={0.4} reset={0.16} show={percent} onChange={(fade) => edit((q) => setGameplayFade(q, fade), 'fade')} />}
      </Section>
      <Section title="Change layout at the playhead">
        <Select label="Transition" value={transition} options={TRANSITIONS} onChange={setTransition} />
        <Select label="For" value={length} options={[...['1', '2', '3', '5'].map((id) => ({ id, name: `${id} s` })), { id: 'end', name: 'The rest' }]} onChange={setLength} />
        <div className="grid">
          {['facecam-full', 'gameplay-full', 'equal', 'floating', 'circle', 'top-40', 'backdrop-card', 'backdrop-circle', 'backdrop-blur'].map(getLayout).map((l) => (
            <button key={l.id} className="tile" title={`Switch to ${l.name.toLowerCase()} here`} onClick={() => change(l.id)}><Thumb layout={l} /><small>{l.name}</small></button>
          ))}
        </div>
      </Section>
      <Section title="Templates">
        <p className="dim">A template keeps the layout, crop, captions, color and sound. New Shorts start with the starred one.</p>
        {templates.list.map((t) => (
          <div key={t.id} className="line">
            <button className="grow" title="Use on this Short" onClick={() => applyIt(t)}>{t.name}</button>
            <button className="icon" aria-pressed={templates.defaultId === t.id} title={templates.defaultId === t.id ? 'Stop using for new Shorts' : 'Use for every new Short'}
              onClick={() => setTemplates({ ...templates, defaultId: templates.defaultId === t.id ? null : t.id })}><Star size={14} fill={templates.defaultId === t.id ? 'currentColor' : 'none'} /></button>
            <button className="icon" title={`Remove template ${t.name}`} onClick={() => setTemplates({ list: templates.list.filter((o) => o !== t), defaultId: templates.defaultId === t.id ? null : templates.defaultId })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="wide" onClick={() => {
          const name = prompt('Template name', `My look ${templates.list.length + 1}`)?.trim()
          if (!name) return
          const template = makeTemplate(sequence, name)
          setTemplates({ list: [...templates.list, template], defaultId: templates.defaultId ?? template.id })
        }}>Save this Short as a template</button>
      </Section>
    </>
  )
}
