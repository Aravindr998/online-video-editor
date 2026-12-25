/*
 * Original sound effects, made from arithmetic. The editor no longer offers them: people use their own sounds.
 * They stay here because saved Shorts may contain them.
 * The noise is seeded: a sound is the same every time.
 */
export const SOUND_RATE = 48_000
const { sin, exp, PI, min, max } = Math

const noise = (seed: number) => {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2147483648 - 1
  }
}
/** Turns a pitch that changes over time into a wave without clicks. */
const sweep = (pitch: (t: number) => number, shape: (phase: number) => number = (p) => sin(p * 2 * PI)) => {
  let phase = 0
  return (t: number) => { phase += pitch(t) / SOUND_RATE; return shape(phase) }
}
const square = (p: number) => (p % 1 < 0.5 ? 1 : -1)
const saw = (p: number) => (p % 1) * 2 - 1
/** One-pole filter whose brightness changes over time. */
const lowpass = (source: () => number, cutoff: (t: number) => number) => {
  let y = 0
  return (t: number) => (y += (1 - exp((-2 * PI * cutoff(t)) / SOUND_RATE)) * (source() - y))
}

interface Sound { id: string; name: string; group: string; seconds: number; make(): (t: number) => number }
const sound = (id: string, name: string, group: string, seconds: number, make: Sound['make']): Sound => ({ id, name, group, seconds, make })

const notes = (list: [number, number, number][], shape: (p: number) => number, decay: number) => () => {
  const voices = list.map(([at, pitch]) => ({ at, wave: sweep(() => pitch, shape) }))
  return (t: number) => voices.reduce((sum, v, i) => (t < v.at ? sum : sum + v.wave(t) * exp(-(t - v.at) * decay) * list[i]![2]), 0)
}

