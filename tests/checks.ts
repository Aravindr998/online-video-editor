/*
 * Smaller tools in real Chrome: tracks, playback keys, own shortcuts, combos, GIFs, sound shaping, highlights,
 * other shapes and sizes, monitors, and the update notice. Usage: node tests/checks.ts [part …]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { compare, exportedFrame, ffmpeg, work } from './harness.ts'
import { differs, origin, peak, recording, runParts, type Parts, type Tools } from './session.ts'

const still = (t: Tools) => t.page.waitForFunction(() => ![...document.querySelectorAll('.clip')].some((c) => c.getAnimations().length))
const position = async (t: Tools) => Number(await t.page.getByLabel('Short position').inputValue())
const near = (a: Buffer, b: Buffer, what: string, least = 45) => { const { psnr } = compare(a, b); assert.ok(psnr > least, `${what}: ${psnr.toFixed(1)} dB`) }
const reload = async (t: Tools) => {
  await t.page.getByText('Saved on this device').waitFor()
  await t.page.reload()
  await t.choose(() => t.button('Reconnect the recording').click(), recording)
}
const drop = async (t: Tools, path: string, name: string, type: string, frame: number) => {
  const area = (await t.page.locator('.timeline .scroll').boundingBox())!
  const dataTransfer = await t.page.evaluateHandle(([data, name, type]) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))], name!, { type: type! }))
    return transfer
  }, [readFileSync(path).toString('base64'), name, type])
  const at = { dataTransfer, clientX: area.x + frame * ((area.width - 60) / await t.total()), clientY: area.y + 60 }
  for (const event of ['dragover', 'drop']) await t.page.locator('.timeline .lane').first().dispatchEvent(event, at)
}
/** Loudness in decibels of one tone between two times. */
const level = (path: string, hz: number, from: number, to: number) => {
  const pcm = ffmpeg(['-ss', String(from), '-t', String(to - from), '-i', path, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
  let [re, im] = [0, 0]
  const n = Math.floor(pcm.length / 2)
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768; const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); re += v * w * Math.cos((2 * Math.PI * hz * i) / 48000); im += v * w * Math.sin((2 * Math.PI * hz * i) / 48000) }
  return 20 * Math.log10((4 * Math.hypot(re, im)) / n + 1e-9)
}

