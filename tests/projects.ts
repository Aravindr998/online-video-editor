/*
 * Saving in real Chrome: autosave, reopening, reconnecting recordings, several projects, two tabs.
 * Usage: node tests/projects.ts   (E2E_URL works as in e2e.ts)
 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { preview } from 'vite'
import { makeRecording, work } from './harness.ts'

const recording = makeRecording()
const renamed = join(work, 'renamed copy.mp4')
copyFileSync(recording, renamed)
// Same size, different content: only the fingerprint can tell.
mkdirSync(join(work, 'other'), { recursive: true })
const impostor = join(work, 'other', 'recording.mp4')
const bytes = readFileSync(recording)
bytes.fill(7, Math.floor(bytes.length / 2), Math.floor(bytes.length / 2) + 100)
writeFileSync(impostor, bytes)

const server = process.env.E2E_URL ? null : await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
const origin = server?.resolvedUrls!.local[0]! ?? new URL(process.env.E2E_URL!).href
const browser = await chromium.launch({ channel: 'chrome' })
const problems: string[] = []
const step = (name: string) => console.log(`ok  ${name}`)

async function start(stub: () => void) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript(stub)
  context.on('page', (p) => {
    p.setDefaultTimeout(8000)
    p.on('pageerror', (e) => problems.push(String(e)))
    p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  })
  const page = await context.newPage()
  await page.goto(origin)
  return { context, page }
}
async function choose(page: Page, button: string, path: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: button }).first().click()
  await (await chooser).setFiles(path)
}
async function makeShort(page: Page) {
  for (const [time, key] of [['5', 'i'], ['9', 'o']] as const) {
    await page.getByLabel('Go to time').fill(time)
    await page.getByLabel('Go to time').press('Enter')
    await page.keyboard.press(key)
  }
  await page.getByRole('button', { name: 'Add highlight' }).click()
  await page.getByLabel('Highlight name').fill('Big fail')
  await page.getByTitle('Create Short from this highlight').click()
  await page.getByRole('button', { name: 'Create Shorts Layout' }).click()
  await page.getByLabel('Width').fill('500')
  await page.getByRole('button', { name: 'Done' }).click()
}
const saved = (page: Page) => page.getByText('Saved on this device').waitFor()
/** A coarse picture of the program monitor at a given frame. */
async function look(page: Page, frame: number) {
  await page.getByLabel('Short position').fill(String(frame))
  await page.waitForTimeout(300)
  await page.locator('.stage > canvas[data-settled=true]').waitFor()
  await page.waitForTimeout(200)
  return page.evaluate(() => {
    const small = new OffscreenCanvas(54, 96).getContext('2d')!
    small.drawImage(document.querySelector<HTMLCanvasElement>('.stage > canvas')!, 0, 0, 54, 96)
    return [...small.getImageData(0, 0, 54, 96).data]
  })
}
const difference = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length

