import { Trash2 } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { addCombo, addEffect, allClips, COMBOS, copyClips, EFFECTS, pasteClips, soundLengthUs, type Clipboard, type EffectTarget } from '@editor/core'
import { keysOf, onShortcuts, REACTIONS, shortcuts, showKey } from '../commands.ts'
import useStore, { useActiveSequence } from '../store.ts'
import { Section, Select } from './controls.tsx'
import { playhead } from './transport.tsx'

const KINDS = ['Impact', 'Zoom', 'Movement', 'Look', 'Transition'] as const
const STORED = 'combos'
interface SavedCombo { id: string; name: string; clipboard: Clipboard }
const read = (): SavedCombo[] => { try { return JSON.parse(localStorage.getItem(STORED) ?? '[]') } catch { return [] } }

export function EffectsPanel() {
  const sequence = useActiveSequence()
  const selection = useStore((s) => s.selection)
  const { edit } = useStore.getState()
  const [target, setTarget] = useState<'auto' | EffectTarget>('auto')
  const [saved, setSaved] = useState(read)
  useSyncExternalStore(onShortcuts, shortcuts)
  if (!sequence) return <p className="dim">Open a Short to add effects.</p>
  const keep = (next: SavedCombo[]) => { setSaved(next); localStorage.setItem(STORED, JSON.stringify(next)) }
  const chosen = allClips(sequence).filter((c) => selection.includes(c.id) && c.content)

  return (
    <>
      <Section title="Quick reactions">
        <p className="dim">Press these while it plays, right when it happens.</p>
        <div className="chips">
          {REACTIONS.map((r) => <button key={r.id} onClick={r.run}><kbd>{keysOf(r).map(showKey).join(' ')}</kbd>{r.name}</button>)}
        </div>
      </Section>
      <Section title="Combos">
        <div className="chips">
          {COMBOS.map((c) => <button key={c.id} onClick={() => edit((q) => addCombo(q, playhead.frame, c, soundLengthUs))}>{c.name}</button>)}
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
      <Select label="Apply to" value={target} onChange={setTarget}
        options={[{ id: 'auto', name: 'Usual layer' }, { id: 'all', name: 'Whole picture' }, { id: 'facecam', name: 'Facecam' }, { id: 'gameplay', name: 'Gameplay' }]} />
      {KINDS.map((kind) => (
        <Section key={kind} title={kind === 'Transition' ? 'Transitions (over the nearest cut)' : kind}>
          <div className="chips">
            {EFFECTS.filter((e) => e.kind === kind).map((e) => (
              <button key={e.id} title={`Add at the playhead, ${e.seconds} s`} onClick={() => edit((q) => addEffect(q, playhead.frame, e.id, target === 'auto' ? undefined : target))}>{e.name}</button>
            ))}
          </div>
        </Section>
      ))}
    </>
  )
}
