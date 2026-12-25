import { create } from 'zustand'
import {
  allClips, applyLayout, applyShortsLayout, applyTemplate, CAPTION_PRESETS, captionCues, createSequence, DEFAULT_FACECAM_CROP, duplicateSequence, hasShortsLayout,
  sequenceAssetId, setFacecamCrop,
  type Asset, type CaptionPlan, type Clipboard, type EffectTarget, type Highlight, type Layout, type LibraryItem, type Rect, type Sequence, type Template, type Transcripts, type Word,
} from '@editor/core'

export type MonitorName = 'source' | 'program'

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export const DEFAULT_PROJECT_NAME = 'Untitled project'

interface History { past: Sequence[]; future: Sequence[]; lastKey: string | null; lastAt: number }
const MAX_UNDO = 200

export type SidebarTab = 'project' | 'media' | 'layout' | 'effects' | 'text' | 'audio'
/** How the program monitor looks. Never affects the exported file. */
export interface View { scale: number; plain: boolean; safeAreas: boolean; safe: SafeAreas; single: boolean; reactions: boolean }
/** How much of each side the apps cover, as a share of the picture. */
export interface SafeAreas { top: number; bottom: number; right: number }
export const USUAL_SAFE: SafeAreas = { top: 0.08, bottom: 0.2, right: 0.14 }
const SAFE = 'safe-areas'
export function setSafeAreas(change: Partial<SafeAreas>) {
  const safe = { ...useStore.getState().view.safe, ...change }
  localStorage.setItem(SAFE, JSON.stringify(safe))
  useStore.setState((s) => ({ view: { ...s.view, safe } }))
}
const readSafeAreas = (): SafeAreas => { try { return { ...USUAL_SAFE, ...JSON.parse(localStorage.getItem(SAFE) ?? '{}') } } catch { return USUAL_SAFE } }

const TEMPLATES = 'templates'
interface SavedTemplates { list: Template[]; defaultId: string | null }
function readTemplates(): SavedTemplates {
  try { return JSON.parse(localStorage.getItem(TEMPLATES) ?? '') as SavedTemplates } catch { return { list: [], defaultId: null } }
}

interface EditorState {
  /** Kept in this browser for every project. */
  templates: SavedTemplates
  setTemplates(templates: SavedTemplates): void
  /** Words spoken in each recording. */
  transcripts: Transcripts
  setWords(assetId: string, words: Word[]): void
  library: LibraryItem[]
  tab: SidebarTab
  view: View
  clipboard: Clipboard | null
  createShorts(highlightIds: string[], template?: Template | null): void
  duplicateShort(id: string): void
  removeShort(id: string): void
  updateHighlight(id: string, change: Partial<Highlight>): void
  addHighlights(highlights: Omit<Highlight, 'id'>[]): void
  chooseLayout(layout: Layout): void
  useTemplate(template: Template): void
  /** Undo steps per Short. Not saved. */
  history: Record<string, History>
  /** Selected clip IDs in the open Short. */
  selection: string[]
  /** Whether trims and deletes close the space they leave. */
  ripple: boolean
  /** What dragging or clicking the timeline does: move, move between the neighbours, or cut. Not saved. */
  tool: 'move' | 'slide' | 'blade'
  /** The clip whose mask is being changed on the picture. Not saved. */
  masking: { clipId: string; drawing: boolean } | null
  /** Which layer new effects change; `auto` leaves it to each effect. Not saved. */
  effectTarget: 'auto' | EffectTarget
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
  /** Adds a recording that was just opened. Without `show`, the source monitor stays on the current one. */
  addAsset(asset: Asset, show?: boolean): void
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
    // The finished file no longer shows this version.
    if (next.status === 'exported') next = { ...next, status: 'draft' }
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
    history: {}, selection: [], ripple: true, tool: 'move', masking: null, effectTarget: 'auto',
    assets: {}, activeAssetId: null, highlights: [], sequences: [], activeSequenceId: null,
    facecamCrops: {}, markInUs: null, markOutUs: null, focused: 'source', croppingSequenceId: null,
    templates: readTemplates(), transcripts: {}, library: [], tab: 'project', clipboard: null,
    view: { scale: 1, plain: false, safeAreas: false, safe: readSafeAreas(), single: false, reactions: false },

