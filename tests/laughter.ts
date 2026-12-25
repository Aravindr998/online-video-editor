/*
 * Looks for laughter in real Chrome. Windows only (it uses the system voice), and it downloads the sound model of
 * about 60 MB from huggingface.co. Usage: node tests/laughter.ts
 * Set LAUGH to a sound or video with real laughter to also check that it is recognised; without it, only that the
 * search runs to the end and that speech and beeps are not called laughter.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { ffmpeg, work } from './harness.ts'
import { runParts } from './session.ts'

const say = (name: string, ssml: string) => {
  const path = join(work, `${name}.wav`)
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${path}'); $s.SpeakSsml('<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">${ssml}</speak>'); $s.Dispose()`])
  return path
}
const real = process.env.LAUGH

await runParts({
  async laughter(t) {
    const talk = say('talk', 'The enemy was right behind me and I cannot believe we won this game.')
    const haha = say('haha', '<prosody rate="fast" pitch="high">ha ha ha ha ha ha ha! ha ha ha ha ha! hee hee hee ha ha ha!</prosody>')
    // A minute: talking at 0:10, a beep at 0:20, "ha ha ha" at 0:30, and real laughter at 0:45 if there is any.
    const path = join(work, 'laughter.mp4')
    const inputs = [talk, haha, ...(real ? [real] : [])]
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*700*t)*between(t,20,23)':s=48000", ...inputs.flatMap((i) => ['-i', i]),
      '-filter_complex', `${inputs.map((_, i) => `[${i + 2}:a]aresample=48000,pan=mono|c0=c0,atrim=0:5,asetpts=PTS-STARTPTS,adelay=${[10, 30, 45][i]}000:all=1[s${i}]`).join(';')};[1:a]${inputs.map((_, i) => `[s${i}]`).join('')}amix=inputs=${inputs.length + 1}:normalize=0:duration=first[a]`,
      '-map', '0:v', '-map', '[a]', '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-c:a', 'aac', path])
    await t.choose(() => t.button('Import recording').click(), path)
    await t.page.locator('aside .item small').first().waitFor()
    await t.page.locator('summary', { hasText: 'Find moments' }).click()
    await t.page.getByLabel('Laughter', { exact: true }).click()
    const began = performance.now()
    await t.button('Find moments').click()
    const task = t.page.locator('aside .task')
    await task.waitFor()
    const texts = new Set<string>()
    while (await task.count()) {
      texts.add((await task.textContent().catch(() => null)) ?? '')
      assert.ok(performance.now() - began < 240_000, `still "${[...texts].at(-1)}"`)
      await t.page.waitForTimeout(100)
    }
    await t.shot('found')
    assert.equal(await t.page.locator('.status.error').count(), 0, (await t.page.locator('.status.error').allTextContents()).join())
    t.step('runs to the end', `${((performance.now() - began) / 1000).toFixed(1)} s with the download; ${[...texts].join(' ')}`)
    const chances = await t.page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(name!); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
        for (const store of db.objectStoreNames) {
          const all = db.transaction(store).objectStore(store)
          const read = <T>(r: IDBRequest<T>) => new Promise<T>((resolve) => { r.onsuccess = () => resolve(r.result) })
          const key = (await read(all.getAllKeys())).find((k) => String(k).startsWith('laughter-'))
          if (key) { const blob = await read(all.get(key)); return [...new Float32Array(await (blob.blob ?? blob).arrayBuffer())] }
        }
      }
      return null
    })
    assert.ok(chances && chances.length === 60, 'the result is not kept')
    const at = (s: number) => chances[s]!
    t.step('how sure it is', `talking ${at(11).toFixed(3)}, beep ${at(21).toFixed(3)}, "ha ha ha" ${at(31).toFixed(3)}, ${real ? `real ${at(46).toFixed(3)}, ` : ''}silence ${at(1).toFixed(3)}`)
    assert.ok(chances.every((v) => v >= 0 && v <= 1) && new Set(chances).size > 2)
    assert.ok(at(11) < 0.3 && at(21) < 0.3 && at(1) === 0, 'talking, a beep or silence counts as laughter')
    if (real) assert.ok(at(46) >= 0.3, 'real laughter is not recognised')
    console.log('suggested:', (await t.page.locator('details .line', { has: t.page.getByTitle('Watch from here') }).allTextContents()).join(' | '))
    // Only the model may come from outside.
    const outside = t.problems.filter((p) => p.startsWith('External request: '))
    assert.ok(outside.length && outside.every((p) => /^External request: https:\/\/([a-z0-9.-]+\.hf\.co|huggingface\.co)\//.test(p)), outside.join('\n'))
    t.problems.splice(0, t.problems.length, ...t.problems.filter((p) => !outside.includes(p)))
    t.step('only huggingface.co was asked', `${outside.length} requests`)
  },
})
