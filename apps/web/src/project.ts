import { parseCube, parseProject, SCHEMA_VERSION, type LibraryItem, type Project } from '@editor/core'
import { connectFile, fingerprint, importVideo, pickVideo, type Picked } from './engine/media.ts'
import { loadSound } from './engine/mix.ts'
import { loadHandle, loadItem, loadProject, removeHandle, removeProject, saveHandle, saveItem, saveProject } from './engine/storage.ts'
import useStore, { DEFAULT_PROJECT_NAME } from './store.ts'

const LAST_OPENED = 'last-project'
const SAVE_DELAY = 300
const SAVED_FIELDS = [
  'projectId', 'projectName', 'assets', 'highlights', 'sequences', 'facecamCrops',
  'transcripts', 'library', 'activeAssetId', 'activeSequenceId', 'markInUs', 'markOutUs',
] as const

let timer: ReturnType<typeof setTimeout> | undefined
let switching = false
let releaseLock = () => {}

function snapshot(): Project {
  const s = useStore.getState()
  return {
    schemaVersion: SCHEMA_VERSION, id: s.projectId, name: s.projectName.trim() || DEFAULT_PROJECT_NAME, updatedAt: Date.now(),
    assets: s.assets, highlights: s.highlights, sequences: s.sequences, facecamCrops: s.facecamCrops,
    transcripts: s.transcripts, library: s.library,
    activeAssetId: s.activeAssetId, activeSequenceId: s.activeSequenceId, markInUs: s.markInUs, markOutUs: s.markOutUs,
  }
}

useStore.subscribe((state, previous) => {
  if (switching || SAVED_FIELDS.every((key) => state[key] === previous[key])) return
  clearTimeout(timer)
  timer = setTimeout(() => void saveNow(), SAVE_DELAY)
  if (state.saveState !== 'saving') useStore.setState({ saveState: 'saving' })
})

/** Writes pending changes now. Resolves false if they could not be saved. */
export async function saveNow(): Promise<boolean> {
  if (timer === undefined && useStore.getState().saveState !== 'error') return true
  clearTimeout(timer)
  timer = undefined
  const project = snapshot()
  try {
    await saveProject(project)
    if (useStore.getState().projectId !== project.id) return true
    localStorage.setItem(LAST_OPENED, project.id)
    if (timer === undefined) useStore.setState({ saveState: 'saved' })
    return true
  } catch (error) {
    console.error(error)
    useStore.setState({ saveState: 'error' })
    return false
  }
}

/** One tab per project, so two tabs can't overwrite each other. Waits briefly, as a reloading page still holds its lock. */
async function lock(id: string): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    navigator.locks.request(`project:${id}`, { signal: AbortSignal.timeout(1000) }, () =>
      new Promise<void>((release) => resolve(release))).catch(() => resolve(null))
  })
}

async function show(state: Partial<ReturnType<typeof useStore.getState>>, release: () => void) {
  switching = true
  useStore.setState({ croppingSequenceId: null, focused: 'source', history: {}, selection: [], ...state })
  switching = false
  releaseLock()
  releaseLock = release
}

export async function newProject() {
  if (!(await saveNow())) throw new Error('The current project could not be saved, so it is still open.')
  const projectId = crypto.randomUUID()
  await show({
    projectId, projectName: DEFAULT_PROJECT_NAME, saveState: 'idle', assets: {}, highlights: [], sequences: [], facecamCrops: {}, transcripts: {}, library: [],
    activeAssetId: null, activeSequenceId: null, markInUs: null, markOutUs: null,
  }, (await lock(projectId)) ?? (() => {}))
}

export async function openProject(id: string) {
  if (id === useStore.getState().projectId) return
  if (!(await saveNow())) throw new Error('The current project could not be saved, so it is still open.')
  const release = await lock(id)
  if (!release) throw new Error('That project is open in another tab.')
  try {
    const { id: projectId, name: projectName, schemaVersion: _, updatedAt: __, ...rest } = parseProject(await loadProject(id))
    await show({ projectId, projectName, saveState: 'saved', ...rest }, release)
    localStorage.setItem(LAST_OPENED, id)
  } catch (error) {
    release()
    throw error
  }
  await reconnectSilently()
}

/** Reopens the last project. Returns a message if that wasn't possible. */
export async function restoreLastProject(): Promise<string | null> {
  const id = localStorage.getItem(LAST_OPENED)
  try {
    if (id && (await loadProject(id))) {
      await openProject(id)
      return null
    }
    await newProject()
    return null
  } catch (error) {
    await newProject().catch(() => {})
    return error instanceof Error ? error.message : String(error)
  }
}

export async function deleteProject(id: string) {
  if (id === useStore.getState().projectId) await newProject()
  const release = await lock(id)
  if (!release) throw new Error('That project is open in another tab.')
  try { await removeProject(id) } finally { release() }
}

export async function importRecording(picked: Picked) {
  const asset = await importVideo(picked.file)
  await remember(asset.id, picked.handle)
  useStore.getState().addAsset(asset)
  // Ask the browser not to clear projects when disk space runs low. Chrome decides without a prompt.
  navigator.storage.persist().catch(() => {})
}

/** Being unable to remember the location only means picking the file again next time. */
const remember = async (assetId: string, handle: FileSystemFileHandle | null) => {
  if (handle) await saveHandle(assetId, handle).catch(() => {})
}

