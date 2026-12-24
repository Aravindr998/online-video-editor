import {
  addCombo, addEffect, addLayoutChange, addMarker, addSound, addText, CAPTION_PRESETS, COMBOS, copyClips, deleteClips, freezeFrame, pasteClips, soundLengthUs, splitClips,
  type Sequence,
} from '@editor/core'
import { cancelAll } from './exportQueue.ts'
import { saveNow } from './project.ts'
import useStore from './store.ts'
import { markFromKeyboard } from './ui/SourceMonitor.tsx'
import { timelineView } from './ui/Timeline.tsx'
import { playhead, transports } from './ui/transport.tsx'

export interface Command { id: string; name: string; group: string; keys: string[]; run(): void }

const store = () => useStore.getState()
const monitor = () => transports[store().focused]
const edit = (change: (q: Sequence) => Sequence) => store().edit(change)
const seconds = (q: Sequence, n: number) => Math.round((n * q.fps.num) / q.fps.den)
const remove = (ripple: boolean) => { const { selection } = store(); if (selection.length) edit((q) => deleteClips(q, selection, ripple)) }
const copy = () => { const q = store().sequences.find((s) => s.id === store().activeSequenceId); const clipboard = q && copyClips(q, store().selection); if (clipboard) useStore.setState({ clipboard }); return clipboard }
const command = (group: string, id: string, name: string, keys: string | string[], run: () => void): Command => ({ group, id, name, keys: [keys].flat(), run })

/** Reactions work while playing: press the key when it happens. */
export const REACTIONS: Command[] = [
  command('Reactions', 'react-zoom', 'Facecam zoom', '1', () => edit((q) => addEffect(q, playhead.frame, 'zoom-quick'))),
  command('Reactions', 'react-hit', 'Hit impact', '2', () => edit((q) => addSound(addEffect(q, playhead.frame, 'hit'), playhead.frame, 'builtin:impact', soundLengthUs('impact')))),
  command('Reactions', 'react-shake', 'Camera shake', '3', () => edit((q) => addEffect(q, playhead.frame, 'shake'))),
  command('Reactions', 'react-freeze', 'Freeze frame', '4', () => edit((q) => freezeFrame(q, playhead.frame, seconds(q, 0.8)))),
  command('Reactions', 'react-facecam', 'Fullscreen facecam', '5', () => edit((q) => addLayoutChange(q, playhead.frame, 'facecam-full', Math.min(seconds(q, 2), q.durationFrames - playhead.frame), 'snap'))),
  command('Reactions', 'react-default', 'Back to the normal layout', '6', () => edit((q) => ({
    ...q, tracks: q.tracks.map((t) => (t.kind !== 'layout' ? t : { ...t, clips: t.clips.flatMap((c) => (c.startFrame < playhead.frame && c.startFrame + c.durationFrames > playhead.frame
      ? [{ ...c, durationFrames: playhead.frame - c.startFrame }] : [c])) })),
  }))),
  command('Reactions', 'react-dramatic', 'Dramatic zoom', '7', () => edit((q) => addEffect(q, playhead.frame, 'zoom-slow'))),
  command('Reactions', 'react-sound', 'Funny combo', '8', () => edit((q) => addCombo(q, playhead.frame, COMBOS[0]!, soundLengthUs))),
  command('Reactions', 'react-text', 'Text', '9', () => edit((q) => addText(q, playhead.frame, 'BRO?!', CAPTION_PRESETS[0]!.settings.style, 'pop'))),
  command('Reactions', 'react-marker', 'Marker', '0', () => edit((q) => addMarker(q, playhead.frame))),
]

