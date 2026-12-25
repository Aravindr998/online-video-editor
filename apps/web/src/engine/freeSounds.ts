/**
 * Free sounds and music from the internet. Only sounds under CC0 are offered: free for any use, with no credit needed.
 * Nothing is sent until the user searches, and then only the search words.
 * Every address used here must be in `connect-src` in `public/_headers`.
 */
export interface FreeSound { url: string; name: string; by: string; page: string; us: number; extension: string }

const KEY = 'freesound-key'
const EXTENSIONS = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i
const PER_PAGE = 20
const MAX_BYTES = 60e6
const CC0 = /publicdomain\/zero|^cc0$|^creative commons 0$/i

export const freesoundKey = () => localStorage.getItem(KEY) ?? ''
export const setFreesoundKey = (key: string) => { if (key.trim()) localStorage.setItem(KEY, key.trim()); else localStorage.removeItem(KEY) }

/** Results shown so far, by address. A drag carries only the address, so nothing else can be loaded through it. */
const seen = new Map<string, FreeSound>()
export const findFreeSound = (url: string) => seen.get(url)

/** Freesound with the user's own key, which allows 2,000 searches a day. Without one Openverse, which allows 10. */
export async function searchFreeSounds(words: string, page: number): Promise<{ sounds: FreeSound[]; more: boolean }> {
  const key = freesoundKey()
  const address = key
    ? `https://freesound.org/apiv2/search/?${new URLSearchParams({ query: words, filter: 'license:"Creative Commons 0"', fields: 'name,username,license,url,duration,previews', page: String(page), page_size: String(PER_PAGE) })}`
    : `https://api.openverse.org/v1/audio/?${new URLSearchParams({ q: words, license: 'cc0', source: 'freesound,wikimedia_audio', page: String(page), page_size: String(PER_PAGE), format: 'json' })}`
  const response = await fetch(address, key ? { headers: { Authorization: `Token ${key}` } } : {}).catch(() => { throw new Error("The sound search can't be reached. Check your internet connection.") })
  if (response.status === 401 && key) throw new Error('Freesound did not accept your key. Check it under "Freesound key".')
  if (response.status === 429) throw new Error(key ? 'Too many searches. Wait a minute and try again.' : 'The free searches for today are used up. Add your own Freesound key to search without this limit.')
  if (!response.ok) throw new Error(`The sound search failed (${response.status}). Try again later.`)
  const data = await response.json()
  const found: (FreeSound & { license: string })[] = (data.results as any[]).map((r) => {
    const url: string = (key ? r.previews?.['preview-hq-mp3'] : r.url) ?? ''
    return {
      url, name: String(r.name ?? r.title ?? 'Sound').replace(EXTENSIONS, ''), by: r.username ?? r.creator ?? '', page: r.url && key ? r.url : r.foreign_landing_url ?? '',
      us: Math.round(key ? r.duration * 1e6 : (r.duration ?? 0) * 1000), extension: url.match(EXTENSIONS)?.[0].toLowerCase() ?? '', license: r.license ?? '',
    }
  })
  const sounds = found.filter((s) => s.extension && s.page.startsWith('https://') && CC0.test(s.license))
  for (const s of sounds) seen.set(s.url, s)
  return { sounds, more: key ? !!data.next : page < data.page_count }
}

export async function downloadFreeSound(sound: FreeSound): Promise<File> {
  const response = await fetch(sound.url).catch(() => null)
  if (!response?.ok) throw new Error(`"${sound.name}" can't be downloaded right now.`)
  if (Number(response.headers.get('content-length')) > MAX_BYTES) { await response.body?.cancel(); throw new Error(`"${sound.name}" is too large.`) }
  return new File([await response.blob()], sound.name + sound.extension)
}