    setTemplates: (templates) => {
      localStorage.setItem(TEMPLATES, JSON.stringify(templates))
      set({ templates })
    },
    setWords: (assetId, words) => set((s) => ({ transcripts: { ...s.transcripts, [assetId]: words } })),
    updateHighlight: (id, change) => set((s) => ({ highlights: s.highlights.map((h) => (h.id === id ? { ...h, ...change } : h)) })),
    addHighlights: (added) => set((s) => ({
      highlights: [...s.highlights, ...added.map((h) => ({ ...h, id: crypto.randomUUID() }))].sort((a, b) => a.inUs - b.inUs),
    })),
    createShorts: (ids, chosen) => {
      const { highlights, assets, facecamCrops, templates } = get()
      const template = chosen === undefined ? templates.list.find((t) => t.id === templates.defaultId) : chosen
      let needsCrop = false
      const made = ids.flatMap((id) => {
        const highlight = highlights.find((h) => h.id === id)
        const asset = highlight && assets[highlight.assetId]
        if (!asset) return []
        const plain = { ...createSequence(highlight, asset), highlightId: id, status: 'draft' as const }
        const known = facecamCrops[asset.id]
        if (template) {
          needsCrop = !known && !template.facecamCrop
          return [applyTemplate(plain, template, known)]
        }
        // With the webcam already marked on this recording, there is nothing left to ask.
        return [known ? applyShortsLayout(plain, known) : plain]
      })
      const last = made.at(-1)
      if (!last) return
      set((s) => ({
        sequences: [...s.sequences, ...made], activeSequenceId: last.id, focused: 'program', selection: [],
        croppingSequenceId: needsCrop ? last.id : null,
      }))
    },
    duplicateShort: (id) => set((s) => {
      const from = s.sequences.find((q) => q.id === id)
      if (!from) return s
      const copy = duplicateSequence(from)
      return { sequences: s.sequences.flatMap((q) => (q === from ? [q, copy] : [q])), activeSequenceId: copy.id, croppingSequenceId: null, selection: [] }
    }),
    removeShort: (id) => set((s) => {
      const { [id]: _, ...history } = s.history
      return {
        sequences: s.sequences.filter((q) => q.id !== id), history,
        ...(s.activeSequenceId === id && { activeSequenceId: null, croppingSequenceId: null, selection: [] }),
      }
    }),
    chooseLayout: (layout) => {
      const sequence = active()
      if (!sequence) return
      if (!hasShortsLayout(sequence)) get().applyLayout()
      // Going from one layout with a moving backdrop to another keeps the one that was chosen.
      get().edit((q) => applyLayout(q, layout.background?.type === 'animated' && q.background?.type === 'animated' ? { ...layout, background: q.background } : layout), 'layout')
    },
    useTemplate: (template) => {
      const s = get()
      const assetId = active() && sequenceAssetId(active()!)
      if (!assetId) return
      s.edit((q) => applyTemplate(q, template, s.facecamCrops[assetId]))
      if (!s.facecamCrops[assetId] && !template.facecamCrop) set({ croppingSequenceId: s.activeSequenceId })
    },

    addAsset: (asset, show = true) => set((s) => ({
      assets: { ...s.assets, [asset.id]: asset },
      connected: { ...s.connected, [asset.id]: true },
      ...((show || !s.activeAssetId) && { activeAssetId: asset.id, markInUs: null, markOutUs: null, focused: 'source' }),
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
    createShort: (highlightId) => get().createShorts([highlightId]),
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

/** Adds something and selects it, so it can be changed right away. */
export function editAndSelect(change: (sequence: Sequence) => Sequence) {
  const { edit } = useStore.getState()
  const clips = () => { const s = useStore.getState(); return allClips(s.sequences.find((q) => q.id === s.activeSequenceId)!) }
  const known = new Set(clips().map((c) => c.id))
  edit(change)
  useStore.setState({ selection: clips().filter((c) => !known.has(c.id)).map((c) => c.id) })
}

/** Captions of a Short, worked out once per change. */
const plans = new WeakMap<Sequence, { words: Transcripts; plan: CaptionPlan | undefined }>()
export function captionsOf(sequence: Sequence, transcripts: Transcripts): CaptionPlan | undefined {
  const known = plans.get(sequence)
  if (known?.words === transcripts) return known.plan
  // Without caption settings the words are still needed to know when someone speaks.
  const speech = sequence.tracks.some((t) => t.duck?.trigger === 'speech')
  const settings = sequence.captions
  const plan = settings || speech
    ? { settings: settings ?? { ...CAPTION_PRESETS[0]!.settings, hidden: true }, cues: captionCues(sequence, transcripts, settings?.maxWords ?? 4) }
    : undefined
  plans.set(sequence, { words: transcripts, plan })
  return plan
}
export const useClip = () => {
  const sequence = useActiveSequence()
  const id = useStore((s) => s.selection[0])
  return (id && sequence && allClips(sequence).find((c) => c.id === id)) || null
}