let current: Page | undefined
try {
  // Browsers without the file system API: the file must be chosen again.
  const { context, page } = await start(() => { delete (window as any).showOpenFilePicker })
  current = page
  await choose(page, 'Import recording', recording)
  await page.getByLabel('Go to time').waitFor()
  await makeShort(page)
  await page.getByLabel('Project name').fill('Friday stream')
  await saved(page)
  const before = await look(page, 100)
  assert.ok(before.some((v, i) => i % 4 < 3 && v > 100), 'the program monitor is blank')

  await page.reload()
  assert.equal(await page.getByLabel('Project name').inputValue(), 'Friday stream')
  assert.equal(await page.getByLabel('Highlight name').inputValue(), 'Big fail')
  assert.ok(await page.getByRole('button', { name: 'Export' }).isDisabled(), 'export needs the recording')
  await page.screenshot({ path: join(work, 'reconnect.png') })
  step('reload restores the project')

  await choose(page, 'Reconnect', impostor)
  await page.getByText('is a different recording').waitFor()
  step('a different file is refused, even with the same name and size')
  await choose(page, 'Reconnect', renamed)
  await page.getByLabel('Go to time').waitFor()
  assert.ok(difference(before, await look(page, 100)) < 1, 'the Short looks different after reopening')
  await page.getByRole('button', { name: 'Facecam crop' }).click()
  assert.equal(await page.getByLabel('Width').inputValue(), '500')
  await page.getByRole('button', { name: 'Done' }).click()
  step('a renamed copy reconnects and the Short looks the same')

  // The last edit before an immediate reload must survive or be warned about.
  await page.getByLabel('Highlight name').fill('Changed')
  await page.keyboard.press('ControlOrMeta+s')
  await saved(page)
  await page.reload()
  assert.equal(await page.getByLabel('Highlight name').inputValue(), 'Changed')
  step('Ctrl/Cmd+S saves at once')

  const second = await context.newPage()
  await second.goto(origin)
  await second.getByText('open in another tab').waitFor()
  assert.equal(await second.getByLabel('Project name').inputValue(), 'Untitled project')
  await second.close()
  step('a second tab cannot open the same project')

  await page.getByRole('button', { name: 'Projects' }).click()
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByText('Import a recording to begin').waitFor()
  assert.equal(await page.getByLabel('Highlight name').count(), 0)
  await page.getByLabel('Project name').fill('Saturday stream')
  await saved(page)
  await page.getByRole('button', { name: 'Projects' }).click()
  await page.locator('.project').nth(1).waitFor()
  await page.screenshot({ path: join(work, 'projects.png') })
  await page.getByRole('button', { name: /^Friday stream/ }).click()
  await page.getByLabel('Highlight name').waitFor()
  step('new project and switching back')

  page.once('dialog', (d) => d.dismiss())
  await page.getByRole('button', { name: 'Projects' }).click()
  await page.getByTitle('Delete Saturday stream').click()
  assert.equal(await page.locator('.project').count(), 2)
  page.once('dialog', (d) => d.accept())
  await page.getByTitle('Delete Saturday stream').click()
  await page.waitForFunction(() => document.querySelectorAll('.project').length === 1)
  step('deleting asks first and removes only that project')

  // Storage that fails must be reported, not ignored.
  await page.getByTitle('Close', { exact: true }).click()
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError') } })
  await page.getByLabel('Project name').fill('Lost?')
  await page.getByText('Not saved').waitFor()
  step('a failed save is shown')
  problems.length = 0 // The failure above is logged on purpose.

  // With the file system API the recording reconnects by itself while permission lasts.
  // The file dialog can't be automated, so a file in browser storage stands in for one on disk.
  const other = await start(() => {
    ;(window as any).showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('stream.mp4')]
  })
  current = other.page
  await other.page.evaluate(() => {
    const input = Object.assign(document.createElement('input'), { type: 'file', id: 'seed' })
    document.body.append(input)
  })
  await other.page.locator('#seed').setInputFiles(recording)
  await other.page.evaluate(async () => {
    const file = document.querySelector<HTMLInputElement>('#seed')!.files![0]!
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('stream.mp4', { create: true })
    await file.stream().pipeTo(await handle.createWritable())
  })
  await other.page.getByRole('button', { name: 'Import recording' }).click()
  await other.page.getByLabel('Go to time').waitFor()
  await makeShort(other.page)
  await saved(other.page)
  await other.page.reload()
  await other.page.getByLabel('Go to time').waitFor()
  assert.ok((await look(other.page, 100)).some((v, i) => i % 4 < 3 && v > 100), 'the Short is blank')
  step('a remembered recording reconnects on reload without asking')

  await other.page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('stream.mp4'))
  await other.page.reload()
  await other.page.getByRole('button', { name: 'Reconnect' }).first().click()
  await other.page.getByText('was moved, renamed or changed').waitFor()
  step('a missing recording is explained')

  assert.deepEqual(problems, [])
  step('no page errors')
  console.log(`\nScreenshots in ${work}`)
} catch (error) {
  await current?.screenshot({ path: join(work, 'failure.png') }).catch(() => {})
  console.error(problems.join('\n'), `\nSee ${join(work, 'failure.png')}`)
  console.error(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await server?.close()
}
