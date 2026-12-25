import { describe, expect, it } from 'vitest'
import {
  addCombo, addEffect, addLayoutChange, addSound, addText, allClips, applyLayout, applyShortsLayout, applyTemplate, audioClips, CAPTION_PRESETS, captionCues, changeVolume,
  clipEnd, clipGain, COMBOS, copyClips, createSequence, cutSourceRanges, deleteClips, divider, duplicateSequence, EFFECTS, evaluateFrame, findSilence, formatSubtitles,
  framesToUs, freezeFrame, getLayout, heightToVolume, keyed, LAYOUTS, linesToWords, makeTemplate, mergeWords, parseChat, parseCube, parseSubtitles, pasteClips, planSources, renderSound,
  runSeconds, setDivider, floatingFacecam, placeFacecam, resizeBox, setGameplayFade, setKey, setSpeed, slipClips, SOUNDS, soundLengthUs, splitClips, suggestHighlights, trimClip, updateClips, volumeToHeight, wordsToSource,
  type Asset, type Sequence, type Word,
} from './index.ts'

const asset: Asset = { id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080, fps: { num: 60, den: 1 }, durationUs: 3.6e9, videoCodec: 'avc', audioCodec: 'aac' }
const assets = { a: asset }
const crop = { x: 0, y: 0.7, w: 0.28, h: 0.3 }
/** Ten seconds from 100 s into the recording. */
const make = () => applyShortsLayout(createSequence({ id: 'h', assetId: 'a', name: 'Fail', inUs: 100e6, outUs: 110e6 }, asset), crop)
const style = CAPTION_PRESETS[0]!.settings.style
const at = (q: Sequence, frame: number, words?: Word[]) => evaluateFrame(q, assets, frame, planSources(q, words && { a: words }))
const sourceAt = (q: Sequence, frame: number) => {
  const plan = planSources(q)
  return runSeconds(plan.runs.find((r) => r.startFrame <= frame && r.endFrame > frame)!, frame, q)
}
const say = (...list: [string, number, number][]): Word[] => list.map(([text, a, b]) => ({ text, startUs: a * 1e6, endUs: b * 1e6 }))
const noOverlap = (q: Sequence) => q.tracks.forEach((t) => t.clips.forEach((c, i) => i && expect(c.startFrame).toBeGreaterThanOrEqual(clipEnd(t.clips[i - 1]!))))

describe('followers', () => {
  it('are cut with the footage under them and never block it', () => {
    let q = addText(make(), 100, 'inside', style, 'pop')
    q = updateClips(q, allClips(q).filter((c) => c.content).map((c) => c.id), (c) => ({ ...c, durationFrames: 50 }))
    q = addSound(q, 400, 'builtin:pop', soundLengthUs('pop'))
    q = addEffect(q, 180, 'zoom-slow') // 180–330, half of it in the part that goes.
    q = splitClips(splitClips(q, 60), 240)
    const middle = allClips(q).find((c) => c.role === 'gameplay' && c.startFrame === 60)!
    q = deleteClips(q, [middle.id], true)
    expect(q.durationFrames).toBe(420)
    const left = allClips(q).filter((c) => c.content)
    expect(left.map((c) => [c.content!.type, c.startFrame, c.durationFrames]).sort()).toEqual([['effect', 60, 90], ['sound', 220, 8]])
    noOverlap(q)
  })
  it('do not lengthen the Short or move footage when trimmed', () => {
    const q = addEffect(make(), 580, 'zoom-slow')
    expect(q.durationFrames).toBe(600)
    const id = allClips(q).find((c) => c.content)!.id
    const longer = trimClip(q, assets, id, 'end', 30, true)
    expect(allClips(longer).filter((c) => !c.content)).toEqual(allClips(q).filter((c) => !c.content))
  })
})

