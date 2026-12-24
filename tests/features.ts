/*
 * Layouts, effects, text, captions, sound, speed, templates, formats and project files, in real Chrome.
 * Every part has its own page and browser storage. Usage: node tests/features.ts [part …]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { canvasPixels, compare, exportedFrame, ffmpeg, makeRecording, work } from './harness.ts'

const recording = makeRecording()
const server = process.env.E2E_URL ? null : await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
const origin = server?.resolvedUrls!.local[0]! ?? new URL(process.env.E2E_URL!).href
const browser = await chromium.launch({ channel: 'chrome' })

type Tools = Awaited<ReturnType<typeof open>>
async function open(name: string) {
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
  const shot = (text: string) => page.screenshot({ path: join(work, `${name}-${text}.png`) })
  return { page, problems, button, step, choose, tab, highlight, importIt, short, seek, frame, save, total, same, shot, context }
}

/** Loudest sample between two times, 0–1. */
function peak(path: string, from: number, to: number) {
  const pcm = ffmpeg(['-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'])
  let most = 0
  for (let i = Math.round(from * 16000); i < Math.min(to * 16000, pcm.length / 2); i++) most = Math.max(most, Math.abs(pcm.readInt16LE(i * 2)))
  return most / 32768
}
const differs = (a: Buffer, b: Buffer) => compare(a, b).psnr < 45

