/*
 * Timeline editing in real Chrome. Frames are compared with how they looked before the edit,
 * so a cut that shows the wrong footage fails. Usage: node tests/timeline.ts [recording] [start seconds]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { audioLag, canvasPixels, compare, exportedFrame, makeRecording, work } from './harness.ts'

const recording = process.argv[2] ?? makeRecording()
const start = Number(process.argv[3] ?? 10.5)
const FPS = 60000 / 1001
const server = process.env.E2E_URL ? null : await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
const origin = server?.resolvedUrls!.local[0]! ?? new URL(process.env.E2E_URL!).href
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
page.setDefaultTimeout(8000)
const problems: string[] = []
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
page.on('pageerror', (e) => problems.push(String(e)))
await page.addInitScript(() => { delete (window as any).showOpenFilePicker; delete (window as any).showSaveFilePicker })
const step = (name: string, detail = '') => console.log(`ok  ${name}${detail && `  (${detail})`}`)

const slider = page.getByLabel('Short position')
const length = async () => Number(await slider.getAttribute('max')) + 1
const frameNow = async () => Number(await slider.inputValue())
let slowestSeek = 0
/** Waits until the requested frame is really on screen: seeking is slow when keyframes are far apart. */
const settle = async () => {
  const began = performance.now()
  await page.locator('.stage > canvas[data-settled=true]').waitFor()
  slowestSeek = Math.max(slowestSeek, performance.now() - began)
  await page.waitForTimeout(80) // Let the worker's canvas reach the page.
}
const goTo = async (frame: number) => { await slider.fill(String(frame)); await settle() }
const look = async (frame: number) => { await goTo(frame); return canvasPixels(page) }
const clips = (track: string) => page.getByRole('button', { name: `${track} clip` })
const tool = (name: string) => page.locator('.tools').getByRole('button', { name, exact: true })
const same = (a: Buffer, b: Buffer, what: string) => {
  const { psnr } = compare(a, b)
  assert.ok(psnr > 40, `${what}: wrong footage (${psnr.toFixed(1)} dB)`)
}
/** Drags from a point inside a clip by a number of pixels. */
async function drag(track: string, index: number, where: 'start' | 'middle' | 'end', dx: number) {
  const box = (await clips(track).nth(index).boundingBox())!
  const x = where === 'start' ? box.x + 3 : where === 'end' ? box.x + box.width - 3 : box.x + box.width / 2
  await page.mouse.move(x, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, box.y + box.height / 2, { steps: 4 })
  await page.mouse.move(x + dx, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
}

try {
  await page.goto(origin)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import recording' }).click()
  await (await chooser).setFiles(recording)
  for (const [time, key] of [[start, 'i'], [start + 6, 'o']] as const) {
    await page.getByLabel('Go to time').fill(String(time))
    await page.getByLabel('Go to time').press('Enter')
    await page.keyboard.press(key)
  }
  await page.getByRole('button', { name: 'Add highlight' }).click()
  await page.getByTitle('Create Short from this highlight').click()
  await page.getByRole('button', { name: 'Create Shorts Layout' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  const total = await length()
  const wanted = [60, 119, 240, 241, 300]
  const before = new Map<number, Buffer>()
  for (const frame of wanted) before.set(frame, await look(frame))

  // Cut out frames 120–239 with the keyboard.
  await goTo(120); await page.keyboard.press('s')
  await goTo(240); await page.keyboard.press('s')
  assert.deepEqual([await clips('Gameplay').count(), await clips('Facecam').count(), await clips('Original audio').count()], [3, 3, 3])
  await clips('Gameplay').nth(1).click()
  assert.equal(await page.locator('.clip.selected').count(), 3, 'linked clips select together')
  await page.screenshot({ path: join(work, 'split.png') })
  await page.keyboard.press('Delete')
  assert.equal(await length(), total - 120)
  same(await look(60), before.get(60)!, 'before the cut')
  same(await look(119), before.get(119)!, 'last frame before the cut')
  same(await look(120), before.get(240)!, 'first frame after the cut')
  same(await look(180), before.get(300)!, 'after the cut')
  step('cut out a section', `${total} → ${total - 120} frames, right footage on both sides`)

  // Play across the cut, watching for stalls.
  await goTo(80)
  await page.evaluate(() => { document.querySelector<HTMLElement>('.monitor.focused')?.click() })
  const canvasChanges = page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('.stage > canvas')!
    const small = new OffscreenCanvas(60, 106).getContext('2d', { willReadFrequently: true })!
    const input = document.querySelector<HTMLInputElement>('[aria-label="Short position"]')!
    const log: { t: number; frame: number; sum: number }[] = []
    const began = performance.now()
    while (performance.now() - began < 2200) {
      small.drawImage(canvas, 0, 0, 60, 106)
      const { data } = small.getImageData(0, 0, 60, 106)
      let sum = 0
      for (let i = 0; i < data.length; i++) sum = (sum * 31 + data[i]!) % 1000003
      log.push({ t: performance.now(), frame: Number(input.value), sum })
      await new Promise(requestAnimationFrame)
    }
    return log
  })
  await page.keyboard.press('Space')
  const log = await canvasChanges
  await page.keyboard.press('Space')
  const running = log.filter((e) => e.frame > 81)
  let longest = 0
  let where = 0
  for (let i = 1, last = running[0]!.t; i < running.length; i++) {
    if (running[i]!.sum !== running[i - 1]!.sum) {
      if (running[i]!.t - last > longest) { longest = running[i]!.t - last; where = running[i]!.frame }
      last = running[i]!.t
    }
  }
  const speed = (running.at(-1)!.frame - running[0]!.frame) / ((running.at(-1)!.t - running[0]!.t) / 1000)
  assert.ok(running.at(-1)!.frame > 140, `playback only reached frame ${running.at(-1)!.frame}`)
  assert.ok(Math.abs(speed / FPS - 1) < 0.05, `played at ${speed.toFixed(1)} fps`)
  assert.ok(longest < 150, `picture froze for ${longest.toFixed(0)} ms before frame ${where}`)
  step('play across the cut', `${speed.toFixed(1)} fps, longest pause ${longest.toFixed(0)} ms`)

  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await length(), total)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  assert.equal(await length(), total - 120)
  step('undo and redo')

  // Trim the end of the first section: later clips follow, all tracks together.
  const shorter = total - 120
  await drag('Gameplay', 0, 'end', -200)
  const trimmed = shorter - await length()
  assert.ok(trimmed > 20 && trimmed < 60, `trimmed ${trimmed} frames`)
  same(await look(60), before.get(60)!, 'kept part')
  same(await look(120 - trimmed), before.get(240)!, 'next clip follows the trim')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await length(), shorter, 'a drag is one undo step')
  await drag('Gameplay', 0, 'start', -100)
  assert.ok(await length() > shorter + 10, 'dragging the start outward brings footage back')
  await page.keyboard.press('ControlOrMeta+z')
  step('trim by dragging', `${trimmed} frames`)

  // Move the first clip after the last, then close the gap it left.
  await drag('Gameplay', 0, 'middle', 900)
  assert.ok(await length() > shorter)
  assert.ok((await look(5)).every((v, i) => i % 4 === 3 || v < 8), 'the gap is black')
  await tool('Close gaps').click()
  assert.equal(await length(), shorter)
  same(await look(0), before.get(240)!, 'reordered: second section first')
  same(await look(total - 240 + 60), before.get(60)!, 'reordered: first section last')
  step('move, gap and close gaps')
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  same(await look(60), before.get(60)!, 'undo restores the order')

  // Unlink, then remove only the sound of the last section and offset the facecam: two decoders at once.
  await clips('Original audio').nth(1).click()
  await tool('Unlink').click()
  await clips('Gameplay').nth(0).click()
  await clips('Original audio').nth(1).click()
  assert.equal(await page.locator('.clip.selected').count(), 1)
  await tool('Delete').click()
  assert.deepEqual([await clips('Original audio').count(), await clips('Gameplay').count(), await length()], [1, 2, shorter])
  await drag('Facecam', 1, 'middle', 60)
  assert.ok(await length() > shorter)
  step('unlink and edit tracks separately')
  await page.screenshot({ path: join(work, 'timeline.png') })

  const samples = [0, 119, 121, 170, 250]
  const previews: Buffer[] = []
  for (const frame of samples) previews.push(await look(frame))
  const output = await exportShort('mixed')
  samples.forEach((frame, i) => {
    const { psnr } = compare(previews[i]!, exportedFrame(output, frame))
    assert.ok(psnr > 28, `export differs from preview at frame ${frame}: ${psnr.toFixed(1)} dB`)
  })
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-ss', '2.1', '-i', output, '-vn', '-ac', '1', '-f', 's16le', '-'])
  let loudest = 0
  for (let i = 0; i < pcm.length; i += 2) loudest = Math.max(loudest, Math.abs(pcm.readInt16LE(i)))
  assert.ok(pcm.length > 0 && loudest < 300, `the deleted sound is still there (${loudest})`)
  step('export matches with a cut, a gap and separate layers')

  // Back to the plain cut: sound must stay in sync on both sides of it.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await length(), shorter)
  assert.equal(await clips('Original audio').count(), 2)
  const plain = await exportShort('plain')
  const crop = 'crop=300:200:340:138'
  const source = 'crop=iw*0.2:ih*0.2:iw*0.04:ih*0.75'
  const expected = audioLag(recording, start, source, 2, FPS)
  const after = audioLag(plain, 2.1, crop, 1.9, FPS)
  assert.ok(Math.abs(after - expected) < 0.02, `sound is off by ${((after - expected) * 1000).toFixed(0)} ms after the cut`)
  step('sound stays in sync after the cut', `${((after - expected) * 1000).toFixed(0)} ms`)

  await page.getByTitle('Hide Facecam').click()
  assert.ok((await look(60)).subarray(0, 4000).every((v, i) => i % 4 === 3 || v < 8), 'hidden facecam still shows')
  await page.getByTitle('Show Facecam').click()
  await page.keyboard.press('+')
  await page.keyboard.press('+')
  assert.ok(await page.locator('.scroll').evaluate((e) => e.scrollWidth > e.clientWidth * 1.5), 'zoom')
  await page.keyboard.press('f')
  assert.ok(await page.locator('.scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'fit')
  step('hide a track, zoom and fit')

  // Nothing left on the timeline: a clear refusal to export, and undo brings it all back.
  await clips('Gameplay').nth(0).click()
  await clips('Gameplay').nth(1).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Delete')
  assert.equal(await page.locator('.clip').count(), 0)
  const exportButton = page.getByRole('button', { name: 'Export' })
  assert.ok(await exportButton.isDisabled(), 'an empty Short can be exported')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await length(), shorter)
  same(await look(60), before.get(60)!, 'undo after deleting everything')
  step('empty timeline and back')

  await page.getByText('Saved on this device').waitFor()
  await page.reload()
  assert.equal(await length(), shorter)
  assert.equal(await clips('Gameplay').count(), 2)
  step('edits survive a reload')

  assert.deepEqual(problems, [])
  step('no page errors')
  console.log(`slowest seek ${slowestSeek.toFixed(0)} ms\nScreenshots in ${work}`)
} catch (error) {
  await page.screenshot({ path: join(work, 'failure.png') }).catch(() => {})
  console.error(problems.join('\n'), `\nSee ${join(work, 'failure.png')}`)
  console.error(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await server?.close()
}

async function exportShort(name: string) {
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByText(/Exported|Export failed/).waitFor({ timeout: 60_000 })
  assert.match((await page.locator('.status').textContent())!, /^Exported/)
  const path = join(work, `${name}.mp4`)
  await (await download).saveAs(path)
  await page.getByTitle('Dismiss').click()
  return path
}