describe('speed', () => {
  const ids = (q: Sequence) => [allClips(q)[0]!.id]
  it('changes length, keeps layers on one source and shows the right footage', () => {
    let q = splitClips(make(), 300)
    q = setSpeed(q, ids(q), 0.5)
    expect(q.durationFrames).toBe(900)
    expect(planSources(q).runs).toHaveLength(2)
    expect(sourceAt(q, 300)).toBeCloseTo(102.5, 1)
    expect(sourceAt(q, 600)).toBeCloseTo(105, 1)
    q = setSpeed(q, ids(q), 2)
    expect(q.durationFrames).toBe(450)
    expect(sourceAt(q, 75)).toBeCloseTo(102.5, 1)
    noOverlap(q)
  })
  it('splits and trims in source time', () => {
    let q = make()
    q = setSpeed(q, ids(q), 2)
    q = splitClips(q, 100)
    expect(sourceAt(q, 100)).toBeCloseTo(100 + 200 / 60, 1)
    const right = allClips(q).find((c) => c.startFrame === 100)!
    const trimmed = trimClip(q, assets, right.id, 'start', 10, false)
    expect(sourceAt(trimmed, 110)).toBeCloseTo(100 + 220 / 60, 1)
  })
  it('freezes the picture while the sound continues', () => {
    const q = freezeFrame(make(), 120, 30)
    expect(q.durationFrames).toBe(600)
    expect(sourceAt(q, 121)).toBe(sourceAt(q, 149))
    expect(sourceAt(q, 150)).toBeCloseTo(102.5, 1)
    expect(audioClips(q).reduce((n, c) => n + c.durationFrames, 0)).toBe(600)
    expect(audioClips(q).every((c) => Math.abs(c.sourceInUs - 100e6 - framesToUs(c.startFrame, q.fps)) < 5)).toBe(true)
  })
  it('slips inside the recording', () => {
    const q = slipClips(make(), assets, ids(make()), 60)
    const r = make()
    expect(sourceAt(slipClips(r, assets, ids(r), 60), 0)).toBeCloseTo(101, 1)
    expect(q.durationFrames).toBe(600)
  })
})

it('pastes footage into its own space and effects on top', () => {
  let q = addEffect(make(), 30, 'hit')
  const effect = allClips(q).find((c) => c.content)!
  q = pasteClips(q, copyClips(q, [effect.id])!, 300)
  expect(allClips(q).filter((c) => c.content).map((c) => c.startFrame)).toEqual([30, 300])
  expect(q.durationFrames).toBe(600)
  const footage = allClips(q).find((c) => c.role === 'gameplay')!
  const twice = pasteClips(q, copyClips(q, [footage.id])!, 600)
  expect(twice.durationFrames).toBe(1200)
  expect(twice.tracks.filter((t) => t.kind === 'video')).toHaveLength(2)
  noOverlap(twice)
})

