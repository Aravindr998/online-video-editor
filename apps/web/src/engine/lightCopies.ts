import { create } from 'zustand'
import { expandCompounds, merge, sourceRange, type Asset, type Highlight, type Sequence } from '@editor/core'
import { runTask } from '../tasks.ts'
import type { CopyEvent, CopyRequest } from './copy.worker.ts'
import { getFile } from './media.ts'
import type { LightCopy } from './preview.worker.ts'
import { listProjects } from './storage.ts'

/*
 * Light copies are small versions of a recording, or of parts of it, that only the preview reads. Exports always use the
 * original. They are kept in the browser's private file system under a name that says what they hold.
 */

export const COPY_HEIGHTS = [360, 480, 720] as const
export interface CopyInfo extends LightCopy { assetId: string; height: number }
const PREFIX = 'light-'
const USE = 'use-light-copies'

export const useCopies = create<{ list: CopyInfo[]; on: boolean }>()(() => ({ list: [], on: localStorage.getItem(USE) !== 'no' }))
export function useLightCopies(on: boolean) {
  localStorage.setItem(USE, on ? 'yes' : 'no')
  useCopies.setState({ on })
}

/** What the preview may read instead of the originals. The sharpest comes first. */
export const copiesFor = (assetIds: string[], { list, on }: { list: CopyInfo[]; on: boolean }): Record<string, LightCopy[]> =>
  (on ? Object.fromEntries(assetIds.map((id) => [id, list.filter((c) => c.assetId === id)]).filter(([, c]) => c!.length)) : {})

const parse = (name: string) => {
  const [, assetId, height, from, to] = name.match(/^light-(.+)-(\d+)-(\d+)-(\d+)\.mp4$/) ?? []
  return assetId ? { key: name, assetId, height: Number(height), fromUs: Number(from), toUs: Number(to) } : null
}

/** Finds the copies made earlier. Those of recordings that no project has any more are deleted, and so are unfinished ones. */
export async function loadCopies(current: string[]) {
  const root = await navigator.storage.getDirectory()
  const known = new Set([...current, ...(await listProjects()).flatMap((p) => Object.keys(p.assets ?? {}))])
  const list: CopyInfo[] = []
  for await (const [name, handle] of (root as any).entries()) {
    if (!name.startsWith(PREFIX) || handle.kind !== 'file') continue
    const info = parse(name)
    const file: File = await handle.getFile()
    if (info && known.has(info.assetId) && file.size) list.push({ ...info, file })
    // Another tab may be writing an empty one right now.
    else if (!info || !known.has(info.assetId) || Date.now() - file.lastModified > 86_400_000) await root.removeEntry(name).catch(() => {})
  }
  useCopies.setState({ list: sorted(list) })
}
const sorted = (list: CopyInfo[]) => list.sort((a, b) => b.height - a.height || a.fromUs - b.fromUs)

export async function removeCopy(copy: CopyInfo) {
  useCopies.setState((s) => ({ list: s.list.filter((c) => c.key !== copy.key) }))
  await (await navigator.storage.getDirectory()).removeEntry(copy.key).catch(() => {})
}

/** The stopped worker keeps the file locked for a moment longer. */
async function removeUnfinished(root: FileSystemDirectoryHandle, key: string) {
  for (let i = 0; i < 20; i++) {
    if (await root.removeEntry(key).then(() => true, (e) => e.name === 'NotFoundError')) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** Room around a highlight, so a Short can still be trimmed longer. */
const MARGIN_US = 5e6

/** The parts of a recording that highlights and Shorts use, joined where they are close. */
export function usedRanges(asset: Asset, highlights: Highlight[], sequences: Sequence[]): [number, number][] {
  const used: [number, number][] = [
    ...highlights.filter((h) => h.assetId === asset.id).map((h): [number, number] => [h.inUs, h.outUs]),
    ...sequences.flatMap((q) => expandCompounds(q).tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips)
      .filter((c) => c.assetId === asset.id).map((c) => sourceRange({ ...c, durationFrames: Math.max(1, c.durationFrames) }, q.fps))),
  ]
  return merge(used.map(([a, b]): [number, number] => [Math.max(0, Math.floor(a - MARGIN_US)), Math.min(asset.durationUs, Math.ceil(b + MARGIN_US))]))
}

export const copyTask = (assetId: string) => `copy-${assetId}`

/** Makes copies of these parts, one after another. Finished ones are kept if it is stopped. */
export function makeCopies(asset: Asset, height: number, ranges: [number, number][]): Promise<boolean> {
  const missing = ranges.filter(([a, b]) => !useCopies.getState().list.some((c) => c.assetId === asset.id && c.height === height && c.fromUs <= a && c.toUs >= b))
  if (!missing.length) return Promise.resolve(true)
  const total = missing.reduce((n, [a, b]) => n + b - a, 0)
  return runTask(copyTask(asset.id), `Light copy of ${asset.name}`, async (signal, progress) => {
    let finished = 0
    for (const [fromUs, toUs] of missing) {
      const key = `${PREFIX}${asset.id}-${height}-${fromUs}-${toUs}.mp4`
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle(key, { create: true })
      const width = Math.round((height * asset.width) / asset.height / 2) * 2
      const worker = new Worker(new URL('./copy.worker.ts', import.meta.url), { type: 'module' })
      try {
        await new Promise<void>((resolve, reject) => {
          signal.throwIfAborted()
          signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')), { once: true })
          worker.onerror = (e) => reject(new Error(e.message || 'Making the light copy stopped unexpectedly.'))
          worker.onmessage = ({ data }: MessageEvent<CopyEvent>) => {
            if (data.type === 'progress') progress((finished + data.done * (toUs - fromUs)) / total)
            else if (data.type === 'done') resolve()
            else reject(new Error(data.message))
          }
          worker.postMessage({ file: getFile(asset.id), handle, width, height, from: fromUs / 1e6, to: toUs / 1e6 } satisfies CopyRequest)
        })
      } catch (error) {
        worker.terminate()
        await removeUnfinished(root, key)
        throw error
      }
      worker.terminate()
      finished += toUs - fromUs
      const file = await handle.getFile()
      // One copy inside the new one is no longer needed.
      const { list } = useCopies.getState()
      const covered = list.filter((c) => c.assetId === asset.id && c.height === height && c.fromUs >= fromUs && c.toUs <= toUs)
      useCopies.setState({ list: sorted([...list.filter((c) => !covered.includes(c)), { key, assetId: asset.id, height, fromUs, toUs, file }]) })
      for (const c of covered) await root.removeEntry(c.key).catch(() => {})
    }
  })
}
