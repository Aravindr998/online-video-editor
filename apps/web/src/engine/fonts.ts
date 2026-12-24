import anton from '@fontsource/anton/files/anton-latin-400-normal.woff2?url'
import baloo2 from '@fontsource/baloo-2/files/baloo-2-devanagari-800-normal.woff2?url'
import balooChettan from '@fontsource/baloo-chettan-2/files/baloo-chettan-2-latin-800-normal.woff2?url'
import balooChettanMl from '@fontsource/baloo-chettan-2/files/baloo-chettan-2-malayalam-800-normal.woff2?url'
import balooThambi from '@fontsource/baloo-thambi-2/files/baloo-thambi-2-tamil-800-normal.woff2?url'
import bangers from '@fontsource/bangers/files/bangers-latin-400-normal.woff2?url'
import luckiest from '@fontsource/luckiest-guy/files/luckiest-guy-latin-400-normal.woff2?url'
import montserrat from '@fontsource/montserrat/files/montserrat-latin-800-normal.woff2?url'
import montserratExt from '@fontsource/montserrat/files/montserrat-latin-ext-800-normal.woff2?url'
import notoHindi from '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-800-normal.woff2?url'
import notoMl from '@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-800-normal.woff2?url'
import notoTamil from '@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-800-normal.woff2?url'
import type { TextStyle } from '@editor/core'
import { fontsChanged } from '@editor/renderer'
import { loadItem } from './storage.ts'

/* All bundled fonts are under the SIL Open Font License. */
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-200B, U+200E-206F, U+20AC, U+2122, U+2212'
const MALAYALAM = 'U+0D00-0D7F, U+0964-0965, U+200C-200D, U+25CC'
const TAMIL = 'U+0B80-0BFF, U+0964-0965, U+200C-200D, U+25CC'
const HINDI = 'U+0900-097F, U+1CD0-1CFF, U+200C-200D, U+20A8, U+20B9, U+25CC, U+A8E0-A8FF'

interface Face { family: string; url: string; range: string; /** Needed only for text with these characters. */ when?: RegExp }
const FACES: Face[] = [
  { family: 'Montserrat', url: montserrat, range: LATIN },
  { family: 'Montserrat', url: montserratExt, range: 'U+0100-02BA, U+1E00-1EFF, U+20A0-20AB, U+20AD-20C0', when: /[\u0100-\u02ba\u1e00-\u1eff\u20a0-\u20c0]/ },
  { family: 'Luckiest Guy', url: luckiest, range: LATIN },
  { family: 'Anton', url: anton, range: LATIN },
  { family: 'Bangers', url: bangers, range: LATIN },
  { family: 'Baloo Chettan 2', url: balooChettan, range: LATIN },
  { family: 'Baloo Chettan 2', url: balooChettanMl, range: MALAYALAM, when: /[\u0d00-\u0d7f]/ },
  { family: 'Baloo Thambi 2', url: balooThambi, range: TAMIL, when: /[\u0b80-\u0bff]/ },
  { family: 'Baloo 2', url: baloo2, range: HINDI, when: /[\u0900-\u097f]/ },
  { family: 'Noto Sans Malayalam', url: notoMl, range: MALAYALAM, when: /[\u0d00-\u0d7f]/ },
  { family: 'Noto Sans Tamil', url: notoTamil, range: TAMIL, when: /[\u0b80-\u0bff]/ },
  { family: 'Noto Sans Devanagari', url: notoHindi, range: HINDI, when: /[\u0900-\u097f]/ },
]
/** The last three contain the scripts named after them. Any font falls back to Baloo for those. */
export const FONT_NAMES = ['Montserrat', 'Luckiest Guy', 'Anton', 'Bangers', 'Baloo Chettan 2', 'Noto Sans Malayalam', 'Noto Sans Tamil', 'Noto Sans Devanagari']

const loading = new Map<string, Promise<void>>()
const ready = new Set<string>()
const target = () => ('document' in globalThis ? document.fonts : (self as unknown as { fonts: FontFaceSet }).fonts)

/** Loads what these texts need. Resolves true if any of it was not ready yet. */
export async function loadFonts(texts: { style: TextStyle; text: string }[]): Promise<boolean> {
  let waited = false
  const wait: Promise<void>[] = []
  const load = (key: string, make: () => Promise<FontFace>) => {
    if (!loading.has(key)) {
      loading.set(key, make().then(async (face) => { target().add(await face.load()) })
        .catch((error) => console.warn(`Could not load the font ${key}`, error)))
    }
    if (ready.has(key)) return
    waited = true
    wait.push(loading.get(key)!.then(() => { ready.add(key) }))
  }
  for (const { style, text } of texts) {
    for (const f of FACES) {
      if (f.when ? f.when.test(text) : f.family === style.font) {
        load(f.url, async () => new FontFace(f.family, `url(${f.url})`, { weight: '800', unicodeRange: f.range }))
      }
    }
    if (style.font.startsWith('font-')) {
      load(style.font, async () => {
        const blob = await loadItem(style.font)
        if (!blob) throw new Error('missing')
        return new FontFace(style.font, await blob.arrayBuffer(), { weight: '800' })
      })
    }
  }
  await Promise.all(wait)
  if (waited) fontsChanged()
  return waited
}