describe('layouts', () => {
  it('fills the canvas in every split layout and leaves the crop alone', () => {
    for (const layout of LAYOUTS) {
      const q = applyLayout(make(), layout)
      expect(allClips(q).find((c) => c.role === 'facecam')!.crop).toEqual(crop)
      const { layers } = at(q, 0)
      expect(layers.length).toBeGreaterThan(0)
      if (divider(q) && !divider(q)!.floating) expect(layers.reduce((sum, l) => sum + l.dst.h, 0)).toBe(1920)
    }
  })
  it('returns to the normal layout after a change', () => {
    const q = addLayoutChange(make(), 100, 'facecam-full', 100)
    const cam = (frame: number) => at(q, frame).layers.at(-1)!.dst
    expect(cam(99).h).toBe(576)
    expect(cam(150)).toEqual({ x: 0, y: 0, w: 1080, h: 1920 })
    expect(cam(103).h).toBeGreaterThan(576)
    expect(cam(103).h).toBeLessThan(1920)
    expect(cam(200).h).toBe(576)
  })
  it('moves the divider without a gap', () => {
    const q = setDivider(make(), 0.42)
    expect(at(q, 0).layers.reduce((sum, l) => sum + l.dst.h, 0)).toBe(1920)
    expect(divider(q)).toEqual({ y: 0.42, facecamOnTop: true })
  })
  it('lowers the gameplay onto a moving backdrop and fades only its inner edge', () => {
    const q = applyLayout(make(), getLayout('backdrop-card'))
    const scene = at(q, 60)
    expect(scene.backdrop!.seconds).toBeCloseTo(60 * q.fps.den / q.fps.num)
    const [game, cam] = scene.layers
    expect(game!.dst.y + game!.dst.h).toBeCloseTo(1920)
    expect(game!.fade!.map((n) => n > 0)).toEqual([false, true, false, false])
    expect(cam!.fade).toBeUndefined()
    expect(at(applyLayout(q, getLayout('backdrop-bottom')), 0).layers[0]!.fade!.map((n) => n > 0)).toEqual([false, false, false, true])
    const lower = setDivider(q, 0.4)
    expect(divider(lower)).toEqual({ y: 0.4, facecamOnTop: true, floating: true })
    expect(at(lower, 0).layers[1]!.dst).toEqual(cam!.dst)
    expect(at(setGameplayFade(q, 0), 0).layers[0]!.fade).toBeUndefined()
    expect(at(applyLayout(q, getLayout('top-30')), 0).backdrop).toBeUndefined()
  })
  it('a layout change brings its backdrop, without a hard edge on the way', () => {
    const q = addLayoutChange(make(), 100, 'backdrop-card', 100)
    expect([99, 100, 150, 199, 200].map((f) => !!at(q, f).backdrop)).toEqual([false, true, true, true, false])
    const fade = (f: number) => at(q, f).layers[0]!.fade?.[1] ?? 0
    expect(fade(101)).toBeGreaterThan(0)
    expect(fade(101)).toBeLessThan(fade(150))
    expect(fade(199)).toBeLessThan(fade(150))
  })
  it('resizes a floating facecam and keeps the opposite side in place', () => {
    const canvas = { width: 1080, height: 1920 }
    const box = { x: 0.2, y: 0.1, w: 0.4, h: 0.2 }
    const right = resizeBox(box, [1, 0], 108, 50, canvas)
    expect([right.x, right.y, right.w, right.h].map((n) => +n.toFixed(6))).toEqual([0.2, 0.1, 0.5, 0.2])
    const corner = resizeBox(box, [-1, -1], -100, -90, canvas)
    expect(corner.w / corner.h).toBeCloseTo(2)
    expect(corner.x + corner.w).toBeCloseTo(0.6)
    expect(corner.y + corner.h).toBeCloseTo(0.3)
    expect(corner.w).toBeGreaterThan(0.4)
    const turned = resizeBox(box, [1, 0], 0, 108, canvas, [1, 1], 90)
    expect([turned.w, turned.h].map((n) => +n.toFixed(6))).toEqual([0.5, 0.2])
    expect(resizeBox(box, [1, 1], 9999, 9999, canvas).w).toBeLessThan(1)
    expect(resizeBox(box, [1, 1], -9999, -9999, canvas).h).toBeGreaterThan(0)
  })
  it('places every facecam clip after a cut, but not during a layout change', () => {
    const q = addLayoutChange(splitClips(applyLayout(make(), getLayout('floating')), 300), 100, 'equal', 50)
    expect(floatingFacecam(q, 120)).toBeNull()
    expect(floatingFacecam(make(), 0)).toBeNull()
    const region = { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }
    const next = placeFacecam(q, floatingFacecam(q, 10)!, region)
    expect(allClips(next).filter((c) => c.role === 'facecam').map((c) => c.region)).toEqual([region, region])
  })
  it('templates carry the look to another Short', () => {
    const styled = { ...applyLayout(make(), getLayout('circle')), captions: CAPTION_PRESETS[1]!.settings }
    const template = makeTemplate(styled, 'Mine')
    const next = applyTemplate(createSequence({ id: 'i', assetId: 'a', name: 'Two', inUs: 5e6, outUs: 9e6 }, asset), template)
    expect(at(next, 0).layers).toEqual(at(styled, 0).layers.map((l) => ({ ...l, source: planSources(next).runs[0]!.id })))
    expect(next.captions).toEqual(styled.captions)
  })
})

