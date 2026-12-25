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
/** Waits until clips have finished sliding and removed parts have faded out. */
const still = () => page.waitForFunction(() => !document.querySelector('.ghost') && document.querySelector('.timeline')!.getAnimations({ subtree: true }).length === 0)
/** Drags from a point inside a clip by a number of pixels. */
async function drag(track: string, index: number, where: 'start' | 'middle' | 'end', dx: number) {
  await still()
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
  assert.ok(trimmed > 20 && trimmed < 70, `trimmed ${trimmed} frames`)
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
  await page.keyboard.press('f')
  await page.keyboard.press('+')
  await page.keyboard.press('+')
  assert.ok(await page.locator('.scroll').evaluate((e) => e.scrollWidth > e.clientWidth * 1.5), 'zoom')
  await page.keyboard.press('f')
  assert.ok(await page.locator('.scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'fit')
  step('hide a track, zoom and fit')

  // Alt+wheel zooms around the pointer; Ctrl+wheel scrolls sideways without zooming.
  const scroller = page.locator('.scroll')
  const place = () => scroller.evaluate((e) => ({ left: e.scrollLeft, width: e.scrollWidth }))
  const area = (await scroller.boundingBox())!
  const fit = await place()
  await page.mouse.move(area.x + area.width / 2, area.y + 60)
  const wheel = async (key: string, amount: number) => {
    await page.keyboard.down(key)
    await page.mouse.wheel(0, amount)
    await page.waitForTimeout(150)
    await page.keyboard.up(key)
    return place()
  }
  const zoomed = await wheel('Alt', -300)
  assert.ok(zoomed.width > fit.width * 2, `Alt+wheel: ${JSON.stringify(zoomed)}`)
  // The frame under the pointer stays there: 60 px of empty space follow the clips.
  const [middleX, growth] = [area.width / 2, (zoomed.width - 60) / (fit.width - 60)]
  assert.ok(Math.abs(zoomed.left - middleX * (growth - 1)) < 5, `zoom is not centred on the pointer: ${JSON.stringify({ fit, zoomed })}`)
  const right = await wheel('Control', 200)
  assert.ok(right.width === zoomed.width && Math.abs(right.left - zoomed.left - 200) < 2, `Ctrl+wheel: ${JSON.stringify(right)}`)
  assert.ok(Math.abs((await wheel('Control', -200)).left - zoomed.left) < 2, 'Ctrl+wheel up scrolls back')
  assert.ok((await wheel('Alt', 300)).width < zoomed.width, 'Alt+wheel down zooms out')
  await page.keyboard.press('f')
  step('Alt+wheel zooms, Ctrl+wheel scrolls')

  // Nothing left on the timeline: a clear refusal to export, and undo brings it all back.
  await clips('Gameplay').nth(0).click()
  await clips('Gameplay').nth(1).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Delete')
  await still()
  assert.equal(await page.locator('.clip').count(), 0)
  const exportButton = page.getByRole('button', { name: 'Export' })
  assert.ok(await exportButton.isDisabled(), 'an empty Short can be exported')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await length(), shorter)
  same(await look(60), before.get(60)!, 'undo after deleting everything')
  step('empty timeline and back')

  // Cut and trim with X, Z and C, starting from one uncut clip.
  const undoAll = page.getByTitle('Undo (Ctrl/Cmd+Z)')
  while (await length() !== total || await clips('Gameplay').count() !== 1) await undoAll.click()
  await still()
  const left = async (index: number) => (await clips('Gameplay').nth(index).boundingBox())!.x
  await goTo(120); await page.keyboard.press('x')
  await goTo(240); await page.keyboard.press('x')
  await still()
  assert.equal(await clips('Gameplay').count(), 3)
  await page.keyboard.press('z')
  assert.equal(await length(), total, 'Z on a cut does nothing')
  await page.keyboard.press('c')
  assert.equal(await length(), total, 'C on a cut does nothing')

  await goTo(180)
  const thirdBefore = await left(2)
  // Sample where the last clip is drawn on each screen frame after pressing Z.
  const slide = page.evaluate(async () => {
    const seen: { x: number; ghosts: number }[] = []
    for (const began = performance.now(); performance.now() - began < 700;) {
      const all = document.querySelectorAll('[data-clip].gameplay')
      seen.push({ x: all[all.length - 1]!.getBoundingClientRect().x, ghosts: document.querySelectorAll('.ghost').length })
      await new Promise(requestAnimationFrame)
    }
    return seen
  })
  await page.keyboard.press('z')
  const seen = await slide
  await still()
  const thirdAfter = await left(2)
  assert.equal(await length(), total - 60)
  same(await look(180), before.get(240)!, 'Z: the next clip follows')
  const between = new Set(seen.map((s) => Math.round(s.x)).filter((x) => x < thirdBefore - 2 && x > thirdAfter + 2))
  assert.ok(between.size >= 5, `clips jumped instead of sliding (${between.size} places between)`)
  assert.ok(seen.some((s) => s.ghosts === 3), 'the removed part vanished at once')
  await page.keyboard.press('ControlOrMeta+z')
  await still()
  assert.equal(Math.round(await left(2)), Math.round(thirdBefore), 'undo in one step, same zoom')
  step('X cuts, Z trims to the next cut', `${between.size} places drawn during the slide`)

  await goTo(180)
  const under = await canvasPixels(page)
  await page.keyboard.press('c')
  await still(); await settle()
  assert.equal(await length(), total - 60)
  assert.equal(await frameNow(), 120, 'C: the playhead goes to the cut')
  same(await canvasPixels(page), under, 'C: the picture under the playhead stays')
  same(await look(180), before.get(240)!, 'C: the next clip follows')
  await page.keyboard.press('ControlOrMeta+z')
  await still()
  step('C trims back to the previous cut')

  // Blade tool: a line under the pointer, and a click cuts there.
  const middle = (await clips('Gameplay').nth(0).boundingBox())!
  const at = { x: middle.x + middle.width / 2, y: middle.y + middle.height / 2 }
  const bladeLine = page.locator('.bladeline')
  await page.mouse.move(at.x, at.y)
  assert.ok(!await bladeLine.isVisible(), 'the move tool shows a blade line')
  await page.keyboard.press('b')
  await page.mouse.move(at.x + 5, at.y)
  assert.ok(await bladeLine.isVisible(), 'no blade line')
  assert.ok(Math.abs((await bladeLine.boundingBox())!.x - at.x - 5) < 5)
  await page.screenshot({ path: join(work, 'blade.png') })
  await page.mouse.click(at.x + 5, at.y)
  assert.deepEqual([await clips('Gameplay').count(), await clips('Facecam').count(), await clips('Original audio').count()], [4, 4, 4])
  assert.equal(await length(), total)
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('a')
  await page.mouse.click(at.x, at.y)
  assert.equal(await clips('Gameplay').count(), 3, 'the move tool cuts')
  assert.equal(await page.locator('.clip.selected').count(), 3)
  step('blade and move tools')

  // The dragged clip follows the pointer on every screen frame, and settles where it fits.
  await page.keyboard.press('Escape')
  const lastClip = (await clips('Gameplay').nth(2).boundingBox())!
  const grab = { x: lastClip.x + lastClip.width / 2, y: lastClip.y + 20 }
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  const watch = page.evaluate(async () => {
    const gaps: number[] = []
    let time = performance.now()
    for (const began = time; time - began < 600;) {
      const now = await new Promise<number>(requestAnimationFrame)
      gaps.push(now - time)
      time = now
    }
    return gaps.slice(2)
  })
  for (let i = 1; i <= 40; i++) await page.mouse.move(grab.x - i, grab.y)
  const gaps = await watch
  assert.ok(Math.abs(await left(2) - (lastClip.x - 40)) < 1.5, 'the clip is not under the pointer')
  assert.equal(await page.locator('.landing').count(), 3)
  await page.screenshot({ path: join(work, 'dragging.png') })
  await page.mouse.up()
  await still()
  assert.ok(Math.abs(await left(2) - lastClip.x) < 1, 'it should return: there is no room')
  assert.equal(await length(), total)
  const worst = Math.max(...gaps)
  assert.ok(worst < 60, `dragging stalled for ${worst.toFixed(0)} ms`)
  step('dragging is smooth', `longest screen frame ${worst.toFixed(0)} ms, average ${(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1)} ms`)

  // Dragging a text to another track of its kind.
  await goTo(120)
  await page.keyboard.press('9')
  await page.getByLabel('Add a track').selectOption('overlay')
  await still()
  const text = page.locator('[data-clip].text')
  const laneOf = () => text.evaluate((n) => (n.parentElement as HTMLElement).dataset.track)
  const [home, lanes] = [await laneOf(), await page.locator('.lane:not(:has(.clip))').all()]
  const target = (await lanes[0]!.boundingBox())!
  const textBox = (await text.boundingBox())!
  await page.mouse.move(textBox.x + 20, textBox.y + 10)
  await page.mouse.down()
  await page.mouse.move(textBox.x + 60, target.y + 10, { steps: 6 })
  await page.waitForTimeout(100)
  assert.ok(Math.abs((await text.boundingBox())!.y - target.y) < 5, 'the text is not drawn on the other track')
  await page.mouse.up()
  await still()
  assert.notEqual(await laneOf(), home, 'the text stayed on its track')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z')
  await still()
  assert.equal(await text.count(), 0)
  step('drag to another track')

  // Back to the two sections for the reload.
  await goTo(120)
  await clips('Gameplay').nth(1).click()
  await page.keyboard.press('Delete')
  await still()
  assert.equal(await length(), shorter)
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
