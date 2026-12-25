/* Moving and zooming the gameplay, in real Chrome. Usage: node tests/framing.ts   (E2E_URL works as in e2e.ts) */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { canvasPixels, compare, exportedFrame, makeRecording, work } from './harness.ts'

const recording = makeRecording()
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

const TOP = 576 // The facecam ends and the gameplay begins on this row.
const position = page.getByLabel('Short position')
const zoomSlider = page.getByLabel('Gameplay zoom')
const area = page.getByLabel('Gameplay position')
const settle = async () => { await page.locator('.stage > canvas[data-settled=true]').waitFor(); await page.waitForTimeout(100) }
const look = async (frame: number) => { await position.fill(String(frame)); await settle(); return canvasPixels(page) }
const drag = async (dx: number, dy: number) => {
  const box = (await area.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 })
  await page.mouse.up()
  await settle()
  return 1080 / box.width
}
/** Mean difference between `after` and `before` moved right by dx and down by dy, over the gameplay. */
function shifted(before: Buffer, after: Buffer, dx: number, dy: number) {
  let sum = 0
  let count = 0
  for (let y = TOP + 4 + Math.max(0, dy); y < 1916 + Math.min(0, dy); y += 5) {
    for (let x = 4 + Math.max(0, dx); x < 1076 + Math.min(0, dx); x += 5) {
      const a = (y * 1080 + x) * 4
      const b = ((y - dy) * 1080 + x - dx) * 4
      for (let c = 0; c < 3; c++) { sum += Math.abs(after[a + c]! - before[b + c]!); count++ }
    }
  }
  return sum / count
}
const facecam = (image: Buffer) => image.subarray(0, TOP * 1080 * 4)
const same = (a: Buffer, b: Buffer, what: string) => assert.ok(a.equals(b) || compare(a, b).psnr > 45, what)

