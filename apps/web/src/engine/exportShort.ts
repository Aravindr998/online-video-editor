import type { Asset, Sequence } from '@editor/core'
import type { ExportCommand, ExportEvent } from './export.worker.ts'
import { getFile } from './media.ts'

export interface Destination { handle: FileSystemFileHandle; name: string; download: boolean }

const TEMP = 'export-'

/** Must run straight from a click, or the browser won't show the save dialog. Null means dismissed. */
export async function chooseDestination(title: string): Promise<Destination | null> {
  const name = `${title.replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/^[.\s]+/, '').trim().slice(0, 100) || 'Short'}.mp4`
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: name, types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
      })
      return { handle, name: handle.name, download: false }
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return null
      throw error
    }
  }
  const root = await navigator.storage.getDirectory()
  return { handle: await root.getFileHandle(`${TEMP}${crypto.randomUUID()}.mp4`, { create: true }), name, download: true }
}

export function startExport(sequence: Sequence, asset: Asset, destination: Destination, onEvent: (event: ExportEvent) => void) {
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' })
  const send = (command: ExportCommand) => worker.postMessage(command)
  const finish = async (event: ExportEvent) => {
    worker.terminate()
    if (event.type !== 'done') await removeIfEmpty(destination.handle)
    else if (destination.download) await download(destination)
    onEvent(event)
  }
  worker.onmessage = ({ data }: MessageEvent<ExportEvent>) => {
    if (data.type === 'progress') onEvent(data)
    else void finish(data)
  }
  worker.onerror = (event) => void finish({ type: 'error', message: event.message || 'The export worker crashed' })
  send({ type: 'start', file: getFile(asset.id), destination: destination.handle, sequence, asset })
  return () => send({ type: 'cancel' })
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
