/*
 * Transcribes computer-made speech in real Chrome. Windows only (it uses the system voice), and the first step
 * downloads the speech model from huggingface.co. Usage: node tests/speech.ts [0-2], where 1 is the smallest (205 MB)
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { ffmpeg, work } from './harness.ts'

const TEXT = 'Oh my god, did you see that? The enemy was right behind me. I cannot believe we won this game.'
const [wav, recording] = [join(work, 'speech.wav'), join(work, 'speech.mp4')]
execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${wav}'); $s.Speak('${TEXT}'); $s.Dispose()`])
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-i', wav, '-af', 'adelay=2000:all=1,apad', '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-c:a', 'aac', recording])

const server = await preview({ root: 'apps/web', preview: { port: 0 }, logLevel: 'error' })
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
page.setDefaultTimeout(15_000)
page.on('console', (m) => { if (m.type() === 'error') console.log('page:', m.text().slice(0, 500)) })
try {
  await page.addInitScript(() => { delete (window as any).showOpenFilePicker })
  await page.goto(server.resolvedUrls!.local[0]!)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import recording' }).click()
  await (await chooser).setFiles(recording)
  for (const [t, key] of [['1', 'i'], ['11', 'o']] as const) {
    await page.getByLabel('Go to time').fill(t)
    await page.getByLabel('Go to time').press('Enter')
    await page.waitForFunction((s) => Math.abs(document.querySelector('video')!.currentTime - s) < 0.04, Number(t))
    await page.keyboard.press(key)
  }
  await page.getByRole('button', { name: 'Add highlight' }).click()
  await page.getByTitle('Create Short from this highlight').click()
  await page.getByRole('tab', { name: 'Text' }).click()
  await page.getByLabel('Language').selectOption('en')
  await page.locator('aside').getByLabel('Quality').selectOption({ index: Number(process.argv[2] ?? 0) })
  const began = performance.now()
  await page.getByRole('button', { name: 'Make captions' }).click()
  const words = page.getByLabel(/^Caption at/)
  const until = Date.now() + 240_000
  while (!(await words.count()) || await page.locator('.task').count()) {
    if (await page.locator('.status.error').count()) throw new Error((await page.locator('.status.error').textContent())!)
    if (Date.now() > until) throw new Error(`Still "${await page.locator('.task').textContent()}"`)
    await page.waitForTimeout(500)
  }
  const cues = await words.evaluateAll((all) => all.map((i) => [i.getAttribute('aria-label'), (i as HTMLInputElement).value]))
  console.log(`${((performance.now() - began) / 1000).toFixed(1)} s with the download`, cues)
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, '').split(' ')
  const heard = new Set(plain(cues.map((c) => c[1]).join(' ')))
  const right = plain(TEXT).filter((w) => heard.has(w)).length / plain(TEXT).length
  assert.ok(right > 0.7, `only ${Math.round(right * 100)}% of the words are right`)
  // Speech starts 2 s into the recording, 1 s into the Short.
  const first = Number(cues[0]![0]!.match(/[\d.]+/)![0])
  assert.ok(Math.abs(first - 1.1) < 0.5, `first caption at ${first} s`)
  console.log(`ok  ${Math.round(right * 100)}% of the words, first at ${first} s`)
  await page.screenshot({ path: join(work, 'speech.png') })
} catch (error) {
  await page.screenshot({ path: join(work, 'speech.png') })
  console.error(error)
  process.exitCode = 1
} finally {
  console.log(join(work, 'speech.png'))
  await browser.close()
  await server.close()
}
