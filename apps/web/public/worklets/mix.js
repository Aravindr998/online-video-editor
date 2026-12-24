/* Audio processing the browser has no node for. Runs the same live and when exporting. */

/** Lowers input 0 while input 1 is loud. */
class Duck extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.o = processorOptions
    this.gain = 1
    this.level = 0
    this.held = 0
  }
  process([signal, key], [output]) {
    const { threshold, amount, attack, hold, release } = this.o
    const low = 10 ** (-amount / 20)
    const limit = 10 ** (threshold / 20)
    const frames = output[0].length
    const step = (ms) => 1 - Math.exp(-1 / ((Math.max(1, ms) / 1000) * sampleRate))
    const [down, up, fall] = [step(attack / 3), step(release / 3), step(30)]
    for (let i = 0; i < frames; i++) {
      let now = 0
      for (const channel of key) now = Math.max(now, Math.abs(channel[i]))
      this.level = now > this.level ? now : this.level + (now - this.level) * fall
      if (this.level > limit) this.held = (hold / 1000) * sampleRate
      else if (this.held > 0) this.held--
      const target = this.held > 0 || this.level > limit ? low : 1
      this.gain += (target - this.gain) * (target < this.gain ? down : up)
      for (let c = 0; c < output.length; c++) output[c][i] = (signal[c] ?? signal[0])?.[i] * this.gain || 0
    }
    return true
  }
}

const SIZE = 1024
const HOP = 256

function fft(re, im, inverse) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / length
    const [wr, wi] = [Math.cos(angle), Math.sin(angle)]
    for (let i = 0; i < n; i += length) {
      let [cr, ci] = [1, 0]
      for (let k = 0; k < length / 2; k++) {
        const [a, b] = [i + k, i + k + length / 2]
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
        ;[cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr]
      }
    }
  }
}

/** Removes steady noise such as fans: learns the quietest level of each frequency and subtracts it. */
class Denoise extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.strength = processorOptions.strength
    this.window = Float32Array.from({ length: SIZE }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / SIZE))
    this.channels = [0, 1].map(() => ({
      input: new Float32Array(SIZE), output: new Float32Array(SIZE), ready: new Float32Array(HOP),
      noise: new Float32Array(SIZE / 2 + 1).fill(-1), level: new Float32Array(SIZE / 2 + 1), gain: new Float32Array(SIZE / 2 + 1).fill(1),
    }))
    this.at = 0
    this.re = new Float32Array(SIZE)
    this.im = new Float32Array(SIZE)
  }
  process([input], [output]) {
    const frames = output[0].length
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < output.length; c++) {
        const s = this.channels[c]
        s.input[SIZE - HOP + this.at] = (input[c] ?? input[0])?.[i] ?? 0
        output[c][i] = s.ready[this.at]
      }
      if (++this.at === HOP) {
        this.at = 0
        for (let c = 0; c < output.length; c++) this.frame(this.channels[c])
      }
    }
    return true
  }
  frame(s) {
    const { re, im, window } = this
    for (let i = 0; i < SIZE; i++) { re[i] = s.input[i] * window[i]; im[i] = 0 }
    // Before the sound starts there is nothing to learn from.
    let started = false
    for (let i = 0; i < HOP && !started; i++) started = Math.abs(s.input[i]) > 1e-6
    s.input.copyWithin(0, HOP)
    fft(re, im, false)
    const floor = 1 - 0.95 * this.strength
    for (let k = 0; k <= SIZE / 2; k++) {
      const size = Math.hypot(re[k], im[k])
      if (started) {
        // Averaged first: noise jumps around, and its quietest moments say little about its level.
        if (s.noise[k] < 0) s.noise[k] = s.level[k] = size
        s.level[k] += (size - s.level[k]) * 0.08
        // Falls quickly to a quieter level, rises slowly, so speech isn't learned as noise.
        s.noise[k] += (s.level[k] - s.noise[k]) * (s.level[k] < s.noise[k] ? 0.1 : 0.0008)
      }
      const wanted = Math.max(floor, 1 - (Math.max(0, s.noise[k]) * 2.2 * this.strength) / (size + 1e-9))
      s.gain[k] += (wanted - s.gain[k]) * (wanted > s.gain[k] ? 0.6 : 0.25)
      re[k] *= s.gain[k]; im[k] *= s.gain[k]
      if (k > 0 && k < SIZE / 2) { re[SIZE - k] *= s.gain[k]; im[SIZE - k] *= s.gain[k] }
    }
    fft(re, im, true)
    // Four overlapping squared-sine windows add up to 2.
    for (let i = 0; i < SIZE; i++) s.output[i] += (re[i] * window[i]) / SIZE / 2
    s.ready.set(s.output.subarray(0, HOP))
    s.output.copyWithin(0, HOP)
    s.output.fill(0, SIZE - HOP)
  }
}

registerProcessor('duck', Duck)
registerProcessor('denoise', Denoise)
