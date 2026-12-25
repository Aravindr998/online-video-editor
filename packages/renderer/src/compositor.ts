import type { BackdropFrame, Layer, Lut, Pass, Rect, Scene } from '@editor/core'
import { BACKDROP_FRAGMENT, LAYER_FRAGMENT, LAYER_VERTEX, PASS_FRAGMENT, PASS_VERTEX } from './shaders.ts'
import { drawText, textKey } from './text.ts'

type Uniforms = Record<string, WebGLUniformLocation | null>
interface Program { program: WebGLProgram; at: Uniforms }
interface Texture { texture: WebGLTexture; width: number; height: number; mips: boolean }
interface AnimatedImage { frames: Texture[]; /** Seconds at which each frame ends. */ ends: number[] }

const MAX_TEXTS = 60
const BLENDS = { normal: ['ONE', 'ONE_MINUS_SRC_ALPHA'], add: ['ONE', 'ONE'], screen: ['ONE', 'ONE_MINUS_SRC_COLOR'], multiply: ['DST_COLOR', 'ONE_MINUS_SRC_ALPHA'] } as const

/** Draws scenes onto a canvas. Preview shows that canvas; export encodes it. */
export class Compositor {
  #gl: WebGL2RenderingContext
  #layer: Program
  #pass: Program
  /** Made when first needed. */
  #backdrop: Program | null = null
  #sources = new Map<string, Texture>()
  #images = new Map<string, AnimatedImage>()
  #luts = new Map<string, { texture: WebGLTexture; size: number }>()
  #texts = new Map<string, Texture>()
  #noLut: WebGLTexture
  /** Two off-screen pictures that passes read from and write to in turn. */
  #targets: { texture: WebGLTexture; buffer: WebGLFramebuffer; width: number; height: number }[] = []

