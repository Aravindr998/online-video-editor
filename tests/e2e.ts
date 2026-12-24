/*
 * Drives the production build in real Chrome: import → highlight → layout → crop → export,
 * then checks the exported file against the preview. Needs Chrome and ffmpeg (test tools only).
 * Usage: node tests/e2e.ts [recording] [start seconds]
 * E2E_URL=https://… tests a site that is already running, such as the deployed one.
 * SAVE_DIALOG=1 tests the save-dialog path, with the dialog itself replaced by a stub.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { audioLag, canvasPixels, compare, exportedFrame, makeRecording, work } from './harness.ts'

const recording = process.argv[2] ?? makeRecording()
const start = Number(process.argv[3] ?? 10.5)
const SECONDS = 6
const saveDialog = !!process.env.SAVE_DIALOG
const sourceStreams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', recording]).toString()).streams
const sourceVideo = sourceStreams.find((s: any) => s.codec_type === 'video')
const [num, den] = sourceVideo.avg_frame_rate.split('/').map(Number)
const fps = num / den
const hasAudio = sourceStreams.some((s: any) => s.codec_type === 'audio')
const [W, H] = [1080, 1920]

const server = process.env.E2E_URL ? null : await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
const origin = server?.resolvedUrls!.local[0]! ?? new URL(process.env.E2E_URL!).href
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
page.setDefaultTimeout(8000)
const problems: string[] = []
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
page.on('pageerror', (e) => problems.push(String(e)))
page.on('request', (r) => { if (!r.url().startsWith(origin) && !/^(blob|data):/.test(r.url())) problems.push(`External request: ${r.url()}`) })
// File dialogs can't be automated, so use the standard file input and download paths.
await page.addInitScript((saveDialog) => {
  delete (window as any).showOpenFilePicker
  if (!saveDialog) delete (window as any).showSaveFilePicker
  else (window as any).showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('picked.mp4', { create: true })
}, saveDialog)

const step = (name: string, detail = '') => console.log(`ok  ${name}${detail && `  (${detail})`}`)
try {
  await page.goto(origin)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import recording' }).click()
  let began = performance.now()
  await (await chooser).setFiles(recording)
  await page.locator('aside .item small').first().waitFor()
  step('import', `${Math.round(performance.now() - began)} ms, ${await page.locator('aside .item small').first().textContent()}`)

  const goTo = async (seconds: number) => {
    await page.getByLabel('Go to time').fill(String(seconds))
    await page.getByLabel('Go to time').press('Enter')
    await page.waitForFunction((s) => {
      const v = document.querySelector('video')!
      return !v.seeking && Math.abs(v.currentTime - s) < 0.02
    }, seconds)
    await page.waitForTimeout(150)
  }
  began = performance.now()
  await goTo(start)
  step('seek', `${Math.round(performance.now() - began)} ms`)
  await page.keyboard.press('i')
  // Marking immediately after a seek must use the new position.
  await page.getByLabel('Go to time').fill(String(start + SECONDS))
  await page.getByLabel('Go to time').press('Enter')
  await page.waitForFunction((s) => Math.abs(document.querySelector('video')!.currentTime - s) < 0.02, start + SECONDS)
  await page.keyboard.press('o')
  await page.getByRole('button', { name: 'Add highlight' }).click()
  await page.getByTitle('Create Short from this highlight').click()
  await page.getByRole('button', { name: 'Create Shorts Layout' }).click()

  const box = (await page.locator('.cropper').boundingBox())!
  await page.mouse.move(box.x + box.width * 0.33, box.y + box.height * 0.62)
  await page.mouse.down()
  await page.mouse.move(box.x + 1, box.y + box.height - 1, { steps: 5 })
  await page.mouse.up()
  const drawn = Number(await page.getByLabel('Width').inputValue())
  assert.ok(Math.abs(drawn / sourceVideo.width - 0.33) < 0.01, `drew a crop ${drawn} px wide`)
  for (const [label, value] of [['Width', 0.28 * sourceVideo.width], ['Height', 0.3 * sourceVideo.height], ['X', 0], ['Y', 0.7 * sourceVideo.height]] as const) {
    await page.getByLabel(label, { exact: true }).fill(String(Math.round(value)))
  }
  await page.waitForFunction(() => {
    const context = document.querySelector<HTMLCanvasElement>('.cropper canvas')!.getContext('2d')!
    return context.getImageData(300, 100, 200, 200).data.some((v, i) => i % 4 < 3 && v > 40)
  }, null, { timeout: 3000 }).catch(() => assert.fail('the crop editor shows no picture'))
  await page.screenshot({ path: join(work, 'crop.png') })
  await page.getByRole('button', { name: 'Done' }).click()
  step('layout and crop')

  const total = Number(await page.getByLabel('Short position').getAttribute('max')) + 1
  assert.ok(Math.abs(total / fps - SECONDS) < 0.05, `the Short is ${total} frames long`)
  const samples = [0, 37, Math.floor(total / 2), total - 1]
  const previews: Buffer[] = []
  for (const frame of samples) {
    await page.getByLabel('Short position').fill(String(frame))
    await page.waitForTimeout(500)
    await page.locator('.stage > canvas[data-settled=true]').waitFor()
    await page.waitForTimeout(150)
    previews.push(await canvasPixels(page))
  }
  await page.screenshot({ path: join(work, 'editor.png') })

  await page.getByLabel('Short position').fill('0')
  await page.keyboard.press('Space')
  await page.waitForTimeout(1500)
  await page.keyboard.press('Space')
  const played = Number(await page.getByLabel('Short position').inputValue())
  assert.ok(played > 0.75 * fps && played < 2.2 * fps, `playback reached frame ${played}`)
  step('playback', `frame ${played} after 1.5 s`)

  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByText('Export canceled').waitFor()
  if (saveDialog) {
    const left = await page.evaluate(async () => {
      const names = []
      for await (const name of ((await navigator.storage.getDirectory()) as any).keys()) names.push(name)
      return names
    })
    assert.deepEqual(left, [], 'canceling left a file behind')
  }
  step('cancel')

  began = performance.now()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByText(/Exported|Export failed/).waitFor({ timeout: 120_000 })
  assert.match((await page.locator('.status').textContent())!, /^Exported/)
  const took = (performance.now() - began) / 1000
  if (saveDialog) await page.evaluate(async () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(await (await (await navigator.storage.getDirectory()).getFileHandle('picked.mp4')).getFile())
    link.download = 'picked.mp4'
    link.click()
  })
  const output = join(work, `export-${process.pid}.mp4`)
  await (await download).saveAs(output)
  step('export', `${total} frames in ${took.toFixed(1)} s, ${(total / took).toFixed(0)} fps`)

  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', output]).toString())
  const video = probe.streams.find((s: any) => s.codec_type === 'video')
  const audio = probe.streams.find((s: any) => s.codec_type === 'audio')
  assert.deepEqual([video.codec_name, video.width, video.height, Number(video.nb_read_packets)], ['h264', W, H, total])
  assert.equal(audio?.codec_name, hasAudio ? 'aac' : undefined)
  if (hasAudio) assert.ok(Math.abs(Number(audio.duration) - Number(video.duration)) < 0.06, `audio ${audio.duration}s, video ${video.duration}s`)
  step('file', `${video.codec_name} ${video.profile} ${video.width}x${video.height} ${video.avg_frame_rate} ${video.color_space ?? 'untagged'}/${video.color_range ?? '?'}, ${video.duration}s, ${(Number(video.bit_rate) / 1e6).toFixed(1)} Mb/s`)

  const exported = (frame: number) => exportedFrame(output, frame)
  samples.forEach((frame, i) => {
    const same = compare(previews[i]!, exported(frame))
    const next = compare(previews[i]!, exported(frame === total - 1 ? frame - 1 : frame + 1))
    assert.ok(same.psnr > 28, `frame ${frame} differs from the preview: ${same.psnr.toFixed(1)} dB`)
    assert.ok(same.psnr > next.psnr, `frame ${frame} matches its neighbour better`)
    assert.ok(same.shift < 3, `frame ${frame} colours shifted by ${same.shift.toFixed(1)}`)
    step(`preview = export, frame ${frame}`, `${same.psnr.toFixed(1)} dB, neighbour ${next.psnr.toFixed(1)} dB, colour shift ${same.shift.toFixed(2)}/255`)
  })

  if (hasAudio) {
    // Recordings can be out of sync themselves, so measure what exporting adds.
    const before = audioLag(recording, start, 'crop=iw*0.2:ih*0.2:iw*0.04:ih*0.75', SECONDS, fps)
    const after = audioLag(output, 0, 'crop=400:300:340:138', SECONDS, fps)
    assert.ok(Math.abs(after - before) < 0.015, `export moved audio by ${((after - before) * 1000).toFixed(0)} ms`)
    step('audio sync', `export moved audio by ${((after - before) * 1000).toFixed(0)} ms`)
  }
  assert.deepEqual(problems, [])
  step('no page errors or external requests')
  console.log(`\nScreenshots and export in ${work}`)
} catch (error) {
  await page.screenshot({ path: join(work, 'failure.png') }).catch(() => {})
  console.error(problems.join('\n'), `\nSee ${join(work, 'failure.png')}`)
  console.error(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await server?.close()
}
