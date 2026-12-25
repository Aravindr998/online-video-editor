import { audioClips, expandCompounds, speechSpans, type Asset, type CaptionPlan, type Sequence } from '@editor/core'
import type { ExportCommand, ExportEvent } from './export.worker.ts'
import { getFile } from './media.ts'
import { MIX_CHUNK_SECONDS, MixRenderer } from './mix.ts'
import { exportProblem, outputOf } from './support.ts'

export interface Destination { handle: FileSystemFileHandle; name: string; download: boolean }

const TEMP = 'export-'

const fileName = (title: string, extension: string) =>
  `${title.replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/^[.\s]+/, '').trim().slice(0, 100) || 'Short'}.${extension}`

/** Must run straight from a click, or the browser won't show the save dialog. Null means dismissed. */
export async function chooseDestination(sequence: Sequence): Promise<Destination | null> {
  const { extension } = outputOf(sequence)
  const name = fileName(sequence.name, extension)
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: name, types: [{ description: `${extension.toUpperCase()} video`, accept: { [`video/${extension}`]: [`.${extension}`] } }],
      })
      return { handle, name: handle.name, download: false }
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return null
      throw error
    }
  }
  return temporary(name)
}

/** One place for several files: a chosen folder, or the downloads. Never replaces a file that is already there. */
export async function chooseFolder(): Promise<((sequence: Sequence) => Promise<Destination>) | null> {
  if (!('showDirectoryPicker' in window)) return (q) => temporary(fileName(q.name, outputOf(q).extension))
  let folder: FileSystemDirectoryHandle
  try {
    folder = await (window as any).showDirectoryPicker({ mode: 'readwrite' })
  } catch (error) {
    if ((error as DOMException).name === 'AbortError') return null
    throw error
  }
  return async (q) => {
    const { extension } = outputOf(q)
    for (let n = 1; ; n++) {
      const name = fileName(n === 1 ? q.name : `${q.name} (${n})`, extension)
      const taken = await folder.getFileHandle(name).then(() => true, () => false)
      if (!taken) return { handle: await folder.getFileHandle(name, { create: true }), name, download: false }
    }
  }
}

async function temporary(name: string): Promise<Destination> {
  const root = await navigator.storage.getDirectory()
  return { handle: await root.getFileHandle(`${TEMP}${crypto.randomUUID()}`, { create: true }), name, download: true }
}

export function startExport(whole: Sequence, assets: Record<string, Asset>, captions: CaptionPlan | undefined, destination: Destination, onEvent: (event: ExportEvent) => void) {
  const sequence = expandCompounds(whole)
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' })
  const send = (command: ExportCommand, transfer: Transferable[] = []) => worker.postMessage(command, transfer)
  const files = Object.fromEntries(Object.keys(assets).map((id) => [id, getFile(id)]))
  // Mixed on this side because workers have no Web Audio.
  const mix = new MixRenderer(sequence, files, captions ? speechSpans(captions.cues, sequence) : [])
  let over = false
  const finish = async (event: ExportEvent) => {
    if (over) return
    over = true
    worker.terminate()
    mix.canceled = true
    mix.dispose()
    if (event.type !== 'done') await removeIfEmpty(destination.handle)
    else if (destination.download) await download(destination)
    onEvent(event)
  }
  const fail = (error: unknown) => void finish({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  let mixed = 0
  let sampleRate = 0
  const sendAudio = async () => {
    const seconds = Math.min(MIX_CHUNK_SECONDS, mix.seconds - mixed)
    if (seconds * sampleRate < 1) return send({ type: 'audio', samples: null })
    const samples = await mix.render(mixed, seconds, sampleRate)
    mixed += seconds
    if (!over) send({ type: 'audio', samples }, samples.map((s) => s.buffer))
  }
  worker.onmessage = ({ data }: MessageEvent<ExportEvent>) => {
    if (data.type === 'progress') onEvent(data)
    else if (data.type === 'needAudio') sendAudio().catch((error) => { if (!mix.canceled) fail(error) })
    else void finish(data)
  }
  worker.onerror = (event) => void finish({ type: 'error', message: event.message || 'The export worker crashed' })
  void (async () => {
    const hasAudio = audioClips(sequence).length > 0
    const problem = await exportProblem(sequence, hasAudio)
    if (problem) throw new Error(problem)
    sampleRate = hasAudio ? await mix.sampleRate() : 0
    if (sampleRate === 44_100 && outputOf(sequence).audio === 'opus') sampleRate = 48_000
    if (!over) send({ type: 'start', files, assets, destination: destination.handle, sequence, captions, sampleRate: sampleRate || null })
  })().catch(fail)
  return () => {
    mix.canceled = true
    if (sampleRate || !audioClips(sequence).length) send({ type: 'cancel' })
    else void finish({ type: 'canceled' })
  }
}

/** The save dialog creates an empty file up front. Don't leave it behind, but never delete real content. */
async function removeIfEmpty(handle: FileSystemFileHandle) {
  try {
    if ((await handle.getFile()).size === 0) await (handle as any).remove()
  } catch { /* Nothing to clean up. */ }
}

async function download({ handle, name }: Destination) {
  const url = URL.createObjectURL(await handle.getFile())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Browser storage used by past downloads. A day old means the download is long finished. */
export async function clearOldExports() {
  const root = await navigator.storage.getDirectory()
  for await (const [name, handle] of (root as any).entries()) {
    if (!name.startsWith(TEMP) || handle.kind !== 'file') continue
    if (Date.now() - (await handle.getFile()).lastModified > 86_400_000) await root.removeEntry(name).catch(() => {})
  }
}
