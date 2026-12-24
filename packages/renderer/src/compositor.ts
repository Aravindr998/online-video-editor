import type { Scene } from '@editor/core'

const VERTEX = `#version 300 es
uniform vec4 dst; uniform vec4 src; uniform vec2 size; out vec2 uv;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uv = src.xy + c * src.zw;
  vec2 p = (dst.xy + c * dst.zw) / size * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0, 1);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D image; in vec2 uv; out vec4 color;
void main() { color = vec4(texture(image, uv).rgb, 1); }`

/** Draws scenes onto a canvas. Preview shows that canvas; export encodes it. */
export class Compositor {
  #gl: WebGL2RenderingContext
  #program: WebGLProgram
  #textures = new Map<string, WebGLTexture>()

  constructor(canvas: OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false })
    if (!gl) throw new Error('WebGL2 is not available in this browser')
    this.#gl = gl
    this.#program = link(gl)
    gl.useProgram(this.#program)
    gl.bindVertexArray(gl.createVertexArray())
  }

  /** Stores a run's current frame. Layers from the same run share it, which keeps them in sync. */
  setSource(run: string, frame: VideoFrame) {
    const gl = this.#gl
    let texture = this.#textures.get(run)
    if (!texture) {
      texture = gl.createTexture()
      this.#textures.set(run, texture)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame)
  }

  /** Frees the textures of every run not listed. */
  keepSources(runs: Set<string>) {
    for (const [run, texture] of this.#textures) {
      if (runs.has(run)) continue
      this.#gl.deleteTexture(texture)
      this.#textures.delete(run)
    }
  }

  render(scene: Scene) {
    const gl = this.#gl
    if (gl.isContextLost()) throw new Error('The graphics context was lost')
    if (gl.canvas.width !== scene.width || gl.canvas.height !== scene.height) {
      gl.canvas.width = scene.width
      gl.canvas.height = scene.height
    }
    gl.viewport(0, 0, scene.width, scene.height)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.uniform2f(this.#uniform('size'), scene.width, scene.height)
    for (const { source, src, dst } of scene.layers) {
      const texture = this.#textures.get(source)
      if (!texture) continue
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.uniform4f(this.#uniform('src'), src.x, src.y, src.w, src.h)
      gl.uniform4f(this.#uniform('dst'), dst.x, dst.y, dst.w, dst.h)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
  }

  #uniform(name: string) { return this.#gl.getUniformLocation(this.#program, name) }
}

function link(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader error')
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Link error')
  return program
}
