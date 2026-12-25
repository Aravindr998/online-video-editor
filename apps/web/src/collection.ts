import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'
import { create } from 'zustand'
import type { LibraryItem } from '@editor/core'
import { fingerprint } from './engine/media.ts'
import { listProjects, removeItems, saveItem } from './engine/storage.ts'

/**
 * The user's own sounds, for every project. They are copied into this browser and are never part of the website:
 * people add sounds they may use but not pass on.
 */
export interface CollectionSound extends LibraryItem { kind: 'sound'; durationUs: number; group: string; collection: string }

const KEY = 'sound-collection'
const OWN = 'My sounds'
/** Videos count too: only their sound is used. */
const SOUND_FILES = /\.(mp3|wav|ogg|m4a|aac|flac|opus|mp4|webm|mov|m4v)$/i
const MAX_BYTES = 100e6
const NAMES = 'sound-names.json'

const read = (): CollectionSound[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') } catch { return [] } }
export const useCollection = create<{ sounds: CollectionSound[] }>(() => ({ sounds: read() }))
const write = (sounds: CollectionSound[]) => { localStorage.setItem(KEY, JSON.stringify(sounds)); useCollection.setState({ sounds }) }
addEventListener('storage', (e) => { if (e.key === KEY) useCollection.setState({ sounds: read() }) })

export const findInCollection = (id: string) => useCollection.getState().sounds.find((s) => s.id === id)

/** A file and its place inside the chosen folder, such as `Uppbeat/sfx/pop.mp3`. */
export interface FolderFile { file: File; path: string }
export const inFolder = (files: File[]): FolderFile[] => files.map((file) => ({ file, path: file.webkitRelativePath.split('/').slice(1).join('/') }))

/** "cha-ching_final (1).mp3" → "Cha ching final" */
const tidy = (file: string) => {
  const name = file.replace(/\.[^.]+$/, '').replace(/\s*\(\d+\)$/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return name ? name[0]!.toUpperCase() + name.slice(1) : file
}

async function soundLength(file: File): Promise<number> {
  using input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const track = (await input.canRead()) ? await input.getPrimaryAudioTrack() : null
  if (!track || !(await track.canDecode())) throw new Error('No sound that can be read')
  return Math.round((await track.computeDuration()) * 1e6)
}

/**
 * Adds a chosen folder. Its first level of subfolders become collections of their own, and deeper ones become groups.
 * `sound-names.json` in the folder can give each file a better name, group and collection, or null to leave it out.
 */
export async function addSoundFolder(files: FolderFile[], onProgress: (done: number, total: number) => void = () => {}) {
  const list = files.find((f) => f.path === NAMES)?.file
  let names: Record<string, { name?: string; group?: string; collection?: string } | null> = {}
  if (list) try { names = JSON.parse(await list.text()) } catch { throw new Error(`"${NAMES}" can't be read.`) }
  const wanted = files.filter((f) => SOUND_FILES.test(f.path) && names[f.path] !== null)
  if (!wanted.length) throw new Error('There are no sounds in that folder.')
  const added = new Map(useCollection.getState().sounds.map((s) => [s.id, s]))
  const seen = new Set<string>()
  const failed: string[] = []
  let done = 0
  const queue = [...wanted]
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { file } = next
      const path = next.path.split('/')
      const given = names[next.path]
      try {
        if (file.size > MAX_BYTES) throw new Error('Too large')
        const id = `sound-${await fingerprint(file)}`
        if (!seen.has(id)) {
          seen.add(id)
          const durationUs = await soundLength(file)
          await saveItem(id, file)
          added.set(id, {
            id, kind: 'sound', durationUs, name: given?.name ?? tidy(file.name),
            group: given?.group ?? (path.length > 2 ? tidy(path.at(-2)!) : 'Other'), collection: given?.collection ?? (path.length > 1 ? path[0]! : OWN),
          })
        }
      } catch (error) {
        if ((error as Error).name === 'QuotaExceededError') throw new Error('There is not enough space in this browser for these sounds.')
        failed.push(file.name)
      }
      onProgress(++done, wanted.length)
    }
  }
  await Promise.all(Array.from({ length: 4 }, work))
  // Left out now, but perhaps added before.
  for (const f of files) {
    if (names[f.path] !== null) continue
    const id = `sound-${await fingerprint(f.file)}`
    if (!seen.has(id) && added.delete(id)) await forget([id])
  }
  write([...added.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })))
  navigator.storage.persist().catch(() => {})
  return { count: seen.size, failed }
}

/** Deletes the contents of sounds that no saved project uses. */
async function forget(ids: string[]) {
  const used = new Set((await listProjects()).flatMap((p) => (p.library ?? []).map((i) => i.id)))
  await removeItems(ids.filter((id) => !used.has(id)))
}

/** Brings in the folder the development server offers, if anything in it changed since last time. Removed sounds stay removed until then. */
export async function syncLocalSounds() {
  const files: { name: string; size: number; changed: number }[] = await (await fetch('/local-sounds/')).json()
  const state = JSON.stringify(files)
  if (!files.length || localStorage.getItem('local-sounds') === state) return
  const wanted = files.filter((f) => SOUND_FILES.test(f.name) || f.name === NAMES)
  const loaded = await Promise.all(wanted.map(async ({ name }) => ({ path: name, file: new File([await (await fetch(`/local-sounds/${encodeURIComponent(name)}`)).blob()], name) })))
  const { failed } = await addSoundFolder(loaded)
  if (failed.length) console.warn('These sounds could not be read:', failed)
  localStorage.setItem('local-sounds', state)
}

/** Removes one collection. Sounds that a saved project uses stay in that project. */
export async function removeCollection(collection: string) {
  const { sounds } = useCollection.getState()
  const gone = sounds.filter((s) => s.collection === collection)
  write(sounds.filter((s) => s.collection !== collection))
  await forget(gone.map((s) => s.id))
}

/** Names of the Shorts in all projects that use sounds of a collection. */
export async function usesOf(collection: string): Promise<string[]> {
  return (await listProjects()).flatMap((p) => {
    const ids = new Set((p.library ?? []).filter((i) => i.collection === collection).map((i) => i.id))
    return p.sequences.filter((q) => q.tracks.some((t) => t.clips.some((c) => c.content?.type === 'sound' && ids.has(c.content.soundId)))).map((q) => `${q.name} (${p.name})`)
  })
}