try {
  await page.goto(origin)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import recording' }).click()
  await (await chooser).setFiles(recording)
  for (const [time, key] of [[10.5, 'i'], [14.5, 'o']] as const) {
    await page.getByLabel('Go to time').fill(String(time))
    await page.getByLabel('Go to time').press('Enter')
    await page.keyboard.press(key)
  }
  await page.getByRole('button', { name: 'Add highlight' }).click()
  await page.getByTitle('Create Short from this highlight').click()
  await page.getByRole('button', { name: 'Create Shorts Layout' }).click()

  // Several drags in a row, some past the edge, after a double-click: the browser must not start its own drag-and-drop.
  await page.evaluate(() => {
    const seen: string[] = (window as any).interrupted = []
    addEventListener('pointercancel', () => seen.push('pointercancel'), true)
  })
  const cropper = (await page.locator('.cropper').boundingBox())!
  const cropDrag = async (selector: string, dx: number, dy: number) => {
    const from = (await page.locator(selector).boundingBox())!
    const [x, y] = [from.x + from.width / 2, from.y + from.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 15 })
    await page.mouse.up()
    return (await page.locator('.crop').boundingBox())!
  }
  await page.locator('.crop').dblclick() // Selects the picture if the page allows it.
  const corner = await cropDrag('.crop', cropper.width, -cropper.height)
  assert.ok(Math.abs(corner.y - cropper.y) < 2 && Math.abs(corner.x + corner.width - cropper.x - cropper.width) < 2, 'crop moves to the top right')
  const narrow = await cropDrag('.crop .w', 40, 0)
  assert.ok(Math.abs(corner.width - narrow.width - 40) < 2, 'crop gets narrower')
  const short = await cropDrag('.crop .s', 0, -50)
  const back = await cropDrag('.crop', -60, 40)
  assert.deepEqual(await page.evaluate(() => (window as any).interrupted), [], 'the browser took over a crop drag')
  assert.equal(await page.evaluate(() => getSelection()!.type === 'Range'), false, 'a crop drag selected the page')
  await page.keyboard.press('ControlOrMeta+a')
  const selected = await cropDrag('.crop', -30, 20)
  await page.evaluate(() => getSelection()!.removeAllRanges())
  assert.ok(Math.abs(back.x - selected.x - 30) < 2 && Math.abs(selected.y - back.y - 20) < 2, 'crop moves while the page is selected')
  assert.ok(Math.abs(narrow.height - short.height - 50) < 2, 'crop gets shorter')
  assert.ok(Math.abs(short.x - back.x - 60) < 2 && Math.abs(back.y - short.y - 40) < 2, 'crop moves again')
  step('facecam crop', 'moved to a corner, narrowed, shortened, moved again')

  await page.getByRole('button', { name: 'Done' }).click()
  await settle()

  const start = await look(60)
  const canvas = (await page.locator('.stage > canvas').boundingBox())!
  const box = (await area.boundingBox())!
  assert.ok(Math.abs(box.y - canvas.y - canvas.height * 0.3) < 1 && Math.abs(box.y + box.height - canvas.y - canvas.height) < 1, 'the drag area covers the gameplay')

  const scale = await drag(40, 0)
  const moved = await canvasPixels(page)
  const dx = Math.round(40 * scale)
  const off = shifted(start, moved, dx, 0)
  assert.ok(off < 6 && off < shifted(start, moved, 0, 0) / 3, `picture did not follow the pointer (${off.toFixed(1)})`)
  assert.ok(facecam(moved).equals(facecam(start)), 'the facecam moved too')
  step('drag to move', `follows the pointer, ${dx} px, facecam untouched`)

  await page.keyboard.press('ControlOrMeta+z')
  await settle()
  same(await canvasPixels(page), start, 'one undo takes back the whole drag')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await settle()
  same(await canvasPixels(page), moved, 'redo')
  step('undo and redo')

  await drag(3000, 3000)
  const edge = await canvasPixels(page)
  for (const x of [0, 1079]) {
    for (const y of [TOP + 2, 1200, 1919]) {
      const i = (y * 1080 + x) * 4
      assert.ok(edge[i]! + edge[i + 1]! + edge[i + 2]! > 60, `empty edge at ${x},${y}`)
    }
  }
  step('cannot leave an empty edge')

  await page.getByTitle('Centre the gameplay').click()
  await settle()
  same(await canvasPixels(page), start, 'centre')
  await zoomSlider.fill('2')
  await settle()
  const zoomed = await canvasPixels(page)
  let zoomError = 0
  let count = 0
  const middle = TOP + 672
  for (let y = TOP + 10; y < 1910; y += 9) {
    for (let x = 10; x < 1070; x += 9) {
      const a = (y * 1080 + x) * 4
      const b = (Math.round(middle + (y - middle) / 2) * 1080 + Math.round(540 + (x - 540) / 2)) * 4
      for (let c = 0; c < 3; c++) { zoomError += Math.abs(zoomed[a + c]! - start[b + c]!); count++ }
    }
  }
  assert.ok(zoomError / count < 6, `zoom 200% shows the wrong area (${(zoomError / count).toFixed(1)})`)
  await area.hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -40)
  await page.keyboard.up('Control')
  assert.ok(Number(await zoomSlider.inputValue()) > 2.2, 'Ctrl+scroll zooms')
  step('zoom', 'slider and Ctrl+scroll')

  // A cut keeps the framing; then each side can have its own.
  await look(120)
  await page.keyboard.press('s')
  const left = await look(60)
  await look(180)
  await page.getByRole('button', { name: 'This clip only' }).click()
  await zoomSlider.fill('1.4')
  await drag(-60, 0)
  same(await look(60), left, 'the other clip changed too')
  assert.ok(Number(await zoomSlider.inputValue()) > 2.2, 'the controls follow the clip under the playhead')
  step('separate framing per clip')

  // Dragging during playback must not interrupt it.
  await look(0)
  await page.keyboard.press('Space')
  await page.waitForTimeout(500)
  const a = Number(await position.inputValue())
  const box2 = (await area.boundingBox())!
  await page.mouse.move(box2.x + 100, box2.y + 100)
  await page.mouse.down()
  const began = performance.now()
  for (let i = 0; i < 20; i++) { await page.mouse.move(box2.x + 100 + i, box2.y + 100); await page.waitForTimeout(25) }
  const b = Number(await position.inputValue())
  const expected = ((performance.now() - began) / 1000) * 59.94
  await page.mouse.up()
  await page.keyboard.press('Space')
  assert.ok(b - a > expected * 0.8, `playback slowed while dragging: ${b - a} of ${expected.toFixed(0)} frames`)
  step('keeps playing while dragging', `${b - a} frames, expected about ${expected.toFixed(0)}`)

  const samples = [30, 119, 120, 200]
  const previews: Buffer[] = []
  for (const frame of samples) previews.push(await look(frame))
  await page.screenshot({ path: join(work, 'framing.png') })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByText(/Exported|Export failed/).waitFor({ timeout: 60_000 })
  const output = join(work, 'framing.mp4')
  await (await download).saveAs(output)
  const quality = samples.map((frame, i) => compare(previews[i]!, exportedFrame(output, frame)).psnr)
  quality.forEach((psnr, i) => assert.ok(psnr > 28, `export differs from preview at frame ${samples[i]}: ${psnr.toFixed(1)} dB`))
  step('export matches the preview on both clips', quality.map((q) => q.toFixed(1)).join(', ') + ' dB')

  const zoom = await zoomSlider.inputValue()
  await page.getByText('Saved on this device').waitFor()
  await page.reload()
  const again = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Reconnect the recording' }).click()
  await (await again).setFiles(recording)
  await settle()
  same(await look(200), previews[3]!, 'framing after a reload')
  assert.equal(await zoomSlider.inputValue(), zoom)
  step('framing survives a reload')
  assert.deepEqual(problems, [])
  step('no page errors')
  console.log(`\nScreenshots in ${work}`)
} catch (error) {
  await page.screenshot({ path: join(work, 'failure.png') }).catch(() => {})
  console.error(problems.join('\n'), `\nSee ${join(work, 'failure.png')}`)
  console.error(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await server?.close()
}
