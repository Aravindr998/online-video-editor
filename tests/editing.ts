/*
 * Editing tools in real Chrome: backwards, speed curves, masks, compound clips, slide, groups, keyframe graphs,
 * panels, menus, word timing, light copies and more. Usage: node tests/editing.ts [part …]
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { Locator } from 'playwright-core'
import { canvasPixels, compare, ffmpeg, work } from './harness.ts'
import { differs, peak, recording, runParts, type Parts, type Tools } from './session.ts'

const menu = async (t: Tools, clip: Locator, item: string) => {
  await clip.click({ button: 'right', position: { x: 30, y: 20 } })
  await t.page.getByRole('menuitem', { name: item, exact: false }).first().click()
}
const section = async (t: Tools, title: string) => {
  const details = t.page.locator('.inspector details', { has: t.page.locator(`summary:text-is("${title}")`) }).last()
  if (await details.getAttribute('open') === null) await details.locator('summary').first().click()
  return details
}
/** Presses, moves by some pixels and lets go. */
const drag = async (t: Tools, target: Locator, dx: number, dy: number, at?: { x: number; y: number }) => {
  const b = (await target.boundingBox())!
  const [x, y] = [b.x + (at?.x ?? b.width / 2), b.y + (at?.y ?? b.height / 2)]
  await t.page.mouse.move(x, y)
  await t.page.mouse.down()
  await t.page.mouse.move(x + dx, y + dy, { steps: 8 })
  await t.page.mouse.up()
}
/** Clips stop sliding. */
const still = (t: Tools) => t.page.waitForFunction(() => ![...document.querySelectorAll('.clip')].some((c) => c.getAnimations().length))
const alike = (a: Buffer, b: Buffer, what: string, least = 38) => { const { psnr } = compare(a, b); assert.ok(psnr > least, `${what}: ${psnr.toFixed(1)} dB`); return psnr }
/** One pixel, given as shares of the picture. */
const pixel = (image: Buffer, x: number, y: number) => { const i = (Math.round(y * 1919) * 1080 + Math.round(x * 1079)) * 4; return [...image.subarray(i, i + 3)] }
const reload = async (t: Tools) => {
  await t.page.getByText('Saved on this device').waitFor()
  await t.page.reload()
  await t.choose(() => t.button('Reconnect the recording').click(), recording)
}
/** Plays for a while and tells how many frames went by. */
const play = async (t: Tools, from: number, ms: number) => {
  await t.seek(from)
  await t.page.locator('.monitor.program .transport button').nth(1).click()
  await t.page.waitForTimeout(ms)
  await t.page.locator('.monitor.program .transport button').nth(1).click()
  return Number(await t.page.getByLabel('Short position').inputValue()) - from
}