  constructor(canvas: OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false })
    if (!gl) throw new Error('WebGL2 is not available in this browser')
    this.#gl = gl
    this.#layer = link(gl, LAYER_VERTEX, LAYER_FRAGMENT)
    this.#pass = link(gl, PASS_VERTEX, PASS_FRAGMENT)
    gl.bindVertexArray(gl.createVertexArray())
    this.#noLut = this.#makeLut(2, new Uint8Array(32))
    gl.useProgram(this.#layer.program)
    gl.uniform1i(this.#layer.at.lut!, 1)
  }

  /**
   * Stores a run's current frame. Layers from the same run share it, which keeps them in sync.
   * `original` is the size of the recording when the frame comes from a light copy, so blur looks the same.
   */
  setSource(run: string, frame: VideoFrame, original?: { width: number; height: number }) {
    const old = this.#sources.get(run)
    const texture = old?.texture ?? this.#makeTexture()
    this.#upload(texture, frame, false)
    this.#sources.set(run, { texture, width: original?.width ?? frame.displayWidth, height: original?.height ?? frame.displayHeight, mips: false })
  }

  /** Frees the textures of every run not listed. */
  keepSources(runs: Set<string>) {
    for (const [run, { texture }] of this.#sources) {
      if (runs.has(run)) continue
      this.#gl.deleteTexture(texture)
      this.#sources.delete(run)
    }
  }

  hasImage(id: string) { return this.#images.has(id) }
  setImage(id: string, frames: { image: ImageBitmap | VideoFrame; seconds: number }[]) {
    let end = 0
    this.#images.set(id, {
      frames: frames.map(({ image }) => {
        const texture = this.#makeTexture()
        this.#upload(texture, image, true)
        this.#gl.generateMipmap(this.#gl.TEXTURE_2D)
        this.#gl.texParameteri(this.#gl.TEXTURE_2D, this.#gl.TEXTURE_MIN_FILTER, this.#gl.LINEAR_MIPMAP_LINEAR)
        const [width, height] = 'displayWidth' in image ? [image.displayWidth, image.displayHeight] : [image.width, image.height]
        return { texture, width, height, mips: true }
      }),
      ends: frames.map(({ seconds }) => (end += seconds)),
    })
  }

  hasLut(id: string) { return this.#luts.has(id) }
  setLut(id: string, lut: Lut) { this.#luts.set(id, { texture: this.#makeLut(lut.size, lut.data), size: lut.size }) }

  /** Forgets drawn text, for when a font has finished loading. */
  clearTexts() {
    this.#texts.forEach(({ texture }) => this.#gl.deleteTexture(texture))
    this.#texts.clear()
  }

  /** `scale` renders the same picture with more or fewer pixels. */
  render(scene: Scene, scale = 1) {
    const gl = this.#gl
    if (gl.isContextLost()) throw new Error('The graphics context was lost')
    const width = even(scene.width * scale)
    const height = even(scene.height * scale)
    if (gl.canvas.width !== width || gl.canvas.height !== height) {
      gl.canvas.width = width
      gl.canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.disable(gl.SCISSOR_TEST)
    const passes = scene.passes
    if (passes.length) this.#prepareTargets(width, height)
    gl.bindFramebuffer(gl.FRAMEBUFFER, passes.length ? this.#targets[0]!.buffer : null)
    const [r, g, b] = hex(scene.background ?? '#000000')
    gl.clearColor(r, g, b, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (scene.backdrop) this.#drawBackdrop(scene.backdrop, scene, !passes.length)
    gl.disable(gl.BLEND)
    let drawn = 0
    const drawTo = (end: number, offscreen: boolean) => {
      if (drawn >= end) return
      gl.enable(gl.BLEND)
      this.#useLayers(scene, offscreen)
      while (drawn < end) this.#drawLayer(scene.layers[drawn++]!, scene, scale)
      gl.disable(gl.BLEND)
    }
    passes.forEach((pass, i) => {
      drawTo(pass.after, true)
      gl.bindFramebuffer(gl.FRAMEBUFFER, i === passes.length - 1 ? null : this.#targets[(i + 1) % 2]!.buffer)
      this.#drawPass(pass, scene, this.#targets[i % 2]!.texture, i === passes.length - 1)
    })
    drawTo(scene.layers.length, false)
    if (scene.overlays.length) {
      gl.enable(gl.BLEND)
      this.#useLayers(scene, false)
      for (const layer of scene.overlays) this.#drawLayer(layer, scene, scale)
      gl.disable(gl.BLEND)
    }
  }

  #useLayers(scene: Scene, offscreen: boolean) {
    const { program, at } = this.#layer
    this.#gl.useProgram(program)
    // Off-screen pictures are kept upright, so passes can read them like any other texture.
    this.#gl.uniform3f(at.canvas!, scene.width, scene.height, offscreen ? 1 : -1)
  }

  #drawLayer(layer: Layer, scene: Scene, scale: number) {
    const gl = this.#gl
    const { at } = this.#layer
    let found: Texture | undefined
    let dst: Rect = layer.dst
    if (layer.text) {
      found = this.#text(layer, scale)
      if (!found) return
      const s = (layer.scale ?? 1) / scale
      const [w, h] = [found.width * s, found.height * s]
      dst = { x: layer.dst.x - w / 2, y: layer.dst.y - h / 2, w, h }
    } else if (layer.source.startsWith('image:')) {
      const image = this.#images.get(layer.source.slice(6))
      const length = image?.ends.at(-1) ?? 0
      const time = length > 0 ? (layer.time ?? 0) % length : 0
      found = image && (image.frames[image.ends.findIndex((e) => time < e)] ?? image.frames[0])
    } else found = this.#sources.get(layer.source)
    if (!found) return

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, found.texture)
    if ((layer.blur || layer.cover?.mode === 'blur') && !found.mips) {
      gl.generateMipmap(gl.TEXTURE_2D)
      found.mips = true
    }
    const [from, to] = BLENDS[layer.blend ?? 'normal']
    gl.blendFunc(gl[from], gl[to])
    gl.uniform4f(at.src!, layer.src.x, layer.src.y, layer.src.w, layer.src.h)
    gl.uniform4f(at.dst!, dst.x, dst.y, dst.w, dst.h)
    gl.uniform4f(at.softEdge!, ...(layer.fade ?? [0, 0, 0, 0]))
    gl.uniform1f(at.rotation!, ((layer.rotation ?? 0) * Math.PI) / 180)
    gl.uniform4f(at.shape!, layer.radius ?? 0, layer.border ?? 0, layer.text ? 0 : (layer.shadow ?? 0), layer.flip ? 1 : 0)
    gl.uniform3f(at.borderColor!, ...hex(layer.borderColor ?? '#ffffff'))
    gl.uniform2f(at.fade!, layer.opacity ?? 1, layer.blend === 'multiply' ? 1 : 0)
    gl.uniform2f(at.texels!, found.width, found.height)
    // Text and images carry their own transparency; video never does.
    gl.uniform2f(at.kind!, layer.text || layer.source.startsWith('image:') ? 1 : 0, layer.blur ?? 0)
    const c = layer.color ?? {}
    gl.uniform4f(at.colorA!, c.exposure ?? 0, c.contrast ?? 0, c.saturation ?? 0, layer.color ? 1 : 0)
    gl.uniform4f(at.colorB!, c.temperature ?? 0, c.tint ?? 0, c.highlights ?? 0, c.shadows ?? 0)
    const lut = layer.lutId ? this.#luts.get(layer.lutId) : undefined
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, lut?.texture ?? this.#noLut)
    gl.uniform1f(at.lutSize!, lut?.size ?? 0)
    gl.uniform3f(at.keyColor!, ...hex(layer.key?.color ?? '#00ff00'))
    gl.uniform3f(at.keyRange!, layer.key ? 1 : 0, layer.key?.similarity ?? 0, layer.key?.smoothness ?? 0)
    const cover = layer.cover
    gl.uniform4f(at.cover!, cover?.rect.x ?? 0, cover?.rect.y ?? 0, cover?.rect.w ?? 0, cover?.rect.h ?? 0)
    const mask = layer.mask
    gl.uniform1i(at.corners!, mask ? mask.outline.length / 2 : 0)
    if (mask) {
      gl.uniform2fv(at['outline[0]']!, mask.outline)
      gl.uniform2f(at.maskStyle!, mask.feather, mask.invert ? 1 : 0)
    }
    gl.uniform1i(at.coverMode!, cover ? { blur: 1, pixelate: 2, solid: 3 }[cover.mode] : 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  #drawBackdrop({ style, colors, seconds }: BackdropFrame, scene: Scene, toCanvas: boolean) {
    const gl = this.#gl
    const { program, at } = this.#backdrop ??= link(gl, PASS_VERTEX, BACKDROP_FRAGMENT)
    gl.disable(gl.BLEND)
    gl.useProgram(program)
    gl.uniform3f(at.canvas!, scene.width, scene.height, toCanvas ? 1 : 0)
    gl.uniform3f(at.first!, ...hex(colors[0]))
    gl.uniform3f(at.second!, ...hex(colors[1]))
    gl.uniform1f(at.seconds!, seconds)
    gl.uniform1i(at.style!, style)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  #drawPass(p: Pass, scene: Scene, texture: WebGLTexture, toCanvas: boolean) {
    const gl = this.#gl
    const { program, at } = this.#pass
    gl.useProgram(program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform3f(at.canvas!, scene.width, scene.height, toCanvas ? 1 : 0)
    gl.uniform4f(at.area!, p.area.x, p.area.y, p.area.w, p.area.h)
    gl.uniform4f(at.camera!, p.zoom, p.panX, p.panY, p.rotate)
    gl.uniform4f(at.blur!, p.blurX, p.blurY, p.radial, p.rgbSplit)
    gl.uniform4f(at.warp!, p.pixelate, p.glitch, p.wave, p.waveAt)
    gl.uniform4f(at.flash!, ...p.flash)
    gl.uniform4f(at.tone!, p.exposure, p.saturation, p.hue, p.vignette)
    gl.uniform4f(at.extra!, p.glow, p.bars, p.seed, p.radius)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Text is drawn once and kept until it changes. */
  #text(layer: Layer, scale: number): Texture | undefined {
    const key = textKey(layer.text!, scale, layer.shadow)
    let found = this.#texts.get(key)
    if (found) this.#texts.delete(key)
    else {
      const canvas = drawText(layer.text!, scale)
      if (!canvas) return undefined
      const texture = this.#makeTexture()
      this.#upload(texture, canvas, true)
      found = { texture, width: canvas.width, height: canvas.height, mips: false }
    }
    this.#texts.set(key, found)
    if (this.#texts.size > MAX_TEXTS) {
      const [oldest, value] = this.#texts.entries().next().value!
      this.#gl.deleteTexture(value.texture)
      this.#texts.delete(oldest)
    }
    return found
  }

  #makeTexture() {
    const gl = this.#gl
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  }

  #upload(texture: WebGLTexture, image: TexImageSource, premultiply: boolean) {
    const gl = this.#gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  #makeLut(size: number, data: Uint8Array) {
    const gl = this.#gl
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, texture)
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
    gl.activeTexture(gl.TEXTURE0)
    return texture
  }

  #prepareTargets(width: number, height: number) {
    const gl = this.#gl
    if (this.#targets[0]?.width === width && this.#targets[0].height === height) return
    for (const { texture, buffer } of this.#targets) { gl.deleteTexture(texture); gl.deleteFramebuffer(buffer) }
    this.#targets = [0, 1].map(() => {
      const texture = this.#makeTexture()
      // A shaken or zoomed-out picture mirrors at its edge instead of smearing.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
      const buffer = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      return { texture, buffer, width, height }
    })
  }
}

/** Encoders need even sizes. */
export const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

export const hex = (color: string): [number, number, number] => {
  const n = parseInt(color.slice(1, 7), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader error')
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Link error')
  const at: Uniforms = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)!
    at[name] = gl.getUniformLocation(program, name)
  }
  return { program, at }
}
