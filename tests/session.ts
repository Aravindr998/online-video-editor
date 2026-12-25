/* What the browser test suites share: one Chrome, and a page with its own storage for every part. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { canvasPixels, compare, exportedFrame, ffmpeg, makeRecording, work } from './harness.ts'

export const recording = makeRecording()
const server = process.env.E2E_URL ? null : await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
export const origin = server?.resolvedUrls!.local[0]! ?? new URL(process.env.E2E_URL!).href
const browser = await chromium.launch({ channel: 'chrome' })

export type Tools = Awaited<ReturnType<typeof open>>
export async function open(name: string) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('pageerror', (e) => problems.push(String(e.stack ?? e)))
  page.on('request', (r) => { if (!r.url().startsWith(origin) && !/^(blob|data):/.test(r.url())) problems.push(`External request: ${r.url()}`) })
  await page.addInitScript(() => { delete (window as any).showOpenFilePicker; delete (window as any).showSaveFilePicker; delete (window as any).showDirectoryPicker })
  await page.goto(origin)
  const button = (text: string, exact = true) => page.getByRole('button', { name: text, exact })
  const step = (text: string, detail = '') => console.log(`ok  ${name}: ${text}${detail && `  (${detail})`}`)
  const choose = async (click: () => Promise<void>, file: string | { name: string; mimeType: string; buffer: Buffer }) => {
    const chooser = page.waitForEvent('filechooser')
    await click()
    await (await chooser).setFiles(file)
  }
  const tab = (text: string) => page.getByRole('tab', { name: text }).click()
  const highlight = async (from: number, to: number) => {
    for (const [time, key] of [[from, 'i'], [to, 'o']] as const) {
      await page.getByLabel('Go to time').fill(String(time))
      await page.getByLabel('Go to time').press('Enter')
      await page.waitForFunction((s) => { const v = document.querySelector('video')!; return !v.seeking && Math.abs(v.currentTime - s) < 0.02 }, time)
      await page.keyboard.press(key)
    }
    await button('Add highlight').click()
  }
  const importIt = async () => { await choose(() => button('Import recording').click(), recording); await page.locator('aside .item small').first().waitFor() }
  const short = async (from = 5, to = 11) => {
    await importIt()
    await highlight(from, to)
    await page.getByTitle('Create Short from this highlight').click()
    await button('Create Shorts Layout').click()
    await button('Done').click()
  }
  const seek = async (frame: number) => {
    await page.getByLabel('Short position').fill(String(frame))
    await page.waitForTimeout(150)
    await page.locator('.stage > canvas[data-settled=true]').waitFor()
    await page.waitForTimeout(150)
  }
  const frame = async (at: number) => { await seek(at); return canvasPixels(page) }
  const save = async (label = name) => {
    const download = page.waitForEvent('download', { timeout: 90_000 })
    download.catch(() => {})
    await button('Export').click()
    await page.getByText(/^(Exported|Export failed)/).waitFor({ timeout: 90_000 })
    assert.match((await page.locator('.status').textContent())!, /^Exported/)
    const file = await download
    const path = join(work, `${label}-${file.suggestedFilename()}`)
    await file.saveAs(path)
    return path
  }
  const total = async () => Number(await page.getByLabel('Short position').getAttribute('max')) + 1
  const same = async (path: string, frames: number[], least = 28) => {
    const found = []
    for (const f of frames) {
      const [mine, theirs] = [await frame(f), exportedFrame(path, f)]
      const { psnr, shift } = compare(mine, theirs)
      assert.ok(psnr > least && shift < 4, `frame ${f} differs from the preview: ${psnr.toFixed(1)} dB, shift ${shift.toFixed(1)}`)
      found.push(psnr.toFixed(1))
    }
    step('export matches the preview', `${found.join(', ')} dB`)
  }
  /** A loud half-second thud, for tests that need a sound effect. */
  const addImpact = async () => {
    const path = join(work, 'impact.wav')
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=90:d=0.6', '-af', 'volume=8,afade=t=out:st=0.1:d=0.5', path])
    await choose(() => page.getByTitle('Add sounds or music to this project').click(), path)
    await page.getByTitle('Put impact at the playhead').waitFor()
  }
  const shot = (text: string) => page.screenshot({ path: join(work, `${name}-${text}.png`) })
  return { page, problems, button, step, choose, tab, highlight, importIt, short, seek, frame, save, total, same, shot, addImpact, context }
}

/** Loudest sample between two times, 0–1. */
export function peak(path: string, from: number, to: number) {
  const pcm = ffmpeg(['-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'])
  let most = 0
  for (let i = Math.round(from * 16000); i < Math.min(to * 16000, pcm.length / 2); i++) most = Math.max(most, Math.abs(pcm.readInt16LE(i * 2)))
  return most / 32768
}
export const differs = (a: Buffer, b: Buffer) => compare(a, b).psnr < 45

export type Parts = Record<string, (t: Tools) => Promise<void>>

/** Runs the parts named on the command line, or all, each in its own page. */
export async function runParts(parts: Parts) {
  const wanted = process.argv.slice(2)
  await Promise.all(Object.entries(parts).filter(([name]) => !wanted.length || wanted.includes(name)).map(async ([name, run]) => {
    const t = await open(name)
    try {
      await run(t)
      assert.deepEqual(t.problems, [])
    } catch (error) {
      await t.shot('failure').catch(() => {})
      console.error(`FAILED ${name}:`, error, t.problems.join('\n'))
      process.exitCode = 1
    } finally { await t.context.close() }
  }))
  console.log(`\nScreenshots in ${work}`)
  await browser.close()
  await server?.close()
}