const parts: Parts = {
  async reverse(t) {
    await t.short()
    const n = await t.total()
    const before = [await t.frame(40), await t.frame(200)]
    const game = t.page.locator('.clip.gameplay')
    await menu(t, game, 'Play backwards')
    assert.equal(await t.total(), n)
    const found = [alike(await t.frame(n - 41), before[0]!, 'frame 40 backwards'), alike(await t.frame(n - 201), before[1]!, 'frame 200 backwards')]
    t.step('plays the same frames in reverse', found.map((v) => `${v.toFixed(1)} dB`).join(', '))
    const went = await play(t, 30, 3000)
    assert.ok(went > 120, `only ${went} frames in 3 s`)
    t.step('plays backwards smoothly', `${went} frames in 3 s`)
    await t.shot('editor')
    const path = await t.save()
    // The recording beeps in the first tenth of each second, so backwards in the last.
    const [beep, quiet] = [peak(path, 2.92, 2.98), peak(path, 3.02, 3.08)]
    assert.ok(beep > 0.2 && quiet < 0.03, `sound: ${beep.toFixed(2)} where the beep belongs, ${quiet.toFixed(2)} beside it`)
    t.step('sound is backwards too')
    await t.same(path, [0, 100, 200, n - 1])
    // A cut in a backwards clip must not change what is shown.
    const [left, right] = [await t.frame(149), await t.frame(151)]
    await t.seek(150)
    await t.page.keyboard.press('x')
    alike(await t.frame(149), left, 'before the cut', 45); alike(await t.frame(151), right, 'after the cut', 45)
    await reload(t)
    alike(await t.frame(151), right, 'after a reload', 45)
    t.step('survives a cut and a reload')
  },

  async curves(t) {
    await t.short()
    const n = await t.total()
    await t.page.locator('.clip.gameplay').click()
    const first = await t.frame(0)
    await t.button('Rush to the end').click()
    const m = await t.total()
    assert.ok(Math.abs(m - n) > 20, `length stays ${m}`)
    alike(await t.frame(0), first, 'first frame')
    t.step('a curve changes the length', `${n} → ${m} frames`)
    const graph = t.page.getByLabel('Speed graph')
    await graph.locator('i').first().scrollIntoViewIfNeeded()
    const slow = await t.frame(100)
    await drag(t, graph.locator('i').first(), 0, -30)
    assert.ok(await t.total() < m, 'a faster start is not shorter')
    assert.ok(differs(slow, await t.frame(100)), 'dragging a point changes nothing')
    await t.shot('editor')
    t.step('drag a point', `${await t.total()} frames`)
    const last = await t.total() - 1
    const went = await play(t, 0, 1500)
    assert.ok(went > 40, `${went} frames in 1.5 s`)
    const path = await t.save()
    await t.same(path, [0, 60, 110, last])
    // Double-click removes the point again.
    await graph.locator('i').first().dblclick()
    assert.equal(await graph.locator('i').count(), 1)
    await t.button('Even').click()
    assert.ok(Math.abs(await t.total() - n) <= 1, `${await t.total()} of ${n} frames`)
    t.step('back to even speed')
    await t.button('2×').click()
    await t.button('Slow on the hit').click()
    await t.page.getByLabel('Play backwards').click()
    const end = await t.total()
    await t.same(await t.save('both'), [20, end >> 1, end - 20])
    t.step('a curve that runs backwards')
  },

  async masks(t) {
    await t.short()
    await t.page.locator('.clip.facecam').click()
    await t.seek(33)
    const plain = await canvasPixels(t.page)
    const mask = await section(t, 'Mask')
    await mask.getByRole('button', { name: 'Box' }).click()
    const boxed = await t.frame(33)
    // The facecam fills the top 30%. A box mask keeps its middle.
    assert.deepEqual(pixel(plain, 0.5, 0.15).map((v, i) => Math.abs(v - pixel(boxed, 0.5, 0.15)[i]!) < 3), [true, true, true], 'the middle changed')
    assert.ok(pixel(plain, 0.04, 0.02).some((v, i) => Math.abs(v - pixel(boxed, 0.04, 0.02)[i]!) > 20), 'the corner is still there')
    t.step('a box hides what is outside it')
    const dots = t.page.locator('.mask-area i')
    assert.equal(await dots.count(), 4)
    await drag(t, dots.first(), 30, 30)
    const moved = await t.frame(33)
    assert.ok(differs(boxed, moved), 'moving a corner changes nothing')
    await t.page.keyboard.press('ControlOrMeta+z')
    alike(await t.frame(33), boxed, 'undo', 50)
    // Clicking a side adds a point there.
    const area = (await t.page.locator('.mask-area').boundingBox())!
    await t.page.mouse.move(area.x + area.width / 2, area.y + area.height * 0.15)
    await t.page.mouse.down(); await t.page.mouse.move(area.x + area.width / 2, area.y + area.height * 0.4, { steps: 5 }); await t.page.mouse.up()
    assert.equal(await dots.count(), 5)
    await dots.nth(1).dblclick()
    assert.equal(await dots.count(), 4)
    t.step('move, add and remove points')
    await mask.getByLabel('Soft edge').fill('0.15')
    const soft = await t.frame(33)
    assert.ok(differs(boxed, soft))
    await mask.getByLabel('Hide the inside instead').click()
    assert.ok(differs(soft, await t.frame(33)))
    await mask.getByLabel('Hide the inside instead').click()
    await t.shot('shape')
    await mask.getByRole('button', { name: 'Draw' }).click()
    await t.page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.1)
    await t.page.mouse.down()
    for (let i = 1; i <= 40; i++) await t.page.mouse.move(area.x + area.width * (0.5 + 0.4 * Math.sin((i * Math.PI) / 20)), area.y + area.height * (0.5 - 0.4 * Math.cos((i * Math.PI) / 20)))
    await t.page.mouse.up()
    const drawn = await dots.count()
    assert.ok(drawn >= 5 && drawn <= 40, `${drawn} points`)
    await t.shot('drawn')
    t.step('draw by hand', `${drawn} points`)
    await t.same(await t.save(), [33, 120, 300])
    const kept = await t.frame(33)
    await reload(t)
    alike(await t.frame(33), kept, 'after a reload', 45)
    t.step('survives a reload')
  },

  async compound(t) {
    await t.short()
    await t.tab('Effects')
    await t.seek(200)
    await t.button('Glitch').click()
    await t.seek(100)
    await t.page.keyboard.press('Escape')
    await t.page.keyboard.press('x')
    const at = [50, 150, 205, 320]
    const before = []
    for (const f of at) before.push(await t.frame(f))
    const n = await t.total()
    const clips = t.page.locator('.lane .clip')
    const had = await clips.count()
    // Everything after the cut, together with the effect on it.
    await t.page.locator('.clip.gameplay').nth(1).click()
    await t.page.locator('.clip.effect').click({ modifiers: ['Shift'] })
    await menu(t, t.page.locator('.clip.effect'), 'Join into a compound clip')
    await still(t)
    assert.equal(await t.page.locator('.clip.compound').count(), 1)
    assert.equal(await clips.count(), had - 3)
    for (const [i, f] of at.entries()) alike(await t.frame(f), before[i]!, `frame ${f} joined`, 50)
    assert.equal(await t.total(), n)
    t.step('looks the same when joined', `${had} → ${await clips.count()} clips`)
    await t.shot('joined')
    const path = await t.save()
    await t.same(path, at)
    assert.ok(peak(path, 3.02, 3.08) > 0.2, 'the compound has no sound')
    t.step('is heard')
    // Cut it, close the space, and it still shows the right part of its contents.
    await t.seek(180)
    await t.page.keyboard.press('x')
    await t.page.locator('.clip.compound').first().click()
    await t.page.keyboard.press('Shift+Delete')
    await still(t)
    assert.equal(await t.total(), n - 80)
    alike(await t.frame(125), before[2]!, 'after cutting its start', 45)
    await reload(t)
    alike(await t.frame(125), before[2]!, 'after a reload', 45)
    t.step('cut, ripple and reload')
    await menu(t, t.page.locator('.clip.compound'), 'Take a compound clip apart')
    await still(t)
    assert.equal(await t.page.locator('.clip.compound').count(), 0)
    alike(await t.frame(125), before[2]!, 'taken apart', 45)
    t.step('take apart')
  },

  async slide(t) {
    await t.short()
    for (const f of [120, 240]) { await t.seek(f); await t.page.keyboard.press('Escape'); await t.page.keyboard.press('x') }
    const n = await t.total()
    const game = t.page.locator('.clip.gameplay')
    assert.equal(await game.count(), 3)
    const inside = await t.frame(180)
    const x = async (i: number) => { const b = (await game.nth(i).boundingBox())!; return [b.x, b.x + b.width] as const }
    const start = await x(1)
    const scale = (start[1] - start[0]) / 120
    await t.page.keyboard.press('u')
    await drag(t, game.nth(1), 40 * scale, 0, { x: 60, y: 30 })
    await still(t)
    const [a, b, c] = [await x(0), await x(1), await x(2)]
    const by = Math.round((b[0] - start[0]) / scale)
    assert.ok(Math.abs(by - 40) <= 8, `slid ${by} frames`)
    assert.ok(Math.abs(a[1] - b[0]) < 1.5 && Math.abs(b[1] - c[0]) < 1.5, 'the neighbours leave a gap')
    assert.equal(await t.total(), n)
    alike(await t.frame(180 + by), inside, 'the clip shows something else', 45)
    t.step('slides between its neighbours', `${by} frames`)
    await t.same(await t.save(), [110, 130, 250, 290])
    await t.page.keyboard.press('a')

    // Groups move together, but are cut one by one.
    await t.tab('Text')
    await t.seek(60)
    await t.page.locator('details').first().getByRole('button', { name: 'Text', exact: true }).click()
    await t.seek(200)
    await t.page.locator('details').first().getByRole('button', { name: '🔥' }).click()
    const texts = t.page.locator('.clip.text')
    assert.equal(await texts.count(), 2)
    await texts.first().click()
    await texts.last().click({ modifiers: ['Shift'] })
    await t.page.keyboard.press('ControlOrMeta+g')
    await t.page.keyboard.press('Escape')
    const were = [(await texts.first().boundingBox())!, (await texts.last().boundingBox())!].map((v) => v.x).sort((p, q) => p - q)
    await texts.first().click()
    assert.equal(await t.page.locator('.clip.text.selected').count(), 2, 'one click selects the whole group')
    await drag(t, texts.first(), 37, 0, { x: 20, y: 12 })
    await still(t)
    const are = [(await texts.first().boundingBox())!, (await texts.last().boundingBox())!].map((v) => v.x).sort((p, q) => p - q)
    assert.ok(Math.abs(are[0]! - were[0]! - (are[1]! - were[1]!)) < 1.5 && are[0]! - were[0]! > 20, `moved ${are.map((v, i) => (v - were[i]!).toFixed(0))}`)
    await t.page.keyboard.press('ControlOrMeta+Shift+g')
    await t.page.keyboard.press('Escape')
    await texts.first().click()
    assert.equal(await t.page.locator('.clip.text.selected').count(), 1)
    t.step('group and ungroup')
  },

  async canvas(t) {
    await t.short()
    await t.tab('Layout')
    await t.page.locator('details').first().getByRole('button', { name: 'Floating on backdrop' }).click()
    await t.seek(33)
    const cam = t.page.getByLabel('Facecam box')
    await cam.hover()
    const flat = await t.frame(33)
    const at = (await cam.boundingBox())!
    // A quarter turn: from above the middle to beside it.
    const knob = (await cam.locator('.rotate').boundingBox())!
    const [cx, cy, r] = [at.x + at.width / 2, at.y + at.height / 2, at.height / 2 + 24]
    await t.page.mouse.move(knob.x + 5.5, knob.y + 5.5)
    await t.page.mouse.down()
    for (let i = 1; i <= 9; i++) await t.page.mouse.move(cx + r * Math.sin((i * Math.PI) / 18), cy - r * Math.cos((i * Math.PI) / 18))
    await t.page.mouse.up()
    const angle = await cam.evaluate((el) => el.style.transform)
    assert.equal(angle, 'rotate(90deg)')
    const turned = await t.frame(33)
    assert.ok(differs(flat, turned))
    await t.shot('turned')
    t.step('turn the facecam by its handle', angle)
    await t.page.locator('.clip.facecam').click()
    const look = await section(t, 'Position and look')
    await look.locator('summary', { hasText: 'Stretch and anchor point' }).click()
    await look.getByLabel('Rotation', { exact: true }).fill('0')
    const box = (await cam.boundingBox())! // Measured again, because the inspector took some room.
    await look.getByLabel('Width', { exact: true }).fill('0.5')
    const narrow = (await cam.boundingBox())!
    assert.ok(Math.abs(narrow.width - box.width / 2) < 2 && Math.abs(narrow.height - box.height) < 2, `${narrow.width}×${narrow.height} from ${box.width}×${box.height}`)
    // Held at its left edge, it shrinks towards the left.
    await look.getByLabel('Anchor across').fill('0')
    const held = (await cam.boundingBox())!
    assert.ok(Math.abs(held.x - box.x) < 2 && Math.abs(held.width - narrow.width) < 1, `left edge at ${held.x}, was ${box.x}`)
    t.step('stretch around an anchor point')
    await look.getByLabel('Rotation', { exact: true }).fill('20')
    await t.same(await t.save(), [33, 200])
    await reload(t)
    await t.seek(33)
    assert.equal(await cam.evaluate((el) => el.style.transform), 'rotate(20deg)')
    t.step('survives a reload')

    await t.page.locator('.stage:has(> canvas)').click({ button: 'right', position: { x: 5, y: 300 } })
    await t.page.getByRole('menuitem', { name: 'Show safe areas' }).click()
    await t.page.getByLabel('Covered at the bottom').fill('0.3')
    const [safe, whole] = [(await t.page.locator('.safe .bottom').boundingBox())!, (await t.page.locator('.tools-box').boundingBox())!]
    assert.ok(Math.abs(safe.height / whole.height - 0.3) < 0.01)
    t.step('safe areas can be changed')
    await t.page.locator('.monitor.program').getByTitle('Full screen (Shift+F)').click()
    await t.page.waitForFunction(() => document.fullscreenElement?.classList.contains('program'))
    await t.page.waitForTimeout(300)
    const stage = (await t.page.locator('.stage > canvas').boundingBox())!
    assert.ok(stage.height > 800, `picture is ${stage.height} high`)
    await t.shot('fullscreen')
    await t.page.keyboard.press('Shift+F')
    await t.page.waitForFunction(() => !document.fullscreenElement)
    t.step('full screen')
  },

  async panels(t) {
    await t.short()
    const side = t.page.locator('.side')
    const width = async (l: Locator) => (await l.boundingBox())!.width
    assert.equal(await width(side), 270)
    await drag(t, t.page.getByLabel('Left panel edge'), 90, 0)
    assert.ok(Math.abs(await width(side) - 360) <= 1)
    await t.page.locator('.clip.gameplay').click()
    await drag(t, t.page.getByLabel('Inspector edge'), -60, 0)
    assert.ok(Math.abs(await width(t.page.locator('.inspector')) - 330) <= 1)
    await t.shot('wide')
    await reload(t)
    assert.ok(Math.abs(await width(side) - 360) <= 1, 'the width is forgotten')
    await t.page.getByLabel('Left panel edge').dblclick()
    assert.equal(await width(side), 270)
    t.step('side panels are resized and remembered')
    await t.page.locator('.clip.gameplay').click({ button: 'right', position: { x: 80, y: 20 } })
    await t.shot('menu')
    const m = (await t.page.getByRole('menu').boundingBox())!
    assert.ok(m.y >= 0 && m.y + m.height <= 950, 'the menu is cut off')
    await t.page.keyboard.press('ArrowDown')
    await t.page.keyboard.press('Escape')
    assert.equal(await t.page.getByRole('menu').count(), 0)
    assert.ok(await t.page.locator('.clip.selected').count() > 0, 'Escape also deselected')
    const clips = await t.page.locator('.clip').count()
    await menu(t, t.page.locator('.clip.gameplay'), 'Delete')
    assert.ok(await t.page.locator('.clip:not(.ghost)').count() < clips)
    t.step('clip menu')
    await t.page.keyboard.press('ControlOrMeta+z')

    // Sound that was unlinked, deleted and gone after a reload comes back.
    const old = await t.save('with-sound')
    const audio = t.page.locator('.clip.audio')
    await audio.click()
    await t.page.locator('.timeline .tools').getByRole('button', { name: 'Unlink' }).click()
    await t.page.keyboard.press('Escape')
    await audio.click()
    await t.page.keyboard.press('Delete')
    await still(t)
    await t.page.waitForFunction(() => !document.querySelector('.clip.audio'))
    await reload(t)
    assert.equal(await audio.count(), 0)
    await menu(t, t.page.locator('.clip.gameplay'), 'Put the original sound back')
    assert.equal(await audio.count(), 1)
    const again = await t.save('sound-back')
    for (const [a, b] of [[2.0, 2.08], [2.3, 2.6]] as const) assert.ok(Math.abs(peak(old, a, b) - peak(again, a, b)) < 0.03)
    assert.ok(peak(again, 2.0, 2.08) > 0.3)
    t.step('the original sound comes back after a reload')
    await t.tab('Effects')
    await t.button('Wiggle').hover()
    const shown = t.page.locator('.effect-preview canvas')
    await shown.waitFor()
    const look = () => shown.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data])
    const [one] = [await look()]
    assert.ok(one.some((v, i) => i % 4 < 3 && v > 40), 'the preview is black')
    let moved = false
    for (let i = 0; i < 10 && !moved; i++) { await t.page.waitForTimeout(90); const next = await look(); moved = next.some((v, k) => Math.abs(v - one[k]!) > 30) }
    assert.ok(moved, 'the preview does not move')
    await t.shot('preview')
    await t.page.mouse.move(900, 300)
    await shown.waitFor({ state: 'detached' })
    t.step('effects play when pointed at')
  },

  async crop(t) {
    await t.short()
    await t.button('Facecam crop').click()
    const shape = async () => { const v = []; for (const l of ['Width', 'Height']) v.push(Number(await t.page.locator('.monitor footer').getByLabel(l).inputValue())); return v[0]! / v[1]! }
    await t.page.getByLabel('Crop shape').selectOption('4:3')
    assert.ok(Math.abs(await shape() - 4 / 3) < 0.02, `${await shape()}`)
    for (const [handle, dx, dy] of [['ne', 60, -20], ['w', 30, 0], ['n', 0, -30]] as const) {
      const old = (await t.page.locator('.crop').boundingBox())!
      await drag(t, t.page.locator(`.crop i[data-mode=${handle}]`), dx, dy)
      const now = (await t.page.locator('.crop').boundingBox())!
      assert.ok(Math.abs(now.width - old.width) > 3, `${handle} does nothing`)
      assert.ok(Math.abs(await shape() - 4 / 3) < 0.02, `${handle}: ${await shape()}`)
    }
    const frame = (await t.page.locator('.cropper').boundingBox())!
    await t.page.mouse.move(frame.x + 20, frame.y + 20)
    await t.page.mouse.down(); await t.page.mouse.move(frame.x + 220, frame.y + 60, { steps: 5 }); await t.page.mouse.up()
    assert.ok(Math.abs(await shape() - 4 / 3) < 0.02, 'drawing ignores the shape')
    await t.page.getByLabel('Crop shape').selectOption('1:1')
    assert.ok(Math.abs(await shape() - 1) < 0.02)
    await t.page.getByLabel('Crop shape').selectOption('free')
    await drag(t, t.page.locator('.crop i[data-mode=e]'), 40, 0)
    assert.ok(Math.abs(await shape() - 1) > 0.05)
    await t.shot('editor')
    t.step('the crop keeps its shape')
  },

  async keyframes(t) {
    await t.short()
    await t.page.locator('.clip.facecam').click()
    await t.seek(0)
    const look = await section(t, 'Position and look')
    const key = look.getByTitle('Keyframe for scale at the playhead')
    await key.click()
    await t.seek(300)
    await look.getByLabel('Scale', { exact: true }).fill('2')
    const middle = await t.frame(150)
    const keys = await section(t, 'Keyframes')
    await keys.getByLabel('Way to the next keyframe').first().selectOption('bezier')
    const graph = keys.getByLabel('Graph of scale')
    assert.equal(await graph.locator('i').count(), 4, 'two points and two handles')
    await graph.scrollIntoViewIfNeeded()
    await drag(t, graph.locator('.handle').last(), 0, 45)
    await drag(t, graph.locator('.handle').first(), 60, 0)
    const bent = await t.frame(150)
    assert.ok(differs(middle, bent), 'the curve changes nothing')
    await t.shot('graph')
    t.step('bend a curve')
    const last = graph.locator('i:not(.handle)').last()
    const value = async () => Number(await keys.locator('.line .grow.clock').last().textContent())
    const old = await value()
    await drag(t, last, -20, 15)
    assert.ok(await value() < old && await keys.locator('button.clock').last().textContent() !== '5.01', `${old} → ${await value()}`)
    await t.page.keyboard.press('ControlOrMeta+z')
    assert.equal(await value(), old)
    t.step('move a point, and undo it once')
    await t.same(await t.save(), [0, 80, 150, 250, 300])
    await reload(t)
    alike(await t.frame(150), bent, 'after a reload', 45)
    t.step('survives a reload')
    // The same keyframes on another clip.
    await t.page.locator('.clip.facecam').click()
    await t.button('Copy keyframes').click()
    await t.page.locator('.clip.gameplay').click()
    const game = await t.frame(300)
    await t.button('Paste keyframes').click()
    assert.equal(await t.page.locator('.clip.gameplay .keymark').count(), 2)
    assert.ok(differs(game, await t.frame(300)))
    t.step('copy keyframes to another clip')
  },

  async words(t) {
    await t.short()
    await t.tab('Text')
    const srt = '1\n00:00:01,000 --> 00:00:02,000\none two three\n\n2\n00:00:03,000 --> 00:00:04,000\nfour five\n'
    await t.choose(() => t.button('Open SRT').click(), { name: 'x.srt', mimeType: 'text/plain', buffer: Buffer.from(srt) })
    await t.page.getByTitle('Change when each word is said').first().click()
    const word = t.page.locator('.word')
    assert.equal(await word.count(), 3)
    await word.nth(1).scrollIntoViewIfNeeded()
    const at = async (i: number) => (await word.nth(i).boundingBox())!
    const [a, b] = [await at(0), await at(1)]
    const before = await t.frame(88)
    // The first word ends earlier, and the second starts earlier.
    await drag(t, word.nth(0).locator('.end'), -a.width * 0.6, 0)
    assert.ok((await at(0)).width < a.width * 0.6, 'the end does not move')
    await drag(t, word.nth(1).locator('.start'), -a.width * 0.5, 0)
    const wide = await at(1)
    assert.ok(wide.x < b.x - 5 && Math.abs(wide.x + wide.width - b.x - b.width) < 1.5, 'the start does not move')
    await t.shot('words')
    await t.seek(76)
    const after = await canvasPixels(t.page)
    await reload(t)
    alike(await t.frame(76), after, 'after a reload', 45)
    assert.ok(before.length)
    t.step('drag when words are said')
    await t.same(await t.save(), [70, 76, 90, 110])
  },

  async copies(t) {
    await t.short()
    await t.page.locator('.clip.facecam').click()
    const original = [await t.frame(33), await t.frame(250)]
    await t.tab('Project')
    const open = async () => { const d = t.page.locator('aside details', { hasText: 'Light copies' }); if (await d.getAttribute('open') === null) await d.locator('summary').click() }
    await open()
    await t.page.locator('aside').getByLabel('Resolution').selectOption('360')
    await t.page.getByRole('button', { name: /Copy used parts/ }).click()
    await t.page.getByTitle('Delete this light copy').waitFor({ timeout: 60_000 })
    const size = await t.page.locator('.line', { has: t.page.getByTitle('Delete this light copy') }).textContent()
    const light = [await t.frame(33), await t.frame(250)]
    for (const i of [0, 1]) {
      const { psnr, shift } = compare(original[i]!, light[i]!)
      assert.ok(psnr > 18 && psnr < 45 && shift < 4, `copy ${psnr.toFixed(1)} dB, shift ${shift.toFixed(1)}`)
    }
    await t.shot('light')
    t.step('the preview uses the copy, at the same frames', size!)
    const path = await t.save()
    await t.page.getByLabel('Use light copies in the preview').click()
    alike(await t.frame(33), original[0]!, 'the original again', 50)
    await t.same(path, [33, 250])
    t.step('the export comes from the original')
    await t.page.getByLabel('Use light copies in the preview').click()
    assert.ok(await play(t, 0, 2000) > 90)
    await reload(t)
    await t.page.getByTitle('Delete this light copy').waitFor()
    assert.ok(compare(original[0]!, await t.frame(33)).psnr < 45, 'the copy is not used after a reload')
    await t.page.getByTitle('Delete this light copy').click()
    alike(await t.frame(33), original[0]!, 'after deleting', 50)
    const left = await t.page.evaluate(async () => { const names = []; for await (const n of (await navigator.storage.getDirectory() as any).keys()) names.push(n); return names.filter((n: string) => n.startsWith('light-')) })
    assert.deepEqual(left, [])
    t.step('kept after a reload, and deleted')
  },

  async scenes(t) {
    // A minute of one picture, with something else from 0:30 on.
    const path = join(work, 'scenes.mp4')
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x204080:s=1280x720:r=30:d=30', '-f', 'lavfi', '-i', 'color=c=0xd0b040:s=1280x720:r=30:d=30', '-f', 'lavfi', '-i', 'sine=f=300:d=60',
      '-filter_complex', '[0][1]concat=n=2[v]', '-map', '[v]', '-map', '2:a', '-g', '60', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', path])
    await t.choose(() => t.button('Import recording').click(), path)
    await t.page.locator('aside .item small').first().waitFor()
    assert.match((await t.page.locator('aside .item small').first().textContent())!, /MP4, H\.264/)
    await t.page.locator('summary', { hasText: 'Find moments' }).click()
    await t.page.getByLabel('Big changes in the picture').click()
    await t.button('Find moments').click()
    const row = t.page.locator('.line', { hasText: 'New scene' })
    await row.first().waitFor({ timeout: 30_000 })
    assert.match((await row.first().textContent())!, /00:00:(29|30|31)/)
    await t.shot('found')
    t.step('finds a new scene', (await row.first().textContent())!)
    await t.tab('Media'); await t.tab('Project')
    t.step('file type')
  },
}

await runParts(parts)