function connect(assetId: string, file: File) {
  connectFile(assetId, file)
  useStore.setState((s) => ({ connected: { ...s.connected, [assetId]: true } }))
}

/** Reconnects recordings the browser still lets us read without asking. */
async function reconnectSilently() {
  const { assets, connected } = useStore.getState()
  await Promise.all(Object.keys(assets).filter((id) => !connected[id]).map(async (id) => {
    try {
      const handle = await loadHandle(id) as any
      if ((await handle?.queryPermission({ mode: 'read' })) !== 'granted') return
      const file: File = await handle.getFile()
      if ((await fingerprint(file)) === id) connect(id, file)
    } catch { /* The reconnect button handles it. */ }
  }))
}

/** Must run straight from a click: the browser may ask for permission or show a file dialog. */
export async function reconnect(assetId: string) {
  const handle = await loadHandle(assetId).catch(() => undefined) as any
  if (handle) {
    if ((await handle.requestPermission({ mode: 'read' })) !== 'granted') {
      throw new Error('The browser needs your permission to read the recording.')
    }
    const file: File | null = await handle.getFile().catch(() => null)
    if (file && (await fingerprint(file)) === assetId) return connect(assetId, file)
    // Forget the old location, so the next click asks where the file is now.
    await removeHandle(assetId)
    throw new Error('The recording was moved, renamed or changed. Click Reconnect again to find it.')
  }
  const picked = await pickVideo()
  if (!picked) return
  if ((await fingerprint(picked.file)) !== assetId) {
    throw new Error(`"${picked.file.name}" is a different recording. Choose "${useStore.getState().assets[assetId]?.name}".`)
  }
  await remember(assetId, picked.handle)
  connect(assetId, picked.file)
}

const KINDS: [LibraryItem['kind'], RegExp][] = [
  ['image', /\.(png|jpe?g|webp|gif|avif)$/i], ['sound', /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i], ['font', /\.(ttf|otf|woff2?)$/i], ['lut', /\.cube$/i],
]
const MAX_ITEM_BYTES = 200e6

/** Copies a small file into browser storage, so projects can use it without asking for it again. */
export async function addToLibrary(file: File): Promise<LibraryItem> {
  const kind = KINDS.find(([, pattern]) => pattern.test(file.name))?.[0]
  if (!kind) throw new Error(`"${file.name}" is not an image, sound, font or .cube file.`)
  if (file.size > MAX_ITEM_BYTES) throw new Error(`"${file.name}" is too large to add. Import long videos as recordings.`)
  const id = `${kind}-${await fingerprint(file)}`
  const known = useStore.getState().library.find((i) => i.id === id)
  if (known) return known
  const item: LibraryItem = { id, name: file.name.replace(/\.[^.]+$/, ''), kind }
  if (kind === 'lut') parseCube(await file.text())
  if (kind === 'image') {
    const image = await createImageBitmap(file).catch(() => { throw new Error(`"${file.name}" can't be read as an image.`) })
    Object.assign(item, { width: image.width, height: image.height })
    image.close()
  }
  if (kind === 'font') await new FontFace('check', await file.arrayBuffer()).load().catch(() => { throw new Error(`"${file.name}" can't be read as a font.`) })
  await saveItem(id, file)
  if (kind === 'sound') item.durationUs = Math.round((await loadSound(id).catch(() => { throw new Error(`"${file.name}" can't be read as a sound.`) })).duration * 1e6)
  useStore.setState((s) => ({ library: [...s.library, item] }))
  return item
}

const FILE_TYPE = 'shorts-editor-project'
const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})
function fromBase64(url: string): Blob {
  const [head, body] = url.split(',') as [string, string]
  return new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: head.slice(5, head.indexOf(';')) })
}

/** The whole project in one file, without the recordings: they are found again by their contents. */
export async function projectFile(): Promise<Blob> {
  const project = snapshot()
  const files: Record<string, string> = {}
  for (const { id } of project.library) {
    const blob = await loadItem(id)
    if (blob) files[id] = await toBase64(blob)
  }
  return new Blob([JSON.stringify({ type: FILE_TYPE, project, files })], { type: 'application/json' })
}

export async function openProjectFile(file: File) {
  let data: { type?: string; project?: unknown; files?: Record<string, string> }
  try { data = JSON.parse(await file.text()) } catch { data = {} }
  if (data.type !== FILE_TYPE) throw new Error(`"${file.name}" is not a project saved by this editor.`)
  // A new ID, so opening a backup never replaces the project it was made from.
  const project = { ...parseProject(data.project), id: crypto.randomUUID(), updatedAt: Date.now() }
  const wanted = new Set(project.library.map((i) => i.id))
  for (const [id, url] of Object.entries(data.files ?? {})) if (wanted.has(id) && !(await loadItem(id))) await saveItem(id, fromBase64(url))
  await saveProject(project)
  await openProject(project.id)
}

export function saveAs(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

/** Asks for files with the ordinary file dialog. */
export const pickFiles = (accept: string, multiple = false) => new Promise<File[]>((resolve) => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = accept
  input.multiple = multiple
  input.onchange = () => resolve([...(input.files ?? [])])
  input.oncancel = () => resolve([])
  input.click()
})
