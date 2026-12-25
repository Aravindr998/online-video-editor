import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'

const shared = join(tmpdir(), 'shorts-editor-e2e')
export const work = join(shared, String(process.pid))
mkdirSync(work, { recursive: true })
export const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], { maxBuffer: 1 << 30 })

/** Moving pattern, plus a flash in the "facecam" corner and a beep at the start of every second. */
export function makeRecording() {
  const path = join(shared, 'recording.mp4')
  const partial = join(work, 'recording.mp4')
  if (existsSync(path)) return path
  ffmpeg([
    '-f', 'lavfi', '-i', "testsrc2=s=1920x1080:r=60000/1001,drawbox=x=0:y=756:w=538:h=324:color=white:t=fill:enable='lt(mod(t,1),0.1)'",
    '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,1),0.1)|0.5*sin(2*PI*1000*t)*lt(mod(t,1),0.1)':s=48000",
    '-t', '30', '-vf', 'format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '120', '-c:a', 'aac', partial,
  ])
  // Tests may run at the same time: never expose a half-written file or replace one in use.
  if (existsSync(path)) return partial
  renameSync(partial, path)
  return path
}

/** RGBA pixels of the program monitor, 1080×1920. */
export async function canvasPixels(page: Page) {
  const base64 = await page.evaluate(() => {
    const context = new OffscreenCanvas(1080, 1920).getContext('2d')!
    context.drawImage(document.querySelector<HTMLCanvasElement>('.stage > canvas')!, 0, 0, 1080, 1920)
    const { data } = context.getImageData(0, 0, 1080, 1920)
    let text = ''
    for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768))
    return btoa(text)
  })
  return Buffer.from(base64, 'base64')
}

export const exportedFrame = (path: string, frame: number) => ffmpeg([
  '-i', path, '-vf', `select=eq(n\\,${frame}),scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgba`, '-frames:v', '1', '-f', 'rawvideo', '-',
])

export function compare(a: Buffer, b: Buffer) {
  assert.equal(a.length, b.length)
  let squared = 0
  const mean = [0, 0, 0]
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a[i + c]! - b[i + c]!
      squared += d * d
      mean[c]! += d
    }
  }
  const pixels = a.length / 4
  return { psnr: 10 * Math.log10((255 * 255) / (squared / (pixels * 3))), shift: Math.max(...mean.map((m) => Math.abs(m) / pixels)) }
}

/** Average seconds from each flash to its beep. */
export function audioLag(path: string, from: number, crop: string, seconds: number, fps: number) {
  const range = ['-ss', String(from), '-t', String(seconds), '-i', path]
  const luma = ffmpeg([...range, '-vf', `${crop},scale=1:1:flags=area,format=gray`, '-f', 'rawvideo', '-'])
  const flashes = [...luma].flatMap((v, i) => (i > 0 && v > 220 && luma[i - 1]! <= 220 ? [i / fps] : []))

  const pcm = ffmpeg([...range, '-vn', '-ac', '1', '-ar', '8000', '-af', 'aresample=async=1:first_pts=0', '-f', 's16le', '-'])
  const beeps: number[] = []
  let quiet = 0
  for (let i = 0; i < pcm.length / 2; i++) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > 3000) {
      if (quiet > 800) beeps.push(i / 8000)
      quiet = 0
    } else quiet++
  }
  assert.ok(flashes.length >= seconds - 1 && beeps.length >= seconds - 1, 'test pattern not found')
  const lags = flashes.map((t) => beeps.reduce((best, b) => (Math.abs(b - t) < Math.abs(best) ? b - t : best), Infinity))
  return lags.reduce((sum, lag) => sum + lag, 0) / lags.length
}
