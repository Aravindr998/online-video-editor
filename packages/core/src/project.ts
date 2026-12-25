import type { Asset, Highlight, LibraryItem, Rect, Sequence } from './model.ts'
import type { Transcripts } from './captions.ts'
import { expandCompounds } from './compound.ts'

/** Raise this and add a migration in parseProject whenever saved data changes shape. */
export const SCHEMA_VERSION = 3

export interface Project {
  schemaVersion: number
  id: string
  name: string
  updatedAt: number
  assets: Record<string, Asset>
  highlights: Highlight[]
  sequences: Sequence[]
  facecamCrops: Record<string, Rect>
  /** Words per recording. Shared by every Short made from it. */
  transcripts: Transcripts
  /** Images, sounds, fonts and colour tables. Their contents are stored separately. */
  library: LibraryItem[]
  activeAssetId: string | null
  activeSequenceId: string | null
  markInUs: number | null
  markOutUs: number | null
}

/** Checks saved data before the editor uses it. Throws a message that can be shown to the user. */
export function parseProject(data: unknown): Project {
  const p = data as Partial<Project> | null | undefined
  if (!p || typeof p !== 'object' || typeof p.schemaVersion !== 'number') throw new Error('This project is damaged and can\'t be opened.')
  if (p.schemaVersion > SCHEMA_VERSION) throw new Error('This project was saved by a newer version of the editor. Reload the page to update.')
  const { assets, highlights, sequences } = p
  if (typeof p.id !== 'string' || typeof p.name !== 'string' || !assets || !p.facecamCrops
    || !Array.isArray(highlights) || !Array.isArray(sequences)
    || highlights.some((h) => !assets[h.assetId])
    || sequences.some((q) => expandCompounds(q).tracks.some((t) => t.clips.some((c) => !c.content && !assets[c.assetId])))) {
    throw new Error('This project is damaged and can\'t be opened.')
  }
  // Version 1 had no transcripts or library, and version 2 no compounds, masks, curves, groups or playing backwards.
  // Everything they did have still means the same.
  return { ...p, schemaVersion: SCHEMA_VERSION, transcripts: p.transcripts ?? {}, library: p.library ?? [] } as Project
}