export const COMMANDS: Command[] = [
  command('Playback', 'play', 'Play or pause', 'Space', () => monitor()?.toggle()),
  command('Playback', 'back', 'Back, or 5 seconds on the source', 'J', () => monitor()?.skip(-1)),
  command('Playback', 'pause', 'Pause', 'K', () => monitor()?.pause()),
  command('Playback', 'faster', 'Forward: plays, then faster on the source', 'L', () => monitor()?.skip(1)),
  command('Playback', 'left', 'Previous frame', 'ArrowLeft', () => monitor()?.step(-1)),
  command('Playback', 'right', 'Next frame', 'ArrowRight', () => monitor()?.step(1)),
  command('Playback', 'left-10', '10 frames back', 'Shift+ArrowLeft', () => monitor()?.step(-10)),
  command('Playback', 'right-10', '10 frames forward', 'Shift+ArrowRight', () => monitor()?.step(10)),
  command('Highlights', 'mark-in', 'Mark in', 'I', () => markFromKeyboard('in')),
  command('Highlights', 'mark-out', 'Mark out', 'O', () => markFromKeyboard('out')),
  command('Highlights', 'add-highlight', 'Add highlight', 'H', () => store().addHighlight()),
  command('Editing', 'split', 'Split', 'S', () => edit((q) => splitClips(q, playhead.frame, store().selection))),
  command('Editing', 'delete', 'Delete', ['Delete', 'Backspace'], () => remove(store().ripple)),
  command('Editing', 'ripple-delete', 'Delete and close the space', ['Shift+Delete', 'Shift+Backspace'], () => remove(true)),
  command('Editing', 'marker', 'Add or remove a marker', 'M', () => edit((q) => addMarker(q, playhead.frame))),
  command('Editing', 'copy', 'Copy', 'Mod+C', () => { copy() }),
  command('Editing', 'cut', 'Cut', 'Mod+X', () => { if (copy()) remove(store().ripple) }),
  command('Editing', 'paste', 'Paste', 'Mod+V', () => { const { clipboard } = store(); if (clipboard) edit((q) => pasteClips(q, clipboard, playhead.frame)) }),
  command('Editing', 'duplicate', 'Duplicate', 'Mod+D', () => { const c = copy(); if (c) edit((q) => pasteClips(q, c, c.from + c.length)) }),
  command('Editing', 'undo', 'Undo', 'Mod+Z', () => store().undo()),
  command('Editing', 'redo', 'Redo', ['Mod+Shift+Z', 'Mod+Y'], () => store().redo()),
  command('Editing', 'deselect', 'Deselect', 'Escape', () => useStore.setState({ selection: [] })),
  command('View', 'fit', 'Fit the timeline', 'F', () => timelineView.fit()),
  command('View', 'zoom-in', 'Zoom in', ['+', '='], () => timelineView.zoom(1.5)),
  command('View', 'zoom-out', 'Zoom out', '-', () => timelineView.zoom(1 / 1.5)),
  command('View', 'safe-areas', 'Safe areas', 'G', () => useStore.setState((s) => ({ view: { ...s.view, safeAreas: !s.view.safeAreas } }))),
  command('Project', 'save', 'Save', 'Mod+S', () => void saveNow()),
  command('Project', 'cancel-render', 'Stop rendering', 'Mod+Shift+X', cancelAll),
  ...REACTIONS,
]

// --- Keys the user changed

const STORED = 'shortcuts'
let custom: Record<string, string[]> = {}
try { custom = JSON.parse(localStorage.getItem(STORED) ?? '{}') } catch { /* Start with the defaults. */ }
const listeners = new Set<() => void>()
export const onShortcuts = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const shortcuts = () => custom
export const keysOf = (c: Command) => custom[c.id] ?? c.keys

/** Gives a command a new key, taking it from any other. Null restores the default. */
export function setShortcut(id: string, key: string | null) {
  const next = { ...custom }
  if (key === null) delete next[id]
  else {
    for (const c of COMMANDS) if (c.id !== id && keysOf(c).includes(key)) next[c.id] = keysOf(c).filter((k) => k !== key)
    next[id] = [key]
  }
  custom = next
  localStorage.setItem(STORED, JSON.stringify(custom))
  listeners.forEach((l) => l())
}
export function resetShortcuts() {
  custom = {}
  localStorage.removeItem(STORED)
  listeners.forEach((l) => l())
}

export function keyName(e: KeyboardEvent): string {
  const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key
  // Shift is part of what makes "+", so naming it again would never match.
  const shift = e.shiftKey && (e.key.length > 1 || /[A-Z]/.test(key))
  return [(e.metaKey || e.ctrlKey) && 'Mod', e.altKey && 'Alt', shift && 'Shift', key].filter(Boolean).join('+')
}
const mac = /Mac/.test(navigator.platform)
const SYMBOLS: Record<string, string> = { Mod: mac ? '⌘' : 'Ctrl', Shift: mac ? '⇧' : 'Shift', Alt: mac ? '⌥' : 'Alt', ArrowLeft: '←', ArrowRight: '→' }
export const showKey = (key: string) => key.split(/\+(?=.)/).map((k) => SYMBOLS[k] ?? k).join(mac ? '' : '+')

export function onKeyDown(e: KeyboardEvent) {
  const key = keyName(e)
  if (key === 'Mod+S') { e.preventDefault(); return void saveNow() }
  const target = e.target as HTMLElement
  if (document.querySelector('dialog[open]')) return
  if (target.matches('input:not([type=range]):not([type=checkbox]), textarea, select')) return
  if ((key === 'Mod+C' || key === 'Mod+X') && getSelection()?.toString()) return
  const found = COMMANDS.find((c) => keysOf(c).includes(key))
  if (!found) return
  e.preventDefault()
  found.run()
}