const parts: Parts = {
  async tracks(t) {
    await t.short()
    const plain = await t.frame(40)
    const heads = t.page.locator('.timeline .head')
    const names = () => heads.locator('> span').allTextContents()
    const more = async (name: string, item: string) => {
      await t.page.getByTitle(`More for ${name}`, { exact: true }).click()
      await t.page.locator('.head .popup').getByRole('button', { name: item, exact: true }).click()
      await still(t)
    }
    const had = await names()
    await t.page.locator('.timeline .tools select').selectOption('overlay')
    assert.equal((await names()).length, had.length + 1)
    const added = (await names()).find((n) => !had.includes(n))!
    t.page.once('dialog', (d) => d.accept('Titles'))
    await more(added, 'Rename')
    assert.ok((await names()).includes('Titles'))
    await more('Titles', 'Remove track')
    assert.deepEqual(await names(), had)
    t.step('add, rename and remove a track', added)

    // Gameplay above the facecam hides nothing in this layout, so give it the whole picture first.
    const order = await names()
    await more('Gameplay', 'Move up')
    assert.equal((await names()).indexOf('Gameplay'), order.indexOf('Gameplay') - 1)
    await more('Gameplay', 'Move down')
    assert.deepEqual(await names(), order)
    const height = async () => (await heads.filter({ hasText: 'Gameplay' }).boundingBox())!.height
    const low = await height()
    await more('Gameplay', 'Taller')
    assert.ok(await height() > low + 20)
    await more('Gameplay', 'Normal height')
    assert.equal(await height(), low)
    t.step('reorder and height')

    await more('Gameplay', 'Lock')
    const n = await t.page.locator('.clip.gameplay').count()
    await t.seek(100)
    await t.page.keyboard.press('Escape')
    await t.page.keyboard.press('x')
    assert.equal(await t.page.locator('.clip.gameplay').count(), n, 'a locked track was cut')
    assert.ok(await t.page.locator('.clip.facecam').count() > 1)
    await t.page.keyboard.press('ControlOrMeta+z')
    await t.page.getByTitle('Unlock Gameplay').click()
    t.step('lock')

    await more('Gameplay', 'Duplicate track')
    assert.equal(await t.page.locator('.clip.gameplay').count(), n + 1)
    near(await t.frame(40), plain, 'a duplicate on top')
    await t.page.keyboard.press('ControlOrMeta+z')
    assert.equal(await t.page.locator('.clip.gameplay').count(), n)
    t.step('duplicate')

    // Solo: only that track is heard.
    await t.tab('Audio')
    await t.addImpact()
    await t.seek(20)
    await t.page.getByTitle('Put impact at the playhead').click()
    await t.page.locator('.strip').nth(1).getByTitle('Solo: hear only this').click()
    const alone = await t.save('solo')
    assert.ok(peak(alone, 0.35, 0.8) > 0.1, 'the solo track is silent')
    assert.ok(peak(alone, 2.0, 2.09) < 0.01, `the others are heard: ${peak(alone, 2.0, 2.09)}`)
    t.step('solo')
    await reload(t)
    await t.tab('Audio')
    assert.equal(await t.page.locator('.strip').nth(1).getByTitle('Solo: hear only this').getAttribute('aria-pressed'), 'true')
    t.step('survives a reload')
  },

  async playback(t) {
    await t.short()
    // Repeat three seconds.
    await t.seek(60)
    const loop = t.page.getByTitle('Repeat 3 seconds from here')
    await loop.click()
    await t.page.keyboard.press('Space')
    const seen: number[] = []
    for (let i = 0; i < 100 && !seen.some((v, k) => k && v < seen[k - 1]! - 100); i++) { await t.page.waitForTimeout(100); seen.push(await position(t)) }
    await t.page.keyboard.press('Space')
    assert.ok(Math.max(...seen) <= 242 && Math.min(...seen) >= 58, `went from ${Math.min(...seen)} to ${Math.max(...seen)}`)
    assert.ok(seen.some((v, i) => i && v < seen[i - 1]! - 100), 'never went back')
    await t.page.getByTitle('Stop repeating').click()
    t.step('repeats 3 seconds', `frames ${Math.min(...seen)}–${Math.max(...seen)}`)

    await t.page.locator('.monitor.program').click({ position: { x: 10, y: 10 } })
    await t.seek(100)
    await t.page.keyboard.press('l')
    await t.page.waitForTimeout(700)
    await t.page.keyboard.press('k')
    const stopped = await position(t)
    await t.page.waitForTimeout(300)
    assert.ok(stopped > 110, `L does not play: ${stopped}`)
    assert.equal(await position(t), stopped, 'K does not pause')
    await t.page.keyboard.press('j')
    await t.page.waitForTimeout(300)
    assert.ok(await position(t) < stopped, 'J does not go back')
    // On the source they change the speed.
    await t.page.locator('.monitor').first().click({ position: { x: 10, y: 10 } })
    const video = () => t.page.evaluate(() => { const v = document.querySelector('video')!; return [v.paused, v.playbackRate] })
    for (const [key, state] of [['l', [false, 1]], ['l', [false, 2]], ['l', [false, 4]], ['k', [true, 4]]] as const) {
      await t.page.keyboard.press(key)
      await t.page.waitForTimeout(150)
      assert.deepEqual(await video(), state, `after ${key}`)
    }
    t.step('J, K and L')
    for (const [time, key] of [['20', 'i'], ['22', 'o']] as const) { await t.page.getByLabel('Go to time').fill(time); await t.page.getByLabel('Go to time').press('Enter'); await t.page.waitForTimeout(500); await t.page.keyboard.press(key) }
    await t.page.keyboard.press('h')
    assert.equal(await t.page.locator('.highlight').count(), 2)
    await t.page.keyboard.press('g')
    assert.ok(await t.page.locator('.safe .bottom').isVisible())
    await t.page.keyboard.press('g')
    assert.equal(await t.page.locator('.safe .bottom').count(), 0)
    t.step('H and G')

    const monitors = t.page.locator('.monitor')
    assert.equal(await monitors.filter({ visible: true }).count(), 2)
    await t.page.getByTitle('Show only this monitor').click()
    assert.equal(await monitors.filter({ visible: true }).count(), 1)
    await t.page.getByTitle('Show only this monitor').click()
    assert.equal(await monitors.filter({ visible: true }).count(), 2)
    t.step('one or two monitors')

    // Own keys, kept after a reload.
    const dialog = t.page.locator('dialog[open]')
    const change = async (name: string, key: string) => { await t.page.getByTitle('Keyboard shortcuts').click(); await dialog.getByLabel(`Key for ${name}`, { exact: true }).click(); await t.page.keyboard.press(key); await t.shot('keys'); return () => dialog.getByTitle('Close').click() }
    const close = await change('Add or remove a marker', 'x')
    assert.equal(await dialog.getByLabel('Key for Split at the playhead').textContent(), 'S', 'the key is taken from the old command')
    assert.match((await dialog.textContent())!, /Ctrl/)
    await close()
    await (await change('Freeze', 'q').catch(async () => { await dialog.getByTitle('Close').click(); return async () => {} }))()
    await reload(t)
    await t.seek(150)
    const clips = await t.page.locator('.clip').count()
    await t.page.keyboard.press('x')
    assert.equal(await t.page.locator('.clip').count(), clips)
    assert.equal(await t.page.locator('.timeline .marker').count(), 1)
    await t.page.getByTitle('Keyboard shortcuts').click()
    await t.button('Restore all').click()
    await dialog.getByTitle('Close').click()
    await t.page.keyboard.press('x')
    assert.ok(await t.page.locator('.clip').count() > clips)
    t.step('own shortcuts')
  },

  async combos(t) {
    await t.short()
    await t.tab('Effects')
    await t.seek(60)
    await t.button('Glitch').click()
    await t.tab('Text')
    await t.page.locator('details').first().getByRole('button', { name: '🔥' }).click()
    const looks = await t.frame(66)
    await t.page.locator('.clip.effect').click()
    await t.page.locator('.clip.text').click({ modifiers: ['Shift'] })
    await t.tab('Effects')
    t.page.once('dialog', (d) => d.accept('Fire'))
    await t.button('Save selected clips as a combo').click()
    await t.page.keyboard.press('Delete')
    await still(t)
    await reload(t)
    const bare = await t.frame(66)
    assert.ok(differs(looks, bare))
    await t.tab('Effects')
    await t.seek(60)
    await t.button('Fire').click()
    assert.equal(await t.page.locator('.clip.text, .clip.effect').count(), 2)
    const again = await t.frame(66)
    assert.ok(differs(bare, again))
    await t.same(await t.save(), [66, 80])
    await t.page.getByTitle('Remove combo Fire').click()
    assert.equal(await t.button('Fire').count(), 0)
    t.step('save, use and remove a combo of your own')
  },

  async builtin(t) {
    await t.short()
    await t.tab('Effects')
    const before: Buffer[] = []
    const at = [62, 70, 80, 95, 110]
    for (const f of at) before.push(await t.frame(f))
    for (const name of ['Funny reaction', 'Epic kill', 'Awkward moment', 'Unexpected fail', 'Rage moment', 'Suspense']) {
      await t.seek(60)
      await t.button(name).click()
      let changed = 0
      for (const [i, f] of at.entries()) if (differs(before[i]!, await t.frame(f))) changed++
      assert.ok(changed, `${name} changes nothing`)
      const path = await t.save(name)
      const [mine, theirs] = [await t.frame(80), exportedFrame(path, 80)]
      near(mine, theirs, name, 26)
      await t.page.keyboard.press('ControlOrMeta+z')
      await still(t)
      near(await t.frame(80), before[2]!, `${name} undone`)
      t.step(name, `${changed} of ${at.length} frames changed`)
    }
  },

  async stopping(t) {
    await t.importIt()
    await t.page.locator('summary', { hasText: 'Light copies' }).click()
    await t.page.locator('aside').getByLabel('Resolution').selectOption('720')
    await t.button('Copy everything').click()
    const job = t.page.locator('.job')
    await job.waitFor()
    await t.shot('job')
    await job.getByRole('button').click()
    await job.waitFor({ state: 'detached' })
    await t.page.waitForTimeout(500)
    assert.equal(await t.page.getByTitle('Delete this light copy').count(), 0)
    assert.equal(await t.page.locator('.status.error').count(), 0, 'stopping is shown as an error')
    const left = await t.page.evaluate(async () => { const names: string[] = []; for await (const n of (await navigator.storage.getDirectory() as any).keys()) names.push(n); return names })
    assert.deepEqual(left, [], 'a half-made copy is left behind')
    t.step('a long job is stopped from the status bar, and leaves nothing')
    // It can be started again, and runs to the end this time.
    await t.page.locator('aside').getByLabel('Resolution').selectOption('480')
    await t.button('Copy everything').click()
    await t.page.getByTitle('Delete this light copy').waitFor({ timeout: 60_000 })
    t.step('and can be started again')
  },

  async images(t) {
    await t.short()
    const png = join(work, 'dropped.png')
    ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=400x400', '-frames:v', '1', png])
    const before = [await t.frame(90), await t.frame(130)]
    await drop(t, png, 'dropped.png', 'image/png', 120)
    await t.page.locator('.clip.image').waitFor()
    assert.ok(!differs(before[0]!, await t.frame(90)) && differs(before[1]!, await t.frame(130)), 'the image is not where it was dropped')
    t.step('drop an image from disk')
    await t.page.locator('.clip.image').click()
    await t.page.keyboard.press('Delete')
    await still(t)
    // Half a second red, half a second blue.
    const gif = join(work, 'blink.gif')
    ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=300x300:r=10:d=0.5', '-f', 'lavfi', '-i', 'color=blue:s=300x300:r=10:d=0.5', '-filter_complex', '[0][1]concat=n=2', gif])
    await t.seek(0)
    await t.tab('Text')
    await t.choose(() => t.button('Image or GIF').click(), gif)
    const box = async () => { const image = t.page.locator('.clip.image'); await image.waitFor(); return image }
    await box()
    const color = (image: Buffer) => { const i = (960 * 1080 + 540) * 4; return [image[i]!, image[i + 2]!] }
    const seen = []
    for (const f of [10, 45, 70, 105]) { const [r, b] = color(await t.frame(f)); seen.push(r! > 180 && b! < 80 ? 'red' : b! > 180 && r! < 80 ? 'blue' : `${r}/${b}`) }
    assert.deepEqual(seen, ['red', 'blue', 'red', 'blue'])
    t.step('an animated GIF plays and repeats')
    await t.same(await t.save(), [10, 45, 70, 105])
  },

  async sound(t) {
    await t.short()
    await t.tab('Audio')
    // Tones at the edges of what each filter should change, loud for 3 s, then 20 dB softer.
    const tones = join(work, 'tones.wav')
    const hz = [40, 100, 1000, 3200, 14000]
    ffmpeg(['-f', 'lavfi', '-i', `aevalsrc='(${hz.map((f) => `0.1*sin(2*PI*${f}*t)`).join('+')})*if(lt(t,3),1,0.1)':s=48000:d=6`, '-c:a', 'pcm_f32le', tones])
    await t.page.locator('.strip').first().getByTitle('Turn sound off').click()
    await t.choose(() => t.page.getByTitle('Add sounds or music to this project').click(), tones)
    await t.seek(0)
    await t.page.getByTitle('Put tones at the playhead').click()
    const strip = t.page.locator('.strip').nth(1)
    await strip.getByText('Clean up and shape').click()
    const levels = async (name: string) => { const path = await t.save(name); return [hz.map((f) => level(path, f, 1, 2.5)), hz.map((f) => level(path, f, 4, 5.5))] as const }
    const [raw, soft] = await levels('raw')
    const show = (a: number[]) => a.map((v, i) => `${hz[i]}: ${(v - raw[i]!).toFixed(1)}`).join(', ')
    const change = async (name: string, on: () => Promise<void>, off: () => Promise<void>, check: (d: number[]) => boolean) => {
      await on()
      const [now] = await levels(name)
      assert.ok(check(now.map((v, i) => v - raw[i]!)), `${name}: ${show(now)}`)
      t.step(name, `${show(now)} dB`)
      await off()
    }
    const toggle = (label: string) => () => strip.getByLabel(label).click()
    const slide = (label: string, v: string) => () => strip.getByLabel(label).fill(v)
    await change('rumble filter', toggle('Remove rumble'), toggle('Remove rumble'), (d) => d[0]! < -9 && Math.abs(d[2]!) < 1)
    await change('hiss filter', toggle('Soften hiss'), toggle('Soften hiss'), (d) => d[4]! < -6 && Math.abs(d[2]!) < 1)
    await change('bass', slide('Bass', '10'), slide('Bass', '0'), (d) => d[0]! > 7 && Math.abs(d[2]!) < 1.5)
    await change('clarity', slide('Clarity', '10'), slide('Clarity', '0'), (d) => d[3]! > 8 && d[0]! < 1)
    await strip.getByLabel('Even out loudness').click()
    const [loud, quiet] = await levels('compressor')
    const [was, is] = [raw[2]! - soft[2]!, loud[2]! - quiet[2]!]
    assert.ok(is < was - 4, `the difference went from ${was.toFixed(1)} to ${is.toFixed(1)} dB`)
    t.step('compressor', `loud and soft parts were ${was.toFixed(1)} dB apart, now ${is.toFixed(1)}`)
    await strip.getByLabel('Even out loudness').click()
    // Three times too loud: without the limiter it clips.
    await strip.getByLabel('Volume', { exact: true }).fill('3')
    const clipped = peak(await t.save('clipped'), 1, 2.5)
    await t.page.getByLabel('Limiter', { exact: false }).check()
    const limited = peak(await t.save('limited'), 1, 2.5)
    assert.ok(clipped > 0.97 && limited < 0.95 && limited > 0.5, `${clipped.toFixed(2)} without, ${limited.toFixed(2)} with`)
    t.step('limiter', `peaks ${clipped.toFixed(2)} → ${limited.toFixed(2)}`)
  },

  async speech(t) {
    await t.short()
    await t.tab('Text')
    const srt = '1\n00:00:01,500 --> 00:00:02,500\nhello there\n'
    await t.choose(() => t.button('Open SRT').click(), { name: 'x.srt', mimeType: 'text/plain', buffer: Buffer.from(srt) })
    await t.tab('Audio')
    await t.page.locator('.strip').first().getByTitle('Turn sound off').click()
    const music = join(work, 'music.wav')
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=6', '-af', 'volume=4', music])
    await t.choose(() => t.page.getByTitle('Add sounds or music to this project').click(), music)
    await t.seek(0)
    await t.page.getByTitle('Put music at the playhead').click()
    const strip = t.page.locator('.strip').nth(1)
    await strip.getByText('Lower under the original sound').click()
    await strip.getByLabel('Lower when').selectOption('speech')
    await strip.getByLabel('Lower by').fill('20')
    const path = await t.save()
    const [alone, under, after] = [level(path, 300, 0.4, 1.2), level(path, 300, 1.8, 2.4), level(path, 300, 4, 5)]
    assert.ok(Math.abs(alone - under - 20) < 3 && Math.abs(alone - after) < 1, `${alone.toFixed(1)}, ${under.toFixed(1)}, ${after.toFixed(1)} dB`)
    t.step('lowers music while someone speaks', `${(alone - under).toFixed(1)} dB lower`)
  },

  async highlights(t) {
    await t.importIt()
    for (let i = 0; i < 5; i++) await t.highlight(2 + i * 4, 4 + i * 4)
    const item = t.page.locator('.highlight')
    assert.equal(await item.count(), 5)
    await item.nth(1).getByLabel('Highlight name').fill('Boss fight')
    const open = (i: number) => item.nth(i).getByTitle('Go there in the source, and show more').click()
    await open(1)
    const length = () => item.nth(1).locator('small').textContent()
    assert.match((await length())!, /2\.0 s/)
    await t.button('End +2 s').click()
    assert.match((await length())!, /4\.0 s/)
    await t.button('Start +1 s').click()
    assert.match((await length())!, /3\.0 s/)
    await t.button('Start −2 s').click()
    await t.button('End −1 s').click()
    assert.match((await length())!, /4\.0 s/)
    await item.nth(1).getByTitle('Color').nth(2).click()
    await item.nth(1).getByLabel('Notes').fill('great ending')
    await item.nth(1).getByLabel('Tags').fill('rage, win')
    await item.nth(1).getByLabel('Tags').blur()
    const border = () => item.nth(1).evaluate((e) => getComputedStyle(e).borderLeftColor)
    const color = await border()
    assert.notEqual(color, await item.nth(0).evaluate((e) => getComputedStyle(e).borderLeftColor))
    await t.shot('open')
    await t.page.getByText('Saved on this device').waitFor()
    await t.page.reload()
    await item.first().waitFor()
    assert.equal(await border(), color)
    const search = t.page.getByLabel('Search highlights')
    for (const [text, count] of [['boss', 1], ['win', 1], ['ending', 1], ['nothing', 0], ['', 5]] as const) { await search.fill(text); assert.equal(await item.count(), count, `"${text}"`) }
    await open(1)
    assert.equal(await item.nth(1).getByLabel('Tags').inputValue(), 'rage, win')
    assert.equal(await item.nth(1).getByLabel('Notes').inputValue(), 'great ending')
    t.step('length, color, notes, tags and search, after a reload too')
  },

  async shapes(t) {
    await t.short(5, 7)
    const set = async (label: string, value: string) => {
      await t.page.getByTitle('Output settings').click()
      await t.page.getByLabel(label).selectOption(value)
      await t.page.locator('dialog[open] [title=Close]').click()
    }
    const size = (path: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', path]).toString().trim()
    // Shapes differ from the preview's 1080×1920 snapshot, so the finished picture is scaled to it.
    const match = async (path: string) => {
      const theirs = ffmpeg(['-i', path, '-vf', 'select=eq(n\\,40),scale=1080:1920:flags=bilinear:in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgba', '-frames:v', '1', '-f', 'rawvideo', '-'])
      const { psnr, shift } = compare(await t.frame(40), theirs)
      assert.ok(psnr > 24 && shift < 4, `${psnr.toFixed(1)} dB, shift ${shift.toFixed(1)}`)
      return `${psnr.toFixed(1)} dB`
    }
    for (const [shape, real] of [['1080x1350', '1080x1350'], ['1080x1080', '1080x1080'], ['1920x1080', '1920x1080']] as const) {
      await set('Shape', shape)
      const path = await t.save(shape)
      assert.equal(size(path), real)
      t.step(shape, await match(path))
      await t.shot(shape)
    }
    await set('Shape', '1080x1920')
    await set('Size', '1440')
    const path = await t.save('1440')
    assert.equal(size(path), '1440x2560')
    t.step('1440p', await match(path))
  },

  async update(t) {
    // The site behind a small server of our own, so that it can be "published again".
    let version = 0
    const server = createServer(async (request, response) => {
      const from = await fetch(new URL(request.url!, origin))
      const body = Buffer.from(await from.arrayBuffer())
      response.writeHead(from.status, { 'content-type': from.headers.get('content-type') ?? '', 'cache-control': 'no-store' })
      response.end(request.url === '/sw.js' && version ? body.toString().replace("const CACHE = 'app-", "const CACHE = 'app-next-") : body)
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const site = `http://localhost:${(server.address() as AddressInfo).port}/`
    await t.page.goto(site)
    await t.short()
    await t.page.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
    await t.page.waitForFunction(() => !!navigator.serviceWorker.controller)
    assert.equal(await t.button('Update ready').count(), 0)
    version = 1
    await t.page.getByText('Saved on this device').waitFor()
    await t.page.reload()
    await t.button('Update ready').waitFor()
    await t.shot('notice')
    await Promise.all([t.page.waitForEvent('load'), t.button('Update ready').click()])
    await t.page.locator('.short').waitFor()
    await t.page.waitForTimeout(1000)
    assert.equal(await t.button('Update ready').count(), 0)
    assert.deepEqual((await t.page.evaluate(() => caches.keys())).filter((k) => k.startsWith('app-') && !k.startsWith('app-next-')), [])
    server.close()
    server.closeAllConnections()
    // Only this address counts as our own here.
    t.problems.splice(0, t.problems.length, ...t.problems.filter((p) => !p.startsWith(`External request: ${site}`)))
    t.step('an update is offered, and the project is still there after it')
  },
}

await runParts(parts)