describe('effects', () => {
  it('all change the picture, end cleanly and are the same every time', () => {
    for (const effect of EFFECTS) {
      const q = addEffect(make(), 60, effect.id)
      const clip = allClips(q).find((c) => c.content)!
      const plain = at(make(), 0)
      const changed = Array.from({ length: clip.durationFrames }, (_, i) => at(q, clip.startFrame + i))
      expect(changed.some((s) => s.passes.length || JSON.stringify(s.layers[1]?.dst) !== JSON.stringify(plain.layers[1]!.dst) || JSON.stringify(s.layers[1]?.src) !== JSON.stringify(plain.layers[1]!.src)
        || JSON.stringify(s.layers[0]?.src) !== JSON.stringify(plain.layers[0]!.src) || s.layers.some((l) => l.color || l.rotation)), effect.id).toBe(true)
      expect(JSON.stringify(changed)).not.toMatch(/null|NaN/)
      expect(at(q, clip.startFrame + 5)).toEqual(at(q, clip.startFrame + 5))
      if (clipEnd(clip) < 600) expect(at(q, clipEnd(clip)).passes).toEqual([])
    }
  })
  it('stay on the layer they are for', () => {
    const q = applyLayout(make(), getLayout('circle'))
    const [game, cam] = [at(addEffect(q, 60, 'glitch', 'gameplay'), 65), at(addEffect(q, 60, 'glitch', 'facecam'), 65)]
    // The facecam floats in front, so it is drawn after the gameplay's effect.
    expect(game.layers).toHaveLength(2)
    expect(game.passes.map((p) => [p.after, p.radius])).toEqual([[1, 0]])
    expect(cam.passes[0]!.after).toBe(2)
    expect(cam.passes[0]!.area).toEqual(cam.layers[1]!.dst)
    expect(cam.passes[0]!.radius).toBeCloseTo(cam.layers[1]!.radius!)
    // A hidden facecam has nothing to change.
    expect(at(addEffect(applyLayout(make(), getLayout('gameplay-full')), 60, 'glitch', 'facecam'), 65).passes).toEqual([])
    const both = at(addEffect(q, 60, 'wiggle', 'all'), 65)
    expect(both.layers.every((l) => l.rotation)).toBe(true)
    for (const c of allClips(addCombo(make(), 60, COMBOS[1]!, 'facecam'))) if (c.content?.type === 'effect') expect(c.content.target).toBe('facecam')
  })
  it('combos fit on tracks without overlapping, and add no sound', () => {
    for (const combo of COMBOS) {
      const q = addCombo(addCombo(make(), 60, combo), 90, combo)
      noOverlap(q)
      expect(q.durationFrames).toBe(600)
      expect(allClips(q).filter((c) => c.content?.type === 'sound')).toEqual([])
    }
  })
})

it('keyframes stay on the same moment through splits and trims', () => {
  let q = make()
  const id = allClips(q)[0]!.id
  q = updateClips(q, [id], (c) => setKey(setKey(c, 'zoom', 0, 1), 'zoom', 200, 2))
  const value = (s: Sequence, frame: number) => {
    const c = allClips(s).find((k) => k.role === 'gameplay' && k.startFrame <= frame && clipEnd(k) > frame)!
    return keyed(c, 'zoom', frame - c.startFrame, 1)
  }
  const before = value(q, 130)
  expect(before).toBeGreaterThan(1)
  expect(value(splitClips(q, 100), 130)).toBeCloseTo(before)
  expect(value(trimClip(q, assets, id, 'start', 50, false), 130)).toBeCloseTo(before)
})

describe('captions', () => {
  const words = say(['one', 100.5, 100.8], ['two', 100.9, 101.2], ['three.', 101.3, 101.6], ['four', 104, 104.4], ['five', 108, 108.4])
  it('follow cuts and speed changes', () => {
    let q = make()
    expect(captionCues(q, { a: words }, 2).map((c) => c.words.map((w) => w.text))).toEqual([['one', 'two'], ['three.'], ['four'], ['five']])
    q = splitClips(splitClips(q, 120), 420)
    q = deleteClips(q, [allClips(q).find((c) => c.startFrame === 120)!.id], true)
    const cues = captionCues(q, { a: words }, 4)
    expect(cues.map((c) => c.words[0]!.text)).toEqual(['one', 'five'])
    expect(cues[1]!.startFrame).toBe(180)
  })
  it('are drawn over everything, one word lit at a time', () => {
    const q = { ...make(), captions: CAPTION_PRESETS[1]!.settings }
    expect(at(q, 60, words).overlays[0]!.text!.words.map((w) => w.state)).toEqual(['spoken', 'current', 'normal'])
    expect(at(q, 200, words).overlays).toEqual([])
  })
  it('read and write subtitles, following the footage', () => {
    const lines = parseSubtitles('1\r\n00:00:01,000 --> 00:00:02,000\r\nഎന്താ ഇത്\r\n\r\n2\r\n00:00:03,500 --> 00:00:04,000\r\n<i>no way</i>\r\n')
    expect(lines).toEqual([{ startUs: 1e6, endUs: 2e6, text: 'എന്താ ഇത്' }, { startUs: 3.5e6, endUs: 4e6, text: 'no way' }])
    const source = wordsToSource(make(), linesToWords(lines)).a!
    expect(source[0]).toMatchObject({ text: 'എന്താ', startUs: 101e6, br: true })
    expect(formatSubtitles(captionCues(make(), { a: source }, 6), make(), 'srt')).toContain('00:00:01,000 --> 00:00:02,350\nഎന്താ ഇത്')
  })
  it('replace only the part that was transcribed again', () => {
    expect(mergeWords(words, say(['new', 104, 104.5]), 103e6, 105e6).map((w) => w.text)).toEqual(['one', 'two', 'three.', 'new', 'five'])
  })
})

