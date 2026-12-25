/*
 * Layouts, effects, text, captions, sound, speed, templates, formats and project files, in real Chrome.
 * Every part has its own page and browser storage. Usage: node tests/features.ts [part …]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canvasPixels, compare, ffmpeg, work } from './harness.ts'
import { differs, peak, recording, runParts, type Parts } from './session.ts'

const parts: Parts = {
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

  async backdrops(t) {
    await t.short()
    await t.tab('Layout')
    const panel = t.page.locator('details').first()
    /** Mean brightness step between neighbouring rows, at its largest, over the band where the gameplay begins. */
    const hardest = (image: Buffer, from: number, to: number) => {
      const rows = Array.from({ length: to - from }, (_, y) => {
        let sum = 0
        for (let x = 0; x < 200; x++) for (let c = 0; c < 3; c++) sum += image[((from + y) * 1080 + x) * 4 + c]!
        return sum / 600
      })
      return Math.max(...rows.slice(1).map((v, i) => Math.abs(v - rows[i]!)))
    }
    const top = (image: Buffer) => image.subarray(0, 300 * 1080 * 4)
    await panel.getByRole('button', { name: 'Floating on backdrop' }).click()
    const styles = await panel.locator('.chips button').allTextContents()
    assert.equal(styles.length, 6)
    const looks: Buffer[] = []
    for (const style of styles) {
      await panel.getByRole('button', { name: style, exact: true }).click()
      const [a, b] = [await t.frame(30), await t.frame(150)]
      assert.ok(differs(top(a), top(b)), `${style} does not move`)
      assert.ok(compare(a, await t.frame(30)).psnr > 60, `${style} is not the same every time`)
      for (const other of looks) assert.ok(differs(top(a), top(other)), `${style} looks like another backdrop`)
      looks.push(a)
      await t.page.locator('.stage:has(> canvas)').screenshot({ path: join(work, `backdrop-${style.replace(/ /g, '-')}.png`) })
    }
    t.step('every backdrop moves, and the same way each time', styles.join(', '))

    // On a still, plain color only the gameplay's own edge is left to measure.
    await panel.locator('label', { hasText: 'Background' }).locator('select').selectOption('color')
    const edge = Math.round(0.26 * 1920)
    const soft = hardest(await t.frame(30), edge - 8, edge + 8)
    await panel.getByLabel('Soften gameplay edge').fill('0')
    const hard = hardest(await t.frame(30), edge - 8, edge + 8)
    assert.ok(soft < 2 && hard > 20, `edge ${soft.toFixed(1)} soft, ${hard.toFixed(1)} hard`)
    t.step('gameplay melts into the background', `largest step ${soft.toFixed(1)} of 255, ${hard.toFixed(1)} without`)

    await panel.getByRole('button', { name: 'Circle on backdrop' }).click()
    await panel.getByRole('button', { name: 'Star flight' }).click()
    const start = await t.frame(30)
    const line = (await t.page.locator('.divider').boundingBox())!
    await t.page.mouse.move(line.x + 40, line.y + 6)
    await t.page.mouse.down()
    await t.page.mouse.move(line.x + 40, line.y + 50, { steps: 5 })
    await t.page.mouse.up()
    assert.ok(differs(start, await t.frame(30)), 'the edge of the gameplay cannot be dragged')
    t.step('drag the edge of the gameplay')
    // An effect draws the picture off screen first, which must not turn the backdrop upside down.
    await t.tab('Effects')
    await t.seek(200)
    await t.button('Impact vignette').click()
    await t.shot('editor')
    await t.same(await t.save(), [30, 150, 210, 340])

    await t.page.getByText('Saved on this device').waitFor()
    const kept = await t.frame(150)
    await t.page.reload()
    await t.choose(() => t.button('Reconnect the recording').click(), recording)
    assert.ok(compare(kept, await t.frame(150)).psnr > 45, 'the backdrop changed after a reload')
    t.step('survives a reload')

    await t.tab('Layout')
    await panel.getByRole('button', { name: 'Fullscreen gameplay' }).click()
    await t.seek(100)
    await t.page.getByTitle('Switch to floating on backdrop here').click()
    const change = [await t.frame(99), await t.frame(106), await t.frame(160)]
    assert.ok(differs(change[0]!, change[2]!) && differs(change[1]!, change[2]!), 'the layout change does nothing')
    await t.same(await t.save('change'), [99, 106, 160])
  },

  async facecam(t) {
    await t.short()
    await t.tab('Layout')
    const pick = (name: string) => t.page.locator('details').first().getByRole('button', { name }).click()
    const box = async () => (await t.page.getByLabel('Facecam box').boundingBox())!
    const drag = async (handle: string | null, dx: number, dy: number) => {
      const target = handle ? t.page.locator(`.cam-box .${handle}`) : t.page.getByLabel('Facecam box')
      const b = (await target.boundingBox())!
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
      await t.page.mouse.move(x, y)
      await t.page.mouse.down()
      await t.page.mouse.move(x + dx, y + dy, { steps: 8 })
      await t.page.mouse.up()
      return box()
    }
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1.5, `${what}: ${a.toFixed(1)}, expected ${b.toFixed(1)}`)
    await t.seek(30)
    assert.equal(await t.page.getByLabel('Facecam box').count(), 0, 'a split layout has no floating box')
    await pick('Floating on backdrop')
    const first = await box()
    const old = await t.frame(30)
    const wide = await drag('e', 30, 0)
    near(wide.width, first.width + 30, 'width'); near(wide.height, first.height, 'height'); near(wide.x, first.x, 'left side')
    const short = await drag('s', 0, -25)
    near(short.height, wide.height - 25, 'height'); near(short.width, wide.width, 'width')
    const large = await drag('sw', -30, 30)
    assert.ok(large.width > short.width + 5, 'the corner does not enlarge')
    near(large.width / large.height * 100, short.width / short.height * 100, 'shape'); near(large.x + large.width, short.x + short.width, 'right side')
    const moved = await drag(null, -35, 20)
    near(moved.x, large.x - 35, 'moved'); near(moved.width, large.width, 'width')
    // The picture itself must be where the box is: just inside its right edge is the white border.
    const canvas = (await t.page.locator('.stage > canvas').boundingBox())!
    const image = await t.frame(30)
    const k = 1080 / canvas.width
    const i = (Math.round((moved.y + moved.height / 2 - canvas.y) * k) * 1080 + Math.round((moved.x + moved.width - canvas.x) * k) - 4) * 4
    assert.ok(image[i]! > 230 && image[i + 1]! > 230 && image[i + 2]! > 230, `no border at the edge of the box: ${[...image.subarray(i, i + 3)]}`)
    assert.ok(differs(old, image))
    t.step('sides, corner and move', `${first.width.toFixed(0)}×${first.height.toFixed(0)} → ${moved.width.toFixed(0)}×${moved.height.toFixed(0)}`)
    await t.page.keyboard.press('ControlOrMeta+z')
    near((await box()).x, large.x, 'undo')
    await t.page.keyboard.press('ControlOrMeta+Shift+z')
    near((await box()).x, moved.x, 'redo')
    t.step('one undo per drag')
    // Both sides of a cut change together.
    await t.seek(180)
    await t.page.keyboard.press('s')
    const after = await drag('nw', 20, 20)
    await t.seek(60)
    near((await box()).width, after.width, 'the clip before the cut')
    t.step('keeps its size across a cut')
    await t.shot('editor')
    await t.same(await t.save(), [30, 179, 300])
    await t.page.getByText('Saved on this device').waitFor()
    await t.page.reload()
    await t.choose(() => t.button('Reconnect the recording').click(), recording)
    await t.seek(60)
    near((await box()).width, after.width, 'width after a reload')
    t.step('survives a reload')
    await t.tab('Layout')
    await pick('Circle on backdrop')
    assert.equal(await t.page.locator('.cam-box i').count(), 4)
    const circle = await drag('se', 25, 25)
    near(circle.width, circle.height, 'round')
    t.step('a circle stays round')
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

  /** An effect for one layer leaves every pixel of the other alone, also where they overlap. */
  async targets(t) {
    await t.short()
    const inside = (x: number, y: number, [cx, cy, rx, ry]: number[]) => ((x - cx!) / rx!) ** 2 + ((y - cy!) / ry!) ** 2 < 1
    /** Share of pixels that changed, in the facecam and well outside it. */
    const change = (a: Buffer, b: Buffer, cam: (x: number, y: number) => boolean | null) => {
      const count = { cam: [0, 0], game: [0, 0] }
      for (let y = 2; y < 1920; y += 5) for (let x = 2; x < 1080; x += 5) {
        const where = cam(x, y)
        if (where === null) continue
        const i = (y * 1080 + x) * 4
        const c = count[where ? 'cam' : 'game']
        c[1]!++
        if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > 12) c[0]!++
      }
      return { cam: count.cam[0]! / count.cam[1]!, game: count.game[0]! / count.game[1]! }
    }
    const r = 0.19 * 1080
    const circle = [540, 96 + r, r, r]
    const layouts = {
      'Facecam top 30/70': (_: number, y: number) => (Math.abs(y - 576) < 6 ? null : y < 576),
      // Around the edge lie the border and the shadow.
      'Circular floating': (x: number, y: number) => inside(x, y, [540, circle[1]!, r - 12, r - 12]) ? true : inside(x, y, [540, circle[1]!, r + 3, r + 3]) ? null : false,
    }
    for (const [layout, cam] of Object.entries(layouts)) {
      await t.tab('Layout')
      await t.page.getByTitle(layout, { exact: true }).click()
      // Not at a whole second, where the recording is white.
      const plain = await t.frame(96)
      await t.tab('Effects')
      const choice = t.page.getByRole('group', { name: 'Apply effects to' })
      const cases: [string, string, () => Promise<void>][] = [
        ['Facecam', 'Red flash', () => t.button('Red flash').click()],
        ['Gameplay', 'Red flash', () => t.button('Red flash').click()],
        ['Both', 'Red flash', () => t.button('Red flash').click()],
        ['Gameplay', 'key 2', async () => { await t.page.locator('.stage:has(> canvas)').click(); await t.page.keyboard.press('2') }],
        ['Facecam', 'Epic kill', () => t.button('Epic kill').click()],
      ]
      for (const [target, what, add] of cases) {
        await choice.getByRole('button', { name: target }).click()
        await t.seek(92)
        await add()
        const now = change(plain, await t.frame(96), cam)
        const said = `${layout}, ${what} on ${target}: facecam ${now.cam.toFixed(3)}, gameplay ${now.game.toFixed(3)}`
        assert.ok(target === 'Gameplay' ? now.cam === 0 : now.cam > 0.3, said)
        assert.ok(target === 'Facecam' ? now.game === 0 : now.game > 0.3, said)
        if (what === 'Red flash') await t.shot(`${layout.split(' ')[0]}-${target}`)
        await t.page.keyboard.press('Control+z')
      }
      t.step(`effects stay on their layer: ${layout}`)
    }
    await t.page.getByRole('group', { name: 'Apply effects to' }).getByRole('button', { name: 'Gameplay' }).click()
    await t.seek(92)
    await t.button('Glitch').click()
    await t.same(await t.save(), [30, 96, 110])

    // Combos stack up more tracks than fit. The lowest one can still be reached.
    await t.button('Epic kill').click()
    await t.tab('Audio')
    await t.addImpact()
    await t.page.getByTitle('Put impact at the playhead').click()
    const box = async (selector: string) => (await t.page.locator(selector).last().boundingBox())!
    const view = await box('.timeline .scroll')
    assert.ok((await box('.timeline .lane')).y > view.y + view.height, 'the tracks already fit')
    await t.page.mouse.move(view.x + 200, view.y + 80)
    await t.page.mouse.wheel(0, 2000)
    await t.page.waitForTimeout(300)
    const [lane, head] = [await box('.timeline .lane'), await box('.timeline .head')]
    assert.ok(lane.y + lane.height <= view.y + view.height, 'the lowest track stays hidden')
    assert.ok(Math.abs(lane.y - head.y) < 1, 'names and tracks are out of line')
    assert.ok(Math.abs((await box('.timeline .ruler')).y - view.y) < 1, 'the ruler scrolls away')
    await t.page.locator('.lane').last().locator('.clip').click()
    assert.equal(await t.page.locator('.lane').last().locator('.clip.selected').count(), 1)
    await t.shot('scrolled')
    await t.page.locator('.head .menu').last().click()
    const popup = await box('.popup')
    assert.ok(popup.y >= 0 && popup.y + popup.height <= 950, 'the track menu is cut off')
    await t.shot('menu')
    await t.page.locator('.popup').getByText('Lock').click()
    await t.page.mouse.move(view.x - 100, view.y + 80)
    await t.page.mouse.wheel(0, -2000)
    await t.page.waitForTimeout(300)
    assert.ok(Math.abs((await box('.timeline .lane')).y - (await box('.timeline .head')).y) < 1)
    t.step('scroll to the lowest track')
    const bar = await box('.statusbar')
    assert.ok(bar.y + bar.height === 950 && view.y + view.height <= bar.y, 'the timeline reaches the edge of the window')
    assert.match((await t.page.locator('.statusbar').textContent())!, /1080×1920.*59\.94 fps.*recording\.mp4/)
    t.step('status bar', (await t.page.locator('.statusbar').textContent())!)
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
    await t.tab('Effects')
    const all = t.page.getByRole('button', { name: /clip at/ })
    for (const name of ['Funny reaction', 'Epic kill', 'Awkward moment', 'Unexpected fail', 'Rage moment', 'Suspense']) {
      await t.seek(200)
      const had = await all.count()
      await t.button(name).click()
      await t.page.waitForTimeout(500)
      assert.ok(await all.count() > had, `${name} adds nothing`)
    }
    assert.equal(await t.page.getByRole('button', { name: /^Sounds.* clip at/ }).count(), 0, 'an effect added sound')
    t.step('reactions and combos add no sound')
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
    await t.addImpact()
    await t.page.getByTitle('Put impact at the playhead').click()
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
    await t.choose(() => t.page.getByTitle('Add sounds or music to this project').click(), music)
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

  async volume(t) {
    await t.short(5, 11)
    const plain = await t.save('plain')
    const clip = t.page.getByRole('button', { name: /^Original audio clip at/ })
    const level = async () => Number(await t.page.getByLabel('Clip volume', { exact: true }).inputValue())
    /** Where the line is drawn, a third of the way into the clip. */
    const line = async (n = 0) => {
      const box = (await clip.nth(n).boundingBox())!
      const path = (await clip.nth(n).locator('.volume path').first().boundingBox())!
      return { x: box.x + box.width / 3, y: path.y + path.height / 2, box }
    }
    const pull = async (dy: number, n = 0) => {
      const at = await line(n)
      await t.page.mouse.move(at.x, at.y)
      await t.page.mouse.down()
      await t.page.mouse.move(at.x, at.y + dy, { steps: 6 })
      return at
    }
    const from = await pull(8)
    assert.ok(Math.abs((await line()).y - from.y - 8) < 1.5, 'the line is not under the pointer')
    assert.match((await t.page.locator('.volume-value').textContent())!, /^−\d+\.\d dB$/)
    await t.shot('dragging')
    await t.page.mouse.up()
    assert.equal(await t.page.locator('.volume-value').count(), 0)
    const low = await level()
    assert.ok(low > 0.1 && low < 0.5, `8 pixels down gave ${low}`)
    const quiet = await t.save('quiet')
    const ratio = peak(quiet, 3, 5) / peak(plain, 3, 5)
    assert.ok(Math.abs(ratio - low) < 0.03, `the export is at ${ratio.toFixed(2)} instead of ${low}`)
    t.step('dragging the line down lowers the export', `${low} → ${ratio.toFixed(2)}`)
    await t.page.keyboard.press('Control+z')
    assert.equal(await level(), 1, 'a drag is one undo step')
    await pull(-5)
    await t.page.mouse.up()
    assert.ok(await level() > 1.3, 'dragging up does not make it louder')
    const up = await line()
    await t.page.mouse.dblclick(up.x, up.y)
    assert.equal(await level(), 1, 'double-click')
    await pull(100)
    assert.equal(await t.page.locator('.volume-value').textContent(), '−∞ dB')
    await t.page.mouse.up()
    assert.equal(await level(), 0)
    await pull(-20)
    await t.page.mouse.up()
    assert.ok(await level() > 0, 'silence cannot be raised again')
    await t.page.keyboard.press('Control+z')
    await t.page.keyboard.press('Control+z')
    t.step('up, silence, double-click and undo')
    // A curve moves as a whole.
    for (const [frame, value] of [[60, 1], [200, 0.25]] as const) {
      await t.seek(frame)
      if (frame === 60) await t.page.getByTitle('Keyframe for clip volume at the playhead').click()
      await t.page.getByLabel('Clip volume', { exact: true }).fill(String(value))
    }
    await pull(5)
    await t.page.mouse.up()
    await t.seek(60)
    const first = await level()
    await t.seek(200)
    assert.ok(first < 0.8 && Math.abs(await level() - first / 4) < 0.02, `keyframes: ${first}, ${await level()}`)
    await t.shot('curve')
    t.step('keyframes keep their shape', `${first}, ${await level()}`)
    // Away from the line, the clip still moves.
    const { box } = await line()
    await t.page.mouse.move(box.x + box.width / 2, box.y + 5)
    await t.page.mouse.down()
    await t.page.mouse.move(box.x + box.width / 2 + 60, box.y + 5, { steps: 5 })
    await t.page.mouse.up()
    await t.page.waitForTimeout(400)
    assert.ok((await line()).box.x > box.x + 40, 'the clip cannot be dragged any more')
    await t.page.keyboard.press('Control+z')
    t.step('the clip can still be moved')
    await t.page.getByText('Saved on this device').waitFor()
    await t.page.waitForTimeout(500)
    await t.page.reload()
    await clip.first().click({ position: { x: 40, y: 30 } })
    await t.seek(60).catch(() => {})
    assert.equal(await clip.locator('.keymark').count(), 2)
    t.step('volume survives a reload')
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
    await t.choose(() => t.page.getByTitle('Add sounds or music to this project').click(), noise)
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
  async memes(t) {
    await t.short()
    const total = await t.total()
    const make = (name: string, color: string, extra: string[] = []) => {
      const path = join(work, name)
      ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=640x360:r=25:d=2`, '-f', 'lavfi', '-i', 'sine=440:d=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', ...extra, path])
      return path
    }
    const [red, blue] = [make('red.mp4', 'red'), make('blue.mp4', 'blue')]
    /** Color in the middle of the picture, where added footage lies. */
    const middle = async (frame: number) => { const p = await t.frame(frame); const i = (960 * 1080 + 540) * 4; return [p[i]!, p[i + 1]!, p[i + 2]!] }
    const isRed = ([r, g, b]: number[]) => r! > 200 && g! < 60 && b! < 60
    const isBlue = ([r, g, b]: number[]) => b! > 200 && r! < 60 && g! < 60

    // One click on an imported video.
    await t.seek(60)
    await t.choose(() => t.button('Import recording').click(), red)
    await t.page.locator('.media', { hasText: 'red.mp4' }).getByRole('button', { name: 'Add to Short' }).click()
    assert.equal(await t.page.locator('.clip.selected').count(), 2, 'picture and sound are selected')
    assert.ok(!isRed(await middle(59)) && isRed(await middle(60)) && isRed(await middle(178)) && !isRed(await middle(181)), 'the video is not where the playhead was')
    assert.equal(await t.total(), total)
    t.step('Add to Short')

    // A file dropped on the timeline.
    await t.page.locator('.media .item', { hasText: 'recording' }).click()
    const area = (await t.page.locator('.timeline .scroll').boundingBox())!
    const scale = (area.width - 60) / total
    const drop = async (path: string, name: string, frame: number, target = '.timeline .lane') => {
      const dataTransfer = await t.page.evaluateHandle(([data, name]) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))], name!))
        return transfer
      }, [readFileSync(path).toString('base64'), name])
      const init = { dataTransfer, clientX: area.x + frame * scale, clientY: area.y + 60 }
      const lane = t.page.locator(target).first()
      await lane.dispatchEvent('dragover', init)
      if (target.includes('lane')) {
        assert.ok(await t.page.locator('.dropline').isVisible(), 'no line where it will land')
        await t.shot('drop')
      }
      await lane.dispatchEvent('drop', init)
    }
    await drop(blue, 'blue.mp4', 220)
    await t.page.locator('.media', { hasText: 'blue.mp4' }).waitFor()
    await t.page.locator('.clip.selected').first().waitFor()
    assert.ok(!isBlue(await middle(216)) && isBlue(await middle(224)) && isBlue(await middle(330)), 'the dropped video is not where it was dropped')
    assert.equal(await t.page.locator('.dropline').count(), 0)
    assert.equal(await t.page.locator('.lane').count(), 5, 'added videos share their tracks')
    assert.match((await t.page.locator('.media .item[aria-pressed=true]').textContent())!, /recording/, 'the source monitor stays on the recording')
    t.step('drop a file on the timeline')

    await t.same(await t.save(), [30, 100, 200, 280])
    t.step('export matches the preview')

    await drop(blue, 'notes.txt.mp4', 100, 'aside')
    writeFileSync(join(work, 'bad.mp4'), 'not a video')
    await drop(join(work, 'bad.mp4'), 'bad.mp4', 100)
    await t.page.getByText('"bad.mp4" is not a video file').waitFor()
    assert.equal(await t.page.locator('.media').count(), 3, 'a file dropped elsewhere is ignored')
    await t.page.keyboard.press('Control+z')
    assert.ok(!isBlue(await middle(280)), 'undo removes it')
    t.step('bad files, drops elsewhere and undo')

    // A long video is not added whole.
    const long = make('long.mp4', 'green', ['-shortest'])
    const stretched = join(work, 'stretched.mp4')
    ffmpeg(['-stream_loop', '330', '-i', long, '-c', 'copy', stretched])
    const clips = await t.page.locator('[data-clip]').count()
    await drop(stretched, 'stretched.mp4', 100)
    await t.page.getByText('too long to add whole').waitFor()
    assert.equal(await t.page.locator('[data-clip]').count(), clips)
    t.step('a long video asks for a marked part')
  },

  async drag(t) {
    // With no Short open, a dropped sound only joins the library.
    const music = join(work, 'dropped.wav')
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=20', '-af', 'volume=4', music])
    const dropFile = async (path: string, name: string, point: { x: number; y: number }) => {
      const dataTransfer = await t.page.evaluateHandle(([data, name]) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))], name!))
        return transfer
      }, [readFileSync(path).toString('base64'), name])
      for (const type of ['dragover', 'drop']) await t.page.locator('.timeline').dispatchEvent(type, { dataTransfer, clientX: point.x, clientY: point.y })
    }
    await dropFile(music, 'dropped.wav', { x: 300, y: 900 })
    await t.page.getByText('"dropped" was added').waitFor()
    t.step('a sound dropped with no Short open is kept')

    await t.short(5, 11)
    await t.tab('Audio')
    const quiet = await t.save('drag-quiet')
    const total = await t.total()
    const fps = total / 6
    const area = (await t.page.locator('.timeline .scroll').boundingBox())!
    const scale = (area.width - 60) / total
    const at = (seconds: number) => ({ x: area.x + seconds * fps * scale, y: area.y + 60 })
    const clips = t.page.locator('[data-clip]')
    const before = await clips.count()

    // A real mouse drag, so the browser's own drag-and-drop runs.
    await t.addImpact()
    const row = t.page.locator('.line[draggable=true]', { hasText: 'impact' }).first()
    const from = (await row.locator('span').boundingBox())!
    await t.page.mouse.move(from.x + 20, from.y + 8)
    await t.page.mouse.down()
    await t.page.mouse.move(from.x + 40, from.y + 20, { steps: 3 })
    await t.page.mouse.move(at(2.4).x, at(2.4).y, { steps: 8 })
    await t.page.locator('.dropline').waitFor()
    await t.shot('sound')
    await t.page.mouse.up()
    await t.page.locator('.clip.selected').waitFor()
    assert.equal(await clips.count(), before + 1)
    assert.equal(await t.page.locator('.dropline').count(), 0)
    const effect = await t.save('drag-effect')
    assert.ok(peak(quiet, 2.4, 2.8) < 0.02 && peak(effect, 2.4, 2.8) > 0.1, `effect: ${peak(quiet, 2.4, 2.8)} → ${peak(effect, 2.4, 2.8)}`)
    assert.ok(peak(effect, 2.2, 2.35) < 0.02, 'the effect starts too early')
    t.step('drag a sound from the Audio tab')

    // Longer than the Short: it is cut off at the end.
    await dropFile(music, 'dropped.wav', at(3.4))
    await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length === n, before + 2)
    assert.equal(await t.total(), total, 'the sound made the Short longer')
    const both = await t.save('drag-file')
    assert.ok(peak(both, 4.4, 4.8) > 0.1 && peak(quiet, 4.4, 4.8) < 0.02, 'the dropped file is not heard')
    assert.ok(peak(both, 3.2, 3.35) < 0.05, 'the dropped file starts too early')
    t.step('drop a sound file, cut to the length of the Short')

    // At the very end, and two at the same place.
    await dropFile(music, 'dropped.wav', at(6))
    await dropFile(music, 'dropped.wav', at(3.4))
    await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length === n, before + 4)
    assert.equal(await t.total(), total)
    await t.page.keyboard.press('Control+z')
    await t.page.keyboard.press('Control+z')
    await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length === n, before + 2)
    await t.page.waitForTimeout(800)
    await t.page.reload()
    await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length === n, before + 2)
    t.step('the end of the Short, overlaps, undo and reload')

    const bad = join(work, 'bad.mp3')
    writeFileSync(bad, 'not a sound')
    await dropFile(bad, 'bad.mp3', at(1))
    await t.page.getByText('"bad.mp3" can\'t be read as a sound').waitFor()
    assert.equal(await clips.count(), before + 2)
    t.step('a damaged sound file')
  },

  async collection(t) {
    const folder = join(work, 'Effects')
    mkdirSync(join(folder, 'Uppbeat', 'sfx', 'Hits'), { recursive: true })
    const tone = (path: string, f: number, extra: string[] = []) => ffmpeg(['-f', 'lavfi', '-i', `sine=f=${f}:d=1`, '-af', 'volume=6', ...extra, join(folder, path)])
    tone('my_pop-sound (1).mp3', 300)
    tone('clip.mp4', 500)
    tone('Uppbeat/sfx/toing.mp3', 700)
    tone('Uppbeat/sfx/Hits/big-slap.mp3', 900)
    writeFileSync(join(folder, 'Uppbeat', 'copy.mp3'), readFileSync(join(folder, 'Uppbeat', 'sfx', 'toing.mp3')))
    writeFileSync(join(folder, 'broken.mp3'), 'not a sound')
    writeFileSync(join(folder, 'notes.txt'), 'nothing')
    writeFileSync(join(folder, 'sound-names.json'), JSON.stringify({ 'Uppbeat/sfx/toing.mp3': { name: 'Cartoon slip', group: 'Cartoon' }, 'Uppbeat/copy.mp3': null }))
    await t.short(5, 11)
    await t.tab('Audio')
    const quiet = await t.save('collection-quiet')
    const rows = t.page.locator('.line[draggable=true]')
    assert.equal(await rows.count(), 0, 'generated sounds are still offered')
    await t.choose(() => t.button('Add a folder').click(), folder)
    await t.page.getByText('One file could not be read: broken.mp3').waitFor()
    const section = (name: string) => t.page.locator('aside > details', { has: t.page.locator('summary', { hasText: name }) }).filter({ hasText: 'Remove all' })
    const names = async (name: string) => (await section(name).locator('.line .grow').evaluateAll((all) => all.map((e) => (e as HTMLElement).title))).sort()
    assert.deepEqual([await names('My sounds'), await names('Uppbeat')], [['Clip', 'My pop sound'], ['Big slap', 'Cartoon slip']])
    assert.deepEqual(await section('Uppbeat').locator('details summary').allTextContents(), ['Cartoon (1)', 'Hits (1)'])
    t.step('a folder is added, its subfolder kept apart, copies left out')

    await t.page.getByLabel('Search sounds').fill('slip')
    assert.equal(await rows.count(), 1)
    await t.seek(20)
    await t.page.getByTitle('Put Cartoon slip at the playhead').click()
    await t.page.getByLabel('Search sounds').fill('clip')
    await t.seek(140)
    await t.page.getByTitle('Put Clip at the playhead').click()
    const loud = await t.save('collection-loud')
    for (const [from, to] of [[0.4, 0.9], [2.4, 2.9]] as const) assert.ok(peak(quiet, from, to) < 0.02 && peak(loud, from, to) > 0.1, `not heard at ${from} s`)
    t.step('sounds from an MP3 and from a video are heard in the export')

    await t.page.waitForTimeout(800)
    await t.page.reload()
    await t.page.locator('.clip').first().waitFor()
    await t.page.getByRole('button', { name: 'Projects' }).click()
    await t.button('New project').click()
    await t.page.locator('.clip').first().waitFor({ state: 'detached' })
    await t.tab('Project')
    await t.short(5, 11)
    await t.tab('Audio')
    assert.deepEqual(await names('Uppbeat'), ['Big slap', 'Cartoon slip'])
    t.step('they are there in a new project, after a reload')

    const asked = new Promise<string>((resolve) => t.page.once('dialog', (d) => { resolve(d.message()); void d.accept() }))
    await t.button('Remove all Uppbeat').click()
    assert.match(await asked, /Highlight 1/)
    await section('Uppbeat').waitFor({ state: 'detached' })
    assert.deepEqual(await names('My sounds'), ['Clip', 'My pop sound'])
    await t.page.getByRole('button', { name: 'Projects' }).click()
    await t.page.locator('.project .item[aria-pressed=false]').click()
    await t.page.waitForFunction(() => document.querySelectorAll('[data-clip]').length === 5)
    t.step('one collection is removed; the other and the Short that used it stay')
  },

  async media(t) {
    const [music, picture] = [join(work, 'song.wav'), join(work, 'picture.png')]
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=2', music])
    ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=320x320', '-frames:v', '1', picture])
    await t.short(5, 11)
    await t.tab('Media')
    for (const file of [music, picture]) await t.choose(() => t.button('Add sounds or images').click(), file)
    const cards = t.page.locator('.card')
    await t.page.waitForFunction(() => document.querySelectorAll('.card').length === 3)
    await t.page.waitForFunction(() => { const v = document.querySelector<HTMLVideoElement>('.card video'); return v && v.videoWidth > 0 && v.readyState >= 2 && document.querySelector<HTMLImageElement>('.card img')?.naturalWidth === 320 })
    await t.shot('library')
    await t.button('Sounds').click()
    assert.deepEqual(await cards.locator('b').allTextContents(), ['song'])
    await t.button('All').click()
    await t.page.getByLabel('Search media').fill('pict')
    assert.equal(await cards.count(), 1)
    await t.page.getByLabel('Search media').fill('')
    t.step('videos, sounds and images in one place')

    const total = await t.total()
    const area = (await t.page.locator('.timeline .scroll').boundingBox())!
    const scale = (area.width - 60) / total
    const clips = t.page.locator('[data-clip]')
    const drag = async (name: string, frame: number) => {
      const before = await clips.count()
      const from = (await cards.filter({ hasText: name }).locator('b').boundingBox())!
      await t.page.mouse.move(from.x + 10, from.y + 6)
      await t.page.mouse.down()
      await t.page.mouse.move(from.x + 30, from.y + 20, { steps: 3 })
      await t.page.mouse.move(area.x + frame * scale, area.y + 60, { steps: 8 })
      await t.page.mouse.move(area.x + frame * scale + 1, area.y + 60) // Chrome reports "over" only on the move after entering.
      await t.page.locator('.dropline').waitFor()
      await t.page.mouse.up()
      await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length > n, before)
    }
    const isRed = async (frame: number) => { const p = await t.frame(frame); const i = (768 * 1080 + 540) * 4; return p[i]! > 200 && p[i + 1]! < 60 && p[i + 2]! < 60 }
    await drag('picture', 100)
    assert.ok(!await isRed(90) && await isRed(130), 'the image is not where it was dropped')
    await drag('song', 200)
    assert.equal(await t.total(), total)
    t.step('drag an image and a sound')

    // A recording: the part marked on the source.
    await t.page.getByLabel('Go to time').fill('1')
    await t.page.getByLabel('Go to time').press('Enter')
    await t.page.waitForTimeout(500)
    await t.page.keyboard.press('i')
    await t.page.getByLabel('Go to time').fill('2')
    await t.page.getByLabel('Go to time').press('Enter')
    await t.page.waitForTimeout(500)
    await t.page.keyboard.press('o')
    const plain = await t.frame(260)
    await drag('recording', 240)
    assert.ok(differs(plain, await t.frame(260)), 'the recording was not added')
    t.step('drag the marked part of a recording')

    await cards.filter({ hasText: 'song' }).hover()
    await t.page.getByTitle('Remove song from this project').click()
    await t.page.getByText('"song" is used in a Short').waitFor()
    assert.equal(await cards.count(), 3)
    await t.page.waitForTimeout(800)
    const kept = await clips.count() // Before the reload: just after it there are none for a moment.
    await t.page.reload()
    await t.page.waitForFunction((n) => document.querySelectorAll('[data-clip]').length === n, kept)
    await t.tab('Media')
    assert.equal(await cards.count(), 3)
    t.step('what is used is kept, also after a reload')
  },

  async online(t) {
    const tone = join(work, 'tone.mp3')
    ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=2', '-af', 'volume=4', tone])
    const asked: { url: string; key: string | undefined }[] = []
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization' }
    let status = 200
    await t.context.route(/openverse\.org|freesound\.org/, async (route) => {
      const url = route.request().url()
      if (url.endsWith('.mp3')) return route.fulfill({ headers: cors, contentType: 'audio/mpeg', body: readFileSync(tone) })
      asked.push({ url, key: (await route.request().allHeaders()).authorization })
      const own = url.includes('freesound.org')
      const sound = (name: string, license: string) => own
        ? { name, license, username: 'someone', url: 'https://freesound.org/s/1/', duration: 2, previews: { 'preview-hq-mp3': `https://cdn.freesound.org/previews/${name}.mp3` } }
        : { title: `${name}.wav`, license, creator: 'someone', foreign_landing_url: 'https://freesound.org/s/1/', duration: 2000, url: `https://cdn.freesound.org/previews/${name}.mp3` }
      const results = own ? [sound('mine', 'http://creativecommons.org/publicdomain/zero/1.0/'), sound('paid', 'https://creativecommons.org/licenses/by-nc/4.0/')] : [sound('boom', 'cc0'), sound('bang', 'cc0'), sound('paid', 'by')]
      return route.fulfill({ status, headers: cors, json: { results, page_count: 1, next: null } })
    })
    await t.short(5, 11)
    await t.tab('Audio')
    const quiet = await t.save('online-quiet')
    assert.equal(asked.length, 0, 'something was sent before searching')
    const box = t.page.getByLabel('Search free sounds')
    const search = async (words: string) => { await box.fill(words); await box.press('Enter') }
    await search('big boom')
    const row = t.page.locator('.line[draggable=true]', { hasText: 'someone' })
    await row.first().waitFor()
    assert.equal(await row.count(), 2, 'a sound that is not CC0 was offered')
    const query = new URL(asked[0]!.url).searchParams
    assert.deepEqual([query.get('q'), query.get('license'), asked[0]!.key], ['big boom', 'cc0', undefined])
    t.step('search without a key')

    const total = await t.total()
    const area = (await t.page.locator('.timeline .scroll').boundingBox())!
    await row.first().scrollIntoViewIfNeeded()
    const from = (await row.first().locator('span').boundingBox())!
    await t.page.mouse.move(from.x + 10, from.y + 8)
    await t.page.mouse.down()
    await t.page.mouse.move(from.x + 30, from.y + 20, { steps: 3 })
    await t.page.mouse.move(area.x + (2.4 / 6) * (area.width - 60), area.y + 60, { steps: 8 })
    await t.page.mouse.move(area.x + (2.4 / 6) * (area.width - 60) + 1, area.y + 60) // Chrome reports "over" only on the move after entering.
    await t.page.locator('.dropline').waitFor()
    await t.page.mouse.up()
    await t.page.locator('.clip.selected').waitFor()
    await t.shot('results')
    assert.equal(await t.total(), total)
    const loud = await t.save('online-loud')
    assert.ok(peak(quiet, 3.3, 3.8) < 0.02 && peak(loud, 3.3, 3.8) > 0.1 && peak(loud, 2.2, 2.35) < 0.02, 'the online sound is not heard where it was dropped')
    await t.page.locator('.line', { hasText: 'boom' }).getByTitle('Keep at the top').waitFor()
    t.step('drag a result onto the timeline')

    await t.page.getByText('Freesound key', { exact: true }).click()
    await t.page.getByLabel('Freesound key').fill('made-up-for-this-test')
    await search('mine')
    await row.filter({ hasText: 'mine' }).waitFor()
    assert.equal(await row.count(), 1, 'a sound that is not CC0 was offered')
    assert.equal(asked.at(-1)!.key, 'Token made-up-for-this-test')
    assert.equal(new URL(asked.at(-1)!.url).searchParams.get('filter'), 'license:"Creative Commons 0"')
    assert.ok(!asked.at(-1)!.url.includes('made-up'), 'the key is in the address')
    t.step('search with your own key')

    t.problems.length = 0 // The stand-ins above count as requests to other sites.
    status = 401
    await search('again')
    await t.page.getByText('did not accept your key').waitFor()
    await t.page.getByLabel('Freesound key').fill('')
    status = 429
    await search('again')
    await t.page.getByText('searches for today are used up').waitFor()
    assert.ok(t.problems.every((p) => /External request: https:\/\/(api\.openverse|freesound)\.org|40|429/.test(p)), t.problems.join())
    t.problems.length = 0
    t.step('a wrong key and the daily limit are explained')
  },
}

await runParts(parts)
