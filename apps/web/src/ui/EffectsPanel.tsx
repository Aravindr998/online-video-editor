import { Trash2 } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { addCombo, addEffect, allClips, COMBOS, copyClips, EFFECTS, pasteClips, type Clipboard } from '@editor/core'
import { chosenTarget, keysOf, onShortcuts, REACTIONS, shortcuts, showKey } from '../commands.ts'
import useStore, { useActiveSequence } from '../store.ts'
import { Section } from './controls.tsx'
import { EffectPreview } from './EffectPreview.tsx'
import { playhead } from './transport.tsx'

const KINDS = ['Impact', 'Zoom', 'Movement', 'Look', 'Transition'] as const
const TARGETS = [
  { id: 'auto', name: 'Auto', title: 'Each effect picks its usual layer' },
  { id: 'facecam', name: 'Facecam', title: 'New effects change only the facecam' },
  { id: 'gameplay', name: 'Gameplay', title: 'New effects change only the gameplay' },
  { id: 'all', name: 'Both', title: 'New effects change the whole picture' },
] as const
const STORED = 'combos'
interface SavedCombo { id: string; name: string; clipboard: Clipboard }
const read = (): SavedCombo[] => { try { return JSON.parse(localStorage.getItem(STORED) ?? '[]') } catch { return [] } }

export function EffectsPanel() {
  const sequence = useActiveSequence()
  const selection = useStore((s) => s.selection)
  const { edit } = useStore.getState()
  const target = useStore((s) => s.effectTarget)
  const [saved, setSaved] = useState(read)
  const [shown, setShown] = useState<{ effect: string; at: DOMRect } | null>(null)
  const waiting = useRef(0)
  /** Shortly after the pointer rests on an effect, so moving across the list stays calm. */
  const preview = (effect: string, el: HTMLElement) => { clearTimeout(waiting.current); waiting.current = window.setTimeout(() => setShown({ effect, at: el.getBoundingClientRect() }), 120) }
  const hide = () => { clearTimeout(waiting.current); setShown(null) }
  useSyncExternalStore(onShortcuts, shortcuts)
  if (!sequence) return <p className="dim">Open a Short to add effects.</p>
  const keep = (next: SavedCombo[]) => { setSaved(next); localStorage.setItem(STORED, JSON.stringify(next)) }
  const chosen = allClips(sequence).filter((c) => selection.includes(c.id) && c.content)

  return (
    <>
      <div className="targets" role="group" aria-label="Apply effects to">
        <span>Apply effects to</span>
        <div>{TARGETS.map((o) => <button key={o.id} title={o.title} aria-pressed={target === o.id} onClick={() => useStore.setState({ effectTarget: o.id })}>{o.name}</button>)}</div>
      </div>
      <Section title="Quick reactions">
        <p className="dim">Press these while it plays, right when it happens.</p>
        <div className="chips">
          {REACTIONS.map((r) => <button key={r.id} onClick={r.run}><kbd>{keysOf(r).map(showKey).join(' ')}</kbd>{r.name}</button>)}
        </div>
      </Section>
      <Section title="Combos">
        <div className="chips">
          {COMBOS.map((c) => <button key={c.id} onClick={() => edit((q) => addCombo(q, playhead.frame, c, chosenTarget()))}>{c.name}</button>)}
          {saved.map((c) => (
            <span key={c.id} className="joined">
              <button onClick={() => edit((q) => pasteClips(q, c.clipboard, playhead.frame))}>{c.name}</button>
              <button className="icon" title={`Remove combo ${c.name}`} onClick={() => keep(saved.filter((o) => o !== c))}><Trash2 size={12} /></button>
            </span>
          ))}
        </div>
        <button className="wide" disabled={!chosen.length} title="Select effects, sounds, text or layout changes on the timeline first (Shift+click for several)" onClick={() => {
          const clipboard = copyClips(sequence, chosen.map((c) => c.id))
          const name = clipboard && prompt('Combo name', 'My combo')?.trim()
          if (name) keep([...saved, { id: crypto.randomUUID(), name, clipboard }])
        }}>Save selected clips as a combo</button>
      </Section>
      {KINDS.map((kind) => (
        <Section key={kind} title={kind === 'Transition' ? 'Transitions (over the nearest cut)' : kind}>
          <div className="chips">
            {EFFECTS.filter((e) => e.kind === kind).map((e) => (
              <button key={e.id} aria-description={`Adds it at the playhead, ${e.seconds} seconds long`} onPointerEnter={(p) => preview(e.id, p.currentTarget)} onPointerLeave={hide}
                onFocus={(f) => { if (f.currentTarget.matches(':focus-visible')) preview(e.id, f.currentTarget) }} onBlur={hide} onClick={() => edit((q) => addEffect(q, playhead.frame, e.id, chosenTarget()))}>{e.name}</button>
            ))}
          </div>
        </Section>
      ))}
      {shown && <EffectPreview effect={shown.effect} at={shown.at} target={target === 'auto' ? EFFECTS.find((e) => e.id === shown.effect)!.target : target} />}
    </>
  )
}