export const SOUNDS: Sound[] = [
  sound('impact', 'Impact', 'Impact', 0.9, () => {
    const body = sweep((t) => 45 + 130 * exp(-t * 22)); const crack = lowpass(noise(1), (t) => 200 + 7000 * exp(-t * 40))
    return (t) => body(t) * exp(-t * 6) + crack(t) * exp(-t * 14) * 1.4
  }),
  sound('punch', 'Punch', 'Impact', 0.35, () => {
    const body = sweep((t) => 70 + 220 * exp(-t * 45)); const snap = lowpass(noise(2), () => 3500)
    return (t) => body(t) * exp(-t * 16) + snap(t) * exp(-t * 60) * 1.6
  }),
  sound('bass-drop', 'Bass drop', 'Bass drop', 2, () => {
    const body = sweep((t) => 32 + 95 * exp(-t * 2.2)); return (t) => Math.tanh(body(t) * 2.2) * min(1, t * 60) * exp(-t * 1.5)
  }),
  sound('whoosh', 'Whoosh', 'Whoosh', 0.6, () => {
    const air = lowpass(noise(3), (t) => 300 + 5200 * sin(min(1, t / 0.6) * PI) ** 2); return (t) => air(t) * sin(min(1, t / 0.6) * PI) ** 2 * 1.8
  }),
  sound('swish', 'Fast swish', 'Whoosh', 0.28, () => {
    const air = lowpass(noise(4), (t) => 1200 + 9000 * (t / 0.28)); return (t) => air(t) * sin(min(1, t / 0.28) * PI) * 1.3
  }),
  sound('pop', 'Pop', 'Pop', 0.14, () => { const wave = sweep((t) => 380 + 900 * min(1, t * 16)); return (t) => wave(t) * exp(-t * 34) * min(1, t * 900) }),
  sound('click', 'Click', 'Pop', 0.06, () => { const wave = sweep(() => 1900); return (t) => wave(t) * exp(-t * 130) }),
  sound('boing', 'Boing', 'Comedy', 0.8, () => {
    const wave = sweep((t) => 190 + 130 * sin(t * 48 * exp(-t * 0.8)) * exp(-t * 2.5) + 120 * t); return (t) => (wave(t) + 0.25 * sin(t * 2400)) * exp(-t * 4) * 0.9
  }),
  sound('fail', 'Fail horn', 'Comedy', 1.9, () => {
    const steps = [294, 277, 262, 247]; const wave = sweep((t) => { const i = min(3, Math.floor(t / 0.36)); return steps[i]! * (i === 3 ? 1 + 0.02 * sin(t * 36) - (t - 1.08) * 0.08 : 1) }, saw)
    const soft = lowpass(() => 0, () => 900); let y = 0
    return (t) => { soft(t); const i = min(3, Math.floor(t / 0.36)); const local = t - i * 0.36; y += 0.12 * (wave(t) - y); return y * min(1, local * 40) * (i === 3 ? exp(-local * 2.4) : max(0, 1 - max(0, local - 0.28) * 12)) * 1.1 }
  }),
  sound('crickets', 'Crickets', 'Comedy', 2.4, () => {
    const wave = sweep(() => 4300); return (t) => { const beat = t % 0.8; return wave(t) * (beat < 0.42 ? max(0, sin(beat * 2 * PI * 17)) ** 2 : 0) * 0.35 }
  }),
  sound('buzzer', 'Wrong buzzer', 'Comedy', 0.7, () => { const a = sweep(() => 138, square); const b = sweep(() => 146, square); return (t) => (a(t) + b(t)) * 0.3 * min(1, (0.7 - t) * 30) }),
  sound('riser', 'Riser', 'Suspense', 3, () => {
    const air = lowpass(noise(5), (t) => 200 + 5000 * (t / 3) ** 2); const tone = sweep((t) => 90 * 2 ** (t * 0.9), saw)
    return (t) => (air(t) * 1.4 + tone(t) * 0.18) * (t / 3) ** 2 * min(1, (3 - t) * 40)
  }),
  sound('heartbeat', 'Heartbeat', 'Suspense', 2, () => {
    const wave = sweep((t) => { const b = t % 1; const k = b < 0.28 ? b : b - 0.28; return 42 + 50 * exp(-k * 30) })
    return (t) => { const b = t % 1; const k = b < 0.28 ? b : b - 0.28; return wave(t) * exp(-k * 13) * (b < 0.28 ? 1 : 0.7) }
  }),
  sound('sting', 'Dark sting', 'Suspense', 1.8, notes([[0, 110, 0.35], [0, 116.5, 0.35], [0, 164.8, 0.25], [0, 233, 0.2]], saw, 2)),
  sound('glitch', 'Glitch', 'Glitch', 0.5, () => {
    const rnd = noise(6); let hold = 0; let left = 0; let gate = 1
    return (t) => { if (left-- <= 0) { left = 40 + Math.abs(rnd()) * 900; hold = 200 + Math.abs(rnd()) * 3000; gate = rnd() > -0.4 ? 1 : 0 } return square(t * hold) * gate * 0.4 * min(1, (0.5 - t) * 30) }
  }),
  sound('tape-stop', 'Tape stop', 'Transition', 0.8, () => { const wave = sweep((t) => 420 * max(0, 1 - t / 0.8) ** 1.6, saw); let y = 0; return (t) => (y += 0.25 * (wave(t) - y)) * min(1, (0.8 - t) * 20) * 0.8 }),
  sound('shutter', 'Camera shutter', 'Transition', 0.22, () => { const hiss = lowpass(noise(7), () => 6000); return (t) => hiss(t) * (exp(-t * 90) + (t > 0.09 ? exp(-(t - 0.09) * 70) : 0)) * 1.6 }),
  sound('ding', 'Ding', 'Notification', 1.2, notes([[0, 1318, 0.5], [0, 2637, 0.2], [0, 3951, 0.1]], (p) => sin(p * 2 * PI), 5)),
  sound('alert', 'Alert', 'Notification', 0.6, notes([[0, 880, 0.5], [0.12, 1175, 0.5]], (p) => sin(p * 2 * PI), 9)),
  sound('coin', 'Coin', 'Meme', 0.6, notes([[0, 988, 0.25], [0.08, 1319, 0.3]], square, 7)),
  sound('level-up', 'Level up', 'Meme', 0.9, notes([[0, 523, 0.25], [0.09, 659, 0.25], [0.18, 784, 0.25], [0.27, 1047, 0.3]], square, 6)),
  sound('air-horn', 'Air horn', 'Meme', 1, () => {
    const a = sweep((t) => 466 - 8 * t, saw); const b = sweep((t) => 554 - 8 * t, saw)
    return (t) => { const on = t < 0.12 || (t > 0.17 && t < 0.29) || t > 0.34; return Math.tanh((a(t) + b(t)) * 1.5) * (on ? 0.6 : 0) * min(1, (1 - t) * 12) }
  }),
]

export const getSound = (id: string) => SOUNDS.find((s) => s.id === id.replace(/^builtin:/, ''))
export const soundLengthUs = (id: string) => Math.round((getSound(id)?.seconds ?? 0) * 1e6)

/** Mono samples at 48 kHz, peaking just below full scale. */
export function renderSound(id: string): Float32Array<ArrayBuffer> {
  const found = getSound(id)
  if (!found) return new Float32Array(1)
  const samples = new Float32Array(Math.round(found.seconds * SOUND_RATE))
  const at = found.make()
  let peak = 1e-6
  for (let i = 0; i < samples.length; i++) {
    samples[i] = at(i / SOUND_RATE)
    peak = max(peak, Math.abs(samples[i]!))
  }
  // Fade the very end, so nothing stops with a click.
  const fade = min(samples.length, 480)
  for (let i = 0; i < samples.length; i++) samples[i]! *= (0.8 / peak) * min(1, (samples.length - 1 - i) / fade)
  return samples
}
