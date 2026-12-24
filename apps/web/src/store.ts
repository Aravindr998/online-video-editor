import { create } from 'zustand'
import {
  allClips, applyShortsLayout, createSequence, DEFAULT_FACECAM_CROP, sequenceAssetId, setFacecamCrop,
  type Asset, type Highlight, type Rect, type Sequence,
} from '@editor/core'

export type MonitorName = 'source' | 'program'

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export const DEFAULT_PROJECT_NAME = 'Untitled project'

interface History { past: Sequence[]; future: Sequence[]; lastKey: string | null; lastAt: number }
const MAX_UNDO = 200

interface EditorState {
  /** Undo steps per Short. Not saved. */
  history: Record<string, History>
  /** Selected clip IDs in the open Short. */
  selection: string[]
  /** Whether trims and deletes close the space they leave. */
  ripple: boolean
  projectId: string
  projectName: string
  saveState: SaveState
  /** Recordings we can read right now. The rest need reconnecting. Not saved. */
  connected: Record<string, true>
  assets: Record<string, Asset>
  activeAssetId: string | null
  highlights: Highlight[]
  sequences: Sequence[]
  activeSequenceId: string | null
  /** Last crop used per source, so the next Short from it needs no setup. */
  facecamCrops: Record<string, Rect>
  markInUs: number | null
  markOutUs: number | null
  focused: MonitorName
  croppingSequenceId: string | null
  /** Adds a recording that was just opened. */
  addAsset(asset: Asset): void
  selectAsset(id: string): void
  setMark(edge: 'in' | 'out', us: number): void
  addHighlight(): void
  renameHighlight(id: string, name: string): void
  removeHighlight(id: string): void
  createShort(highlightId: string): void
  applyLayout(): void
  setCrop(crop: Rect): void
  /** Changes the open Short as one undo step. Quick edits with the same key share a step. */
  edit(change: (sequence: Sequence) => Sequence, key?: string): void
  /** Shows a drag in progress without recording it. */
  previewEdit(sequence: Sequence): void
  /** Records a finished drag, given the Short as it was before. */
  commitEdit(before: Sequence): void
  undo(): void
  redo(): void
}

const useStore = create<EditorState>()((set, get) => {
  const active = () => get().sequences.find((q) => q.id === get().activeSequenceId)
  const replace = (next: Sequence, history?: History) => set((s) => {
    const ids = new Set(allClips(next).map((c) => c.id))
    return {
      sequences: s.sequences.map((q) => (q.id === next.id ? next : q)),
      selection: s.selection.every((id) => ids.has(id)) ? s.selection : s.selection.filter((id) => ids.has(id)),
      ...(history && { history: { ...s.history, [next.id]: history } }),
    }
  })
  const historyOf = (id: string): History => get().history[id] ?? { past: [], future: [], lastKey: null, lastAt: 0 }
  const step = (from: 'past' | 'future', to: 'past' | 'future') => {
    const current = active()
    if (!current) return
    const history = historyOf(current.id)
    const next = history[from].at(-1)
    if (!next) return
    replace(next, { ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], current], lastKey: null })
  }
  return {
    projectId: crypto.randomUUID(), projectName: DEFAULT_PROJECT_NAME, saveState: 'idle', connected: {},
    history: {}, selection: [], ripple: true,
    assets: {}, activeAssetId: null, highlights: [], sequences: [], activeSequenceId: null,
    facecamCrops: {}, markInUs: null, markOutUs: null, focused: 'source', croppingSequenceId: null,

    addAsset: (asset) => set((s) => ({
      assets: { ...s.assets, [asset.id]: asset }, activeAssetId: asset.id,
      connected: { ...s.connected, [asset.id]: true },
      markInUs: null, markOutUs: null, focused: 'source',
    })),
    selectAsset: (id) => set((s) => (id === s.activeAssetId ? s : {
      activeAssetId: id, markInUs: null, markOutUs: null, focused: 'source',
    })),
    // Moving one mark past the other clears the other instead of making a negative range.
    setMark: (edge, us) => set((s) => edge === 'in'
      ? { markInUs: us, markOutUs: s.markOutUs !== null && s.markOutUs > us ? s.markOutUs : null }
      : { markOutUs: us, markInUs: s.markInUs !== null && s.markInUs < us ? s.markInUs : null }),
    addHighlight: () => set((s) => {
      if (!s.activeAssetId || s.markInUs === null || s.markOutUs === null) return s
      const highlight: Highlight = {
        id: crypto.randomUUID(), assetId: s.activeAssetId, name: `Highlight ${s.highlights.length + 1}`,
        inUs: s.markInUs, outUs: s.markOutUs,
      }
      return { highlights: [...s.highlights, highlight], markInUs: null, markOutUs: null }
    }),
    renameHighlight: (id, name) => set((s) => ({ highlights: s.highlights.map((h) => (h.id === id ? { ...h, name } : h)) })),
    removeHighlight: (id) => set((s) => ({ highlights: s.highlights.filter((h) => h.id !== id) })),
    createShort: (highlightId) => {
      const { highlights, assets } = get()
      const highlight = highlights.find((h) => h.id === highlightId)
      const asset = highlight && assets[highlight.assetId]
      if (!asset) return
      const sequence = createSequence(highlight, asset)
      set((s) => ({
        sequences: [...s.sequences, sequence], activeSequenceId: sequence.id, focused: 'program',
        croppingSequenceId: null, selection: [],
      }))
    },
    applyLayout: () => {
      const s = get()
      const sequence = s.sequences.find((q) => q.id === s.activeSequenceId)
      const assetId = sequence && sequenceAssetId(sequence)
      if (!assetId) return
      const known = s.facecamCrops[assetId]
      get().edit((q) => applyShortsLayout(q, known ?? DEFAULT_FACECAM_CROP))
      if (!known) set({ croppingSequenceId: s.activeSequenceId })
    },
    setCrop: (crop) => {
      const sequence = active()
      const assetId = sequence && sequenceAssetId(sequence)
      get().edit((q) => setFacecamCrop(q, crop), 'crop')
      if (assetId) set((s) => ({ facecamCrops: { ...s.facecamCrops, [assetId]: crop } }))
    },
    edit: (change, key) => {
      const current = active()
      const next = current && change(current)
      if (!current || next === current) return
      const history = historyOf(current.id)
      const now = Date.now()
      const joined = !!key && key === history.lastKey && now - history.lastAt < 1000
      replace(next!, {
        past: joined ? history.past : [...history.past, current].slice(-MAX_UNDO), future: [], lastKey: key ?? null, lastAt: now,
      })
    },
    previewEdit: (sequence) => replace(sequence),
    commitEdit: (before) => {
      const current = active()
      if (!current || current === before) return
      replace(current, { past: [...historyOf(before.id).past, before].slice(-MAX_UNDO), future: [], lastKey: null, lastAt: 0 })
    },
    undo: () => step('past', 'future'),
    redo: () => step('future', 'past'),
  }
})

export default useStore
export const useActiveSequence = () => useStore((s) => s.sequences.find((q) => q.id === s.activeSequenceId) ?? null)
