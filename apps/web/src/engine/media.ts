import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'
import { snapFps, type Asset } from '@editor/core'

/** Files stay on disk. We keep only a handle to them, outside the project data. */
const files = new Map<string, { file: File; url: string }>()

export const getFile = (assetId: string) => files.get(assetId)!.file
/** A blob URL is a reference: the browser reads the parts it needs, never the whole file. */
export const fileUrl = (assetId: string) => files.get(assetId)!.url

const PICKER_TYPES = [{
  description: 'Video',
  accept: { 'video/*': ['.mp4', '.m4v', '.mov', '.webm', '.mkv'] as `.${string}`[] },
}]

export interface Picked {
  file: File
  /** Lets us find the file again after a reload. Missing in browsers without the file system API. */
  handle: FileSystemFileHandle | null
}

export async function pickVideo(): Promise<Picked | null> {
  if ('showOpenFilePicker' in window) {
    try {
      const [handle] = await (window as any).showOpenFilePicker({ types: PICKER_TYPES })
      return { file: await handle.getFile(), handle }
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return null
      throw error
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'video/*,.mkv'
    input.onchange = () => resolve(input.files?.[0] ? { file: input.files[0], handle: null } : null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}

/** Files dropped on the page. Call it during the drop event itself: afterwards the browser hides them. */
export function droppedFiles(data: DataTransfer): Promise<Picked>[] {
  return [...data.items].filter((i) => i.kind === 'file').map(async (item) => {
    const file = item.getAsFile()
    const handle = await Promise.resolve((item as any).getAsFileSystemHandle?.()).catch(() => null)
    if (!file || handle?.kind === 'directory') throw new Error('Drop files, not folders.')
    return { file, handle: handle ?? null }
  })
}

/** Identifies a recording from its size and three small samples, so even 20 GB files take milliseconds. */
export async function fingerprint(file: File): Promise<string> {
  const CHUNK = 65_536
  const starts = [0, Math.floor(file.size / 2), Math.max(0, file.size - CHUNK)]
  const sample = await new Blob([String(file.size), ...starts.map((at) => file.slice(at, at + CHUNK))]).arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', sample))
  return [...hash.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Makes a recording usable. Call only with a file whose fingerprint is this asset's ID. */
export function connectFile(assetId: string, file: File) {
  if (!files.has(assetId)) files.set(assetId, { file, url: URL.createObjectURL(file) })
}

export async function importVideo(file: File): Promise<Asset> {
  using input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  if (!(await input.canRead())) throw new Error(`"${file.name}" is not a video file this editor can read.`)
  const video = await input.getPrimaryVideoTrack()
  if (!video) throw new Error(`"${file.name}" has no video.`)
  const codec = await video.getCodec()
  if (!codec || !(await video.canDecode())) {
    throw new Error(`This browser can't decode the ${codec?.toUpperCase() ?? 'unknown'} video in "${file.name}".`)
  }
  if (await video.getRotation()) throw new Error('Rotated phone recordings are not supported yet.')
  const audio = await input.getPrimaryAudioTrack()
  if (audio && !(await audio.canDecode())) {
    throw new Error(`This browser can't decode the audio in "${file.name}" (${(await audio.getCodec()) ?? 'unknown format'}).`)
  }
  const seconds = (await input.getDurationFromMetadata()) ?? (await input.computeDuration())
  const rate = await video.computeFrameRateMetrics()

  const asset: Asset = {
    id: await fingerprint(file), name: file.name, size: file.size,
    width: await video.getDisplayWidth(), height: await video.getDisplayHeight(),
    fps: snapFps(rate.bestGuessFrameRate), durationUs: Math.round(seconds * 1e6),
    videoCodec: codec, audioCodec: (await audio?.getCodec()) ?? null,
  }
  connectFile(asset.id, file)
  return asset
}