describe('finding moments', () => {
  const levels = new Float32Array(36000).map((_, i) => 0.05 + 0.01 * Math.sin(i))
  levels.fill(0.6, 12000, 12015)
  it('finds a scream, a chat spike and a keyword', () => {
    const chat = Array.from({ length: 200 }, (_, i) => i * 18e6).concat(Array.from({ length: 40 }, (_, i) => 2405e6 + i * 5e4))
    const found = suggestHighlights({ levels, chat, words: say(['clutch', 3000, 3001]), keywords: ['Clutch'], durationUs: 3600e6, count: 3, before: 15, after: 10 })
    expect(found.map((f) => [Math.round(f.peakUs / 1e7) * 10, f.reasons[0]])).toEqual([[1200, 'loud'], [2400, 'chat'], [3000, 'keyword']])
  })
  it('reads chat files', () => {
    expect(parseChat('{"replayChatItemAction":{},"videoOffsetTimeMsec":"61000"}\n1:02:03 someone: lol\n[0:05] hi')).toEqual([5e6, 61e6, 3723e6])
  })
  it('cuts silence but keeps the layers together', () => {
    const part = new Float32Array(1200).fill(0.2)
    part.fill(0.001, 1030, 1060)
    const quiet = findSilence(part, 100e6, 110e6)
    expect(quiet).toHaveLength(1)
    const q = cutSourceRanges(make(), 'a', quiet)
    expect(q.durationFrames).toBeLessThan(450)
    expect(planSources(q).runs).toHaveLength(2)
    noOverlap(q)
  })
})

it('built-in sounds are audible, finite and end quietly', () => {
  for (const { id } of SOUNDS) {
    const wave = renderSound(id)
    const peak = wave.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak, id).toBeGreaterThan(0.5)
    expect(peak, id).toBeLessThanOrEqual(0.81)
    expect(wave.every(Number.isFinite), id).toBe(true)
    expect(Math.abs(wave.at(-1)!), id).toBeLessThan(0.01)
  }
})
it('fades and reads colour tables', () => {
  const clip = { ...allClips(make())[0]!, fadeInFrames: 10, fadeOutFrames: 20, volume: 0.5 }
  expect([clipGain(clip, 0), clipGain(clip, 5), clipGain(clip, 100), clipGain(clip, 590)]).toEqual([0, 0.25, 0.5, 0.25])
  expect(parseCube('LUT_3D_SIZE 2\n' + '0 0 0\n1 1 1\n'.repeat(4)).data.length).toBe(32)
  expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0')).toThrow(/damaged/)
})
it('changes volume with the line on the timeline', () => {
  expect(volumeToHeight(1)).toBeCloseTo(0.7)
  expect([heightToVolume(0), heightToVolume(0.7), heightToVolume(-1)]).toEqual([0, 1, 0])
  for (const v of [0.1, 0.5, 2, 4]) expect(Math.abs(heightToVolume(volumeToHeight(v)) / v - 1)).toBeLessThan(0.006)
  const q = splitClips(make(), 300)
  const sound = (s: Sequence) => s.tracks.find((t) => t.kind === 'audio')!.clips
  const ids = allClips(q).map((c) => c.id)
  const [a, b] = sound(q)
  const mixed = updateClips(q, [b!.id], (c) => setKey(setKey(c, 'volume', 0, 0.2), 'volume', 50, 1))
  const half = changeVolume(mixed, ids, 1, 0.5)
  expect(sound(half)[0]!.volume).toBe(0.5)
  expect(sound(half)[1]!.keys!.volume!.map((k) => k.value)).toEqual([0.1, 0.5])
  expect(half.tracks.filter((t) => t.kind !== 'audio').flatMap((t) => t.clips).some((c) => c.volume !== undefined)).toBe(false)
  const silent = changeVolume(q, [a!.id], 1, 0)
  expect(sound(changeVolume(silent, ids, 0, 0.5)).map((c) => c.volume)).toEqual([0.5, 1])
  const locked = { ...q, tracks: q.tracks.map((t) => ({ ...t, locked: true })) }
  expect(sound(changeVolume(locked, ids, 1, 2))).toEqual(sound(q))
})
it('copies a Short without sharing clips', () => {
  const q = make()
  const copy = duplicateSequence(q)
  const ids = new Set(allClips(q).flatMap((c) => [c.id, c.linkId]))
  expect(allClips(copy).some((c) => ids.has(c.id) || ids.has(c.linkId))).toBe(false)
})