const parts: Record<string, (t: Tools) => Promise<void>> = {
  async layouts(t) {
    await t.short()
    const first = await t.frame(30)
    await t.tab('Layout')
    const seen = [first]
    const tiles = t.page.locator('details').first().locator('.tile')
    for (let i = 0; i < await tiles.count(); i++) {
      await tiles.nth(i).click()
      seen.push(await t.frame(30))
      await t.page.locator('.stage:has(> canvas)').screenshot({ path: join(work, `layout-${i}.png`) })
    }
    for (let i = 2; i < seen.length; i++) assert.ok(differs(seen[i]!, seen[i - 1]!), `layout ${i} looks like the one before`)
    t.step('every layout changes the picture', `${seen.length - 1}`)
    await tiles.first().click()
    await t.seek(120)
    await t.page.getByLabel('Transition').selectOption('smooth')
    await t.page.getByTitle('Switch to fullscreen facecam here', { exact: false }).click()
    const [before, during, after] = [await t.frame(100), await t.frame(124), await t.frame(180)]
    assert.ok(differs(before, after) && differs(during, after), 'the layout change does nothing')
    t.step('layout change with a transition')
    const box = (await t.page.locator('.divider').boundingBox())!
    await t.seek(30)
    const old = await canvasPixels(t.page)
    await t.page.mouse.move(box.x + 50, box.y + 6)
    await t.page.mouse.down()
    await t.page.mouse.move(box.x + 50, box.y + 60, { steps: 5 })
    await t.page.mouse.up()
    assert.ok(differs(old, await t.frame(30)), 'the divider does nothing')
    t.step('divider')
    await t.shot('editor')
    await t.same(await t.save(), [30, 124, 180, 300])
  },

  async effects(t) {
    await t.short(5, 17)
    await t.tab('Effects')
    const names = await t.page.locator('details:has(summary:text-matches("^(Impact|Zoom|Movement|Look|Transitions)")) .chips button').allTextContents()
    assert.ok(names.length > 25, `${names.length} effects`)
    const dead: string[] = []
    const end = await t.total()
    for (const name of names) {
      await t.seek(200)
      await t.page.locator('details', { has: t.page.locator('summary:text-matches("^(Impact|Zoom|Movement|Look|Transitions)")') }).getByRole('button', { name, exact: true }).click()
      const compareAt = await t.page.getByTitle('Compare without effects', { exact: false })
      let works = false
      for (const f of name === 'Fade from black' ? [2] : name === 'Fade to black' ? [end - 3] : [203, 212, 190]) {
        await t.seek(f)
        const on = await canvasPixels(t.page)
        await compareAt.click(); await t.page.waitForTimeout(150)
        const off = await canvasPixels(t.page)
        await compareAt.click(); await t.page.waitForTimeout(100)
        if (differs(on, off)) { works = true; break }
      }
      if (!works) dead.push(name)
      await t.page.locator('.stage:has(> canvas)').screenshot({ path: join(work, `effect-${name.replace(/\W+/g, '-')}.png`) })
      await t.page.keyboard.press('Control+z')
    }
    assert.deepEqual(dead, [], 'effects that change nothing')
    t.step('every effect changes the picture', `${names.length}`)
  },

  async reactions(t) {
    await t.short(5, 17)
    // One key each while playing, like a user would.
    await t.seek(0)
    await t.page.locator('.stage:has(> canvas)').click()
    await t.page.keyboard.press('Space')
    for (const key of ['1', '2', '3', '7', '8', '9', '0', '5']) { await t.page.waitForTimeout(900); await t.page.keyboard.press(key) }
    await t.page.keyboard.press('Space')
    const clips = await t.page.getByRole('button', { name: /clip at/ }).count()
    assert.ok(clips >= 10, `${clips} clips after the reactions`)
    t.step('reaction keys while playing', `${clips} clips`)
    await t.shot('editor')
    const n = await t.total()
    await t.same(await t.save(), [60, 118, 170, 235, 290, 345, 400, 460, n - 1], 27)
  },

  async text(t) {
    await t.short()
    await t.tab('Text')
    const plain = await t.frame(90)
    const srt = '1\n00:00:00,500 --> 00:00:02,500\nനമസ്കാരം bro enthokke und\n\n2\n00:00:02,600 --> 00:00:04,500\nvera level ക്ലച്ച് മാൻ\n\n3\n00:00:04,600 --> 00:00:05,800\nவணக்கம் नमस्ते दोस्त\n'
    await t.choose(() => t.button('Open SRT').click(), { name: 'a.srt', mimeType: 'text/plain', buffer: Buffer.from(srt) })
    await t.page.getByLabel('Caption at', { exact: false }).first().waitFor()
    assert.ok(differs(plain, await t.frame(90)), 'captions are not drawn')
    t.step('captions from a file')
    for (const style of ['Karaoke', 'Minimal', 'Gaming']) {
      const old = await canvasPixels(t.page)
      await t.page.locator('details', { hasText: 'Show captions' }).last().getByRole('button', { name: new RegExp(style, 'i') }).first().click()
      assert.ok(differs(old, await t.frame(90)), `${style} looks the same`)
      await t.page.locator('.stage:has(> canvas)').screenshot({ path: join(work, `caption-${style}.png`) })
    }
    const row = t.page.getByLabel('Caption at', { exact: false }).first()
    await row.fill((await row.inputValue()).replace('bro', 'machane'))
    await row.press('Enter')
    const file = t.page.waitForEvent('download')
    await t.button('SRT').click()
    const out = join(work, 'captions.srt')
    await (await file).saveAs(out)
    const { readFileSync } = await import('node:fs')
    assert.match(readFileSync(out, 'utf8'), /machane/)
    t.step('correct a word and save SRT')
    await t.seek(200)
    await t.button('Text').click()
    await t.page.getByRole('complementary', { name: 'Inspector' }).getByRole('textbox', { name: 'Text' }).fill('ശരിക്കും?!\nWHAT')
    const png = join(work, 'sticker.png')
    ffmpeg(['-f', 'lavfi', '-i', 'color=red@0.5:s=300x200,format=rgba', '-frames:v', '1', png])
    await t.choose(() => t.button('Image or GIF').click(), png)
    const still = await t.frame(210)
    const free = (await t.page.locator('.free').boundingBox())!
    await t.page.mouse.move(free.x + free.width / 2, free.y + free.height / 2)
    await t.page.mouse.down()
    await t.page.mouse.move(free.x + free.width / 2 + 40, free.y + free.height / 2 + 90, { steps: 5 })
    await t.page.mouse.up()
    assert.ok(differs(still, await t.frame(210)), 'dragging does not move the image')
    t.step('text and image, dragged on the picture')
    await t.shot('editor')
    await t.same(await t.save(), [40, 90, 200, 210, 300])
  },

  async sound(t) {
    await t.short(5, 11)
    // The recording beeps at the start of each second, so 0.5 s in is silent.
    const quiet = await t.save('quiet')
    const before = peak(quiet, 0.3, 0.8)
    assert.ok(before < 0.02, `not silent before: ${before}`)
    await t.tab('Audio')
    await t.seek(20)
    await t.page.getByTitle(/^Put .*[Ii]mpact.* at the playhead$/).first().click()
    const loud = await t.save('loud')
    assert.ok(peak(loud, 0.33, 0.8) > 0.1, `sound effect missing: ${peak(loud, 0.33, 0.8)}`)
    t.step('sound effect', `${before.toFixed(3)} → ${peak(loud, 0.33, 0.8).toFixed(2)}`)
    await t.page.getByLabel('Volume', { exact: true }).first().fill('0.5')
    await t.page.getByLabel('Limiter', { exact: false }).check()
    const half = await t.save('half')
    const ratio = peak(half, 3, 5) / peak(loud, 3, 5)
    assert.ok(ratio > 0.42 && ratio < 0.6, `half volume gave ${ratio.toFixed(2)}`)
    t.step('track volume and limiter', ratio.toFixed(2))
    // Music that is lowered while the original beeps.
    const music = join(work, 'music.wav')
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=6', '-af', 'volume=1', music])
    await t.choose(() => t.page.getByTitle('Add sounds or music from this computer').click(), music)
    await t.seek(0)
    await t.page.getByTitle('Put music at the playhead').click()
    const strip = t.page.locator('.strip').nth(await t.page.locator('.strip').count() - 2)
    await strip.getByText('Lower under the original sound').click()
    await strip.getByLabel('Lower when').selectOption('original')
    await strip.getByLabel('Lower by').fill('30')
    await t.shot('editor')
    const ducked = await t.save('ducked')
    // Only the music is at 300 Hz.
    const tone = (from: number, to: number) => { const f = join(work, 'tone.wav'); ffmpeg(['-i', ducked, '-af', 'lowpass=f=450:p=2,lowpass=f=450:p=2', f]); return peak(f, from, to) }
    const [under, alone] = [tone(2.15, 2.25), tone(1.8, 1.95)]
    assert.ok(under < alone * 0.4, `ducking: ${under.toFixed(3)} against ${alone.toFixed(3)}`)
    t.step('ducking', `${alone.toFixed(3)} → ${under.toFixed(3)}`)
    await t.page.keyboard.press('Space')
    await t.page.waitForTimeout(1200)
    const width = await t.page.evaluate(async () => {
      let most = 0
      for (let i = 0; i < 40; i++) { most = Math.max(most, ...[...document.querySelectorAll<HTMLElement>('.meter i')].map((m) => parseFloat(m.style.width) || 0)); await new Promise((r) => setTimeout(r, 30)) }
      return most
    })
    await t.page.keyboard.press('Space')
    assert.ok(width > 20, `the meters stay at ${width}%`)
    t.step('meters move', `${width.toFixed(0)}%`)
    const long = await t.total()
    await t.button('Cut out silence').click()
    await t.page.waitForFunction((n) => Number(document.querySelector<HTMLInputElement>('[aria-label="Short position"]')!.max) + 1 < n - 60, long)
    t.step('cut out silence', `${long} → ${await t.total()} frames`)
  },

  async clips(t) {
    await t.short()
    const long = await t.total()
    const facecam = t.page.getByRole('button', { name: /^Facecam clip at/ }).first()
    await facecam.click()
    const inspector = t.page.getByRole('complementary', { name: 'Inspector' })
    await inspector.getByRole('button', { name: '2×', exact: true }).click()
    assert.ok(Math.abs(await t.total() - long / 2) <= 1, `2× gave ${await t.total()} of ${long} frames`)
    t.step('speed', `${long} → ${await t.total()} frames`)
    const slow = await t.save('fast')
    await t.same(slow, [20, 90, 170])
    await t.page.keyboard.press('Control+z')
    await facecam.click()
    const plain = await t.frame(60)
    await inspector.getByLabel('Round corners').fill('0.3')
    await inspector.getByLabel('Border', { exact: true }).fill('12')
    await inspector.locator('summary', { hasText: 'Color' }).click()
    await inspector.getByRole('button', { name: 'Vivid' }).click()
    assert.ok(differs(plain, await t.frame(60)))
    await t.seek(0)
    await inspector.getByTitle('Keyframe for scale at the playhead').click()
    await t.seek(60)
    await inspector.getByLabel('Scale', { exact: true }).fill('0.5')
    const [a, b] = [await t.frame(0), await t.frame(60)]
    assert.ok(differs(a, b))
    assert.equal(await t.page.locator('.keymark').count(), 2)
    t.step('look, color and keyframes')
    await t.seek(200)
    await t.page.locator('.stage:has(> canvas)').click()
    await t.page.keyboard.press('4')
    // The picture stops and the sound goes on, so the length stays the same.
    const [f1, f2, f3] = [await t.frame(205), await t.frame(225), await t.frame(260)]
    assert.ok(!differs(f1, f2), 'the frozen part moves')
    assert.ok(differs(f1, f3), 'it stays frozen')
    assert.equal(await t.total(), long)
    t.step('freeze frame')
    await facecam.click()
    const count = await t.page.getByRole('button', { name: /clip at/ }).count()
    await t.page.keyboard.press('Control+d')
    assert.ok(await t.page.getByRole('button', { name: /clip at/ }).count() > count, 'duplicate adds nothing')
    await t.page.keyboard.press('Control+z')
    await t.shot('editor')
    await t.same(await t.save('look'), [0, 30, 60, 210, 330])
  },

  async extras(t) {
    await t.short(5, 11)
    const inspector = t.page.getByRole('complementary', { name: 'Inspector' })
    const clip = (name: string) => t.page.getByRole('button', { name: new RegExp(`^${name} clip at`) }).first()
    let last = await t.frame(80)
    const changed = async (what: string) => { const now = await t.frame(80); assert.ok(differs(last, now), `${what} changes nothing`); last = now }
    await clip('Gameplay').click()
    const open = (title: string) => inspector.locator('summary', { hasText: title }).click()
    await open('Color')
    // A table that swaps red and blue.
    const cube = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))).join('\n')}\n`
    await t.choose(() => t.button('Add a .cube LUT').click(), { name: 'swap.cube', mimeType: 'text/plain', buffer: Buffer.from(cube) })
    await t.page.waitForTimeout(500)
    await changed('a LUT')
    await open('Green screen')
    await inspector.getByLabel('Remove a color').check()
    await inspector.getByLabel('Range').fill('0.4')
    await changed('the color key')
    await open('Camera')
    // The webcam corner is off screen until the view moves there.
    await inspector.getByLabel('Camera across').fill('0')
    await changed('camera position')
    await inspector.getByLabel('Hide the webcam').selectOption('pixelate')
    await changed('hiding the webcam')
    await inspector.getByLabel('Drop shadow').fill('0.8')
    await inspector.getByLabel('Scale', { exact: true }).fill('0.8')
    await inspector.getByLabel('Blend').selectOption('screen')
    await changed('blend and shadow')
    t.step('LUT, color key, camera, webcam cover, shadow, blend')

    await t.seek(60)
    for (const [time, key] of [['20', 'i'], ['21', 'o']] as const) {
      await t.page.getByLabel('Go to time').fill(time)
      await t.page.getByLabel('Go to time').press('Enter')
      await t.page.waitForFunction((s) => Math.abs(document.querySelector('video')!.currentTime - s) < 0.02, Number(time))
      await t.page.keyboard.press(key)
    }
    const count = () => t.page.getByRole('button', { name: /clip at/ }).count()
    const before = await count()
    await t.page.getByTitle('Lay the marked range over', { exact: false }).click()
    assert.ok(await count() > before, 'no footage added')
    await changed('added footage')
    t.step('second piece of footage on top')
    await t.page.keyboard.press('Control+z')
    last = await t.frame(80)
    const box = (await clip('Gameplay').boundingBox())!
    await t.page.keyboard.down('Alt')
    await t.page.mouse.move(box.x + 300, box.y + 20)
    await t.page.mouse.down()
    await t.page.mouse.move(box.x + 200, box.y + 20, { steps: 5 })
    await t.page.mouse.up()
    await t.page.keyboard.up('Alt')
    assert.equal(Math.round((await clip('Gameplay').boundingBox())!.x), Math.round(box.x))
    await changed('slipping')
    t.step('slip')
    const n = await count()
    await clip('Facecam').click()
    await t.page.keyboard.press('Control+c')
    await t.seek(await t.total() - 1)
    await t.page.keyboard.press('Control+v')
    assert.ok(await count() > n, 'paste adds nothing')
    await t.page.keyboard.press('Control+z')
    t.step('copy and paste')
    const path = await t.save()
    await t.same(path, [30, 80, 200])
    await t.page.getByText('Saved on this device').waitFor()
    await t.page.waitForTimeout(500)
    const [clips, picture] = [await count(), await t.frame(80)]
    await t.page.reload()
    await t.choose(() => t.page.getByRole('button', { name: /Reconnect/ }).first().click(), recording)
    await t.page.getByRole('button', { name: /^Gameplay clip at/ }).first().waitFor()
    await t.seek(80)
    await t.page.waitForTimeout(500)
    assert.equal(await count(), clips)
    const { psnr } = compare(picture, await canvasPixels(t.page))
    assert.ok(psnr > 40, `after a reload the picture differs: ${psnr.toFixed(1)} dB`)
    t.step('everything survives a reload')
  },

  async voice(t) {
    await t.short(5, 11)
    const plain = await t.save('plain')
    const inspector = t.page.getByRole('complementary', { name: 'Inspector' })
    await t.page.getByRole('button', { name: /^Original audio clip at/ }).click()
    await t.button('Normalise').click()
    await t.page.waitForFunction(() => Number(document.querySelector<HTMLInputElement>('[aria-label="Clip volume"]')!.value) > 1.3)
    await inspector.getByLabel('Fade in').fill('240')
    const faded = await t.save('faded')
    // The beeps are at half volume, so normalising raises them. The first second is inside the fade.
    const [early, late, was] = [peak(faded, 0, 0.5), peak(faded, 4.9, 5.5), peak(plain, 4.9, 5.5)]
    assert.ok(late > was * 1.4 && late < 1, `normalise: ${was.toFixed(2)} → ${late.toFixed(2)}`)
    assert.ok(early < late * 0.25, `fade: ${early.toFixed(2)} of ${late.toFixed(2)}`)
    t.step('normalise and fade', `${was.toFixed(2)} → ${late.toFixed(2)}, ${early.toFixed(2)} at the start`)
    await t.page.keyboard.press('Control+z')
    await t.page.keyboard.press('Control+z')
    // Steady hiss plus a tone: the hiss should drop far more than the tone.
    const noise = join(work, 'noise.wav')
    ffmpeg(['-f', 'lavfi', '-i', "aevalsrc='0.03*(random(0)*2-1)+0.4*sin(2*PI*500*t)*between(t,3,4)':s=48000:d=6", noise])
    await t.tab('Audio')
    await t.page.locator('.strip').first().getByTitle('Turn sound off').click()
    await t.choose(() => t.page.getByTitle('Add sounds or music from this computer').click(), noise)
    await t.seek(0)
    await t.page.getByTitle('Put noise at the playhead').click()
    const raw = await t.save('raw')
    const strip = t.page.locator('.strip').nth(1)
    await strip.getByText('Clean up and shape').click()
    await strip.getByLabel('Noise reduction').fill('1')
    await strip.getByLabel('Pan').fill('-1')
    await t.shot('mixer')
    const clean = await t.save('clean')
    const [hiss, kept] = [peak(clean, 1.5, 2.8) / peak(raw, 1.5, 2.8), peak(clean, 3.3, 3.8) / peak(raw, 3.3, 3.8)]
    assert.ok(hiss < kept * 0.5, `noise reduction: hiss ${hiss.toFixed(2)}, tone ${kept.toFixed(2)}`)
    t.step('noise reduction', `hiss ×${hiss.toFixed(2)}, tone ×${kept.toFixed(2)}`)
    const right = ffmpeg(['-i', clean, '-af', 'pan=mono|c0=c1', '-f', 's16le', '-'])
    assert.ok([...new Int16Array(right.buffer.slice(right.byteOffset, right.byteOffset + (right.length & ~1)))].every((v) => Math.abs(v) < 800), 'pan left still sounds on the right')
    t.step('pan')
  },

  async batch(t) {
    await t.importIt()
    await t.highlight(3, 5)
    await t.page.getByTitle('Create Short from this highlight').click()
    await t.button('Create Shorts Layout').click()
    await t.button('Done').click()
    await t.tab('Layout')
    await t.page.locator('details').first().locator('.tile').nth(3).click()
    t.page.once('dialog', (d) => d.accept('Mine'))
    await t.button('Save this Short as a template').click()
    await t.tab('Project')
    await t.highlight(8, 10)
    await t.highlight(12, 14)
    await t.button('Make 2 Shorts', false).click()
    assert.equal(await t.page.locator('.short').count(), 3)
    assert.equal(await t.page.locator('.cropper').count(), 0, 'asks for the crop again')
    assert.equal(await t.page.getByRole('button', { name: /^Facecam clip at/ }).count(), 1)
    t.step('new Shorts start finished', 'template and crop applied')
    const files: string[] = []
    t.page.on('download', (d) => files.push(d.suggestedFilename()))
    await t.button('Save all 3', false).click()
    await t.page.getByRole('button', { name: '3 of 3 saved' }).waitFor({ timeout: 60_000 })
    await t.page.waitForTimeout(500)
    assert.equal(new Set(files).size, 3, `files: ${files}`)
    t.step('save all', files.join(', '))
    await t.shot('editor')

    await t.page.getByTitle('Output settings').click()
    await t.page.getByLabel('Format').selectOption('webm')
    await t.page.getByLabel('Size').selectOption('720')
    await t.page.getByLabel('Half the frame rate').check()
    await t.shot('output')
    await t.page.locator('dialog[open] [title=Close]').click()
    const probe = (p: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', p]).toString()).streams
    const webm = probe(await t.save('webm'))
    assert.deepEqual(webm.map((s: any) => s.codec_name).sort(), ['opus', 'vp9'])
    const video = webm.find((s: any) => s.codec_type === 'video')
    assert.deepEqual([video.width, video.height], [720, 1280])
    assert.ok(Math.abs(Number(video.nb_read_packets) - 60) <= 1, `${video.nb_read_packets} frames`)
    t.step('WebM, 720p, 30 fps')
    for (const format of ['hevc', 'av1']) {
      await t.page.getByTitle('Output settings').click()
      await t.page.waitForTimeout(400)
      const missing = (await t.page.getByLabel('Format').locator(`option[value=${format}]`).textContent())!.includes('not on this computer')
      await t.page.getByLabel('Format').selectOption(format)
      await t.page.locator('dialog[open] [title=Close]').click()
      if (missing) { t.step(`${format} is not available here`); continue }
      assert.ok(probe(await t.save(format)).some((s: any) => s.codec_name === format))
      t.step(format)
    }

    // Everything must come back from the project file.
    const saved = t.page.waitForEvent('download')
    await t.page.getByTitle('Projects').click()
    await t.button('Backup').click()
    const path = join(work, 'backup.shortsproject')
    await (await saved).saveAs(path)
    t.page.once('dialog', (d) => d.accept())
    await t.choose(() => t.button('Open file').click(), path)
    await t.page.waitForFunction(() => document.querySelectorAll('.short').length === 3)
    t.step('project file')
    writeFileSync(join(work, 'done'), '')
  },

  async find(t) {
    // Two loud moments in an otherwise quiet recording.
    const path = join(work, 'quiet.mp4')
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', "aevalsrc='(0.02+0.6*between(t,60,63)+0.6*between(t,130,134))*sin(2*PI*400*t)':s=48000", '-t', '180',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-c:a', 'aac', path])
    await t.choose(() => t.button('Import recording').click(), path)
    await t.page.locator('aside .item small').first().waitFor()
    await t.page.locator('summary', { hasText: 'Find moments' }).click()
    await t.button('Find moments').click()
    await t.button('Keep all 2').waitFor({ timeout: 30_000 })
    const times = await t.page.locator('details .line .clock').allTextContents()
    assert.ok(times.some((x) => /00:01:0[0-3]/.test(x)) && times.some((x) => /00:02:1[0-4]/.test(x)), times.join())
    await t.button('Keep all 2').click()
    assert.equal(await t.page.locator('.highlight').count(), 2)
    t.step('finds the loud moments', times.join(', '))
    await t.shot('editor')
    for (const title of ['Keyboard shortcuts', 'About this browser']) {
      await t.page.getByTitle(title).click()
      await t.page.waitForTimeout(400)
      await t.shot(title.split(' ')[0]!)
      await t.page.locator('dialog[open] [title=Close]').click()
    }
    // The page opens again without a connection.
    await t.page.waitForFunction(async () => !!(await navigator.serviceWorker.ready).active)
    await t.page.reload()
    await t.page.getByRole('button', { name: 'Import recording' }).waitFor()
    await t.context.setOffline(true)
    await t.page.reload()
    await t.page.getByRole('button', { name: 'Import recording' }).waitFor()
    await t.context.setOffline(false)
    t.step('opens offline')
  },
}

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
