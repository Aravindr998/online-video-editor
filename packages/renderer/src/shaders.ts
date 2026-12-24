/** One box of picture, text or image, with its shape, shadow and colour. */
export const LAYER_VERTEX = `#version 300 es
uniform vec4 dst; uniform vec3 canvas; uniform float rotation; uniform vec4 shape;
out vec2 local; // Canvas pixels from the centre of the box.
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  // Rotated or rounded boxes need room around them for soft edges and the shadow.
  float margin = (shape.z > 0.0 ? 60.0 : 0.0) + (rotation != 0.0 || shape.x > 0.0 || shape.y > 0.0 ? 1.0 : 0.0);
  local = corner * (dst.zw * 0.5 + margin);
  float c = cos(rotation), s = sin(rotation);
  vec2 p = dst.xy + dst.zw * 0.5 + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 clip = p / canvas.xy * 2.0 - 1.0;
  gl_Position = vec4(clip.x, clip.y * canvas.z, 0, 1);
}`

export const LAYER_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D image; uniform sampler3D lut;
uniform vec4 src, dst, shape, colorA, colorB, cover;
uniform vec3 borderColor, keyColor, keyRange;
uniform vec2 fade, kind, texels;
uniform float rotation, lutSize; uniform int coverMode;
in vec2 local; out vec4 color;

float box(vec2 p, vec2 size, float r) {
  vec2 q = abs(p) - size + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
vec4 soft(vec2 uv, float lod, vec2 spread) {
  vec4 sum = vec4(0);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) sum += textureLod(image, uv + vec2(x, y) * spread, lod);
  return sum / 25.0;
}
vec3 grade(vec3 c) {
  c *= exp2(colorA.x * 2.0);
  c *= vec3(1.0 + colorB.x * 0.25, 1.0 + colorB.y * -0.15, 1.0 - colorB.x * 0.25);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += colorB.z * 0.35 * smoothstep(0.4, 1.0, l) + colorB.w * 0.3 * (1.0 - smoothstep(0.0, 0.6, l));
  c = (c - 0.5) * (1.0 + colorA.y) + 0.5;
  l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(l), c, 1.0 + colorA.z), 0.0, 1.0);
}
vec2 chroma(vec3 c) { return vec2(-0.169 * c.r - 0.331 * c.g + 0.5 * c.b, 0.5 * c.r - 0.419 * c.g - 0.081 * c.b); }

void main() {
  vec2 halfSize = dst.zw * 0.5;
  float d = box(local, halfSize, min(shape.x, min(halfSize.x, halfSize.y)));
  bool shaped = rotation != 0.0 || shape.x > 0.0;
  float inside = shaped ? clamp(0.5 - d, 0.0, 1.0) : 1.0;
  if (!shaped && shape.z + shape.y > 0.0) inside = d <= 0.0 ? 1.0 : 0.0;

  vec2 unit = local / dst.zw + 0.5;
  if (shape.w > 0.5) unit.x = 1.0 - unit.x;
  vec2 uv = src.xy + clamp(unit, 0.0, 1.0) * src.zw;
  vec4 c;
  if (kind.y > 0.0) {
    c = soft(uv, 5.0, 32.0 / texels);
    c.rgb *= 0.65;
  } else if (coverMode > 0 && uv.x > cover.x && uv.y > cover.y && uv.x < cover.x + cover.z && uv.y < cover.y + cover.w) {
    if (coverMode == 1) c = soft(uv, 5.0, 28.0 / texels);
    else if (coverMode == 2) { vec2 cell = 36.0 / texels; c = textureLod(image, (floor(uv / cell) + 0.5) * cell, 0.0); }
    else c = vec4(0.05, 0.05, 0.06, 1.0);
  } else c = texture(image, uv);

  if (kind.x < 0.5) c.a = 1.0;
  if (keyRange.x > 0.5) {
    float away = distance(chroma(c.rgb), chroma(keyColor));
    float a = smoothstep(keyRange.y, keyRange.y + keyRange.z + 0.001, away);
    // Pull the key colour's spill out of what stays.
    float grey = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    c.rgb = mix(vec3(grey), c.rgb, smoothstep(keyRange.y, keyRange.y * 1.6 + keyRange.z + 0.05, away)) * a;
    c.a *= a;
  }
  if (colorA.w > 0.5) c.rgb = grade(c.rgb / max(c.a, 0.001)) * c.a;
  if (lutSize > 0.0) c.rgb = textureLod(lut, clamp(c.rgb / max(c.a, 0.001), 0.0, 1.0) * ((lutSize - 1.0) / lutSize) + 0.5 / lutSize, 0.0).rgb * c.a;
  if (shape.y > 0.0) c = mix(c, vec4(borderColor, 1), clamp(d + shape.y + 0.5, 0.0, 1.0));
  c *= inside;
  if (shape.z > 0.0) {
    float under = shape.z * 0.8 * (1.0 - smoothstep(-20.0, 40.0, box(local - vec2(0, 10), halfSize, shape.x)));
    c += vec4(0, 0, 0, under) * (1.0 - c.a);
  }
  color = c * fade.x;
}`

/** Reads the whole picture and changes one area of it. */
export const PASS_VERTEX = `#version 300 es
uniform vec3 canvas; out vec2 at;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  at = c;
  gl_Position = vec4(c.x * 2.0 - 1.0, (c.y * 2.0 - 1.0) * (canvas.z > 0.5 ? -1.0 : 1.0), 0, 1);
}`

export const PASS_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec3 canvas, extra; uniform vec4 area, camera, blur, warp, flash, tone;
in vec2 at; out vec4 color;

float rand(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 pick(vec2 unit) {
  vec2 p = area.xy + unit * area.zw;
  // An area smaller than the canvas must not pull in its neighbours.
  if (area.z < canvas.x - 1.0 || area.w < canvas.y - 1.0) p = clamp(p, area.xy + 0.5, area.xy + area.zw - 0.5);
  return textureLod(image, p / canvas.xy, 0.0).rgb;
}
vec3 split(vec2 u) {
  if (blur.w == 0.0) return pick(u);
  vec2 d = vec2(blur.w, 0);
  return vec3(pick(u + d).r, pick(u).g, pick(u - d).b);
}
void main() {
  vec2 unit = (at * canvas.xy - area.xy) / area.zw;
  if (unit.x < 0.0 || unit.y < 0.0 || unit.x > 1.0 || unit.y > 1.0) { color = vec4(textureLod(image, at, 0.0).rgb, 1); return; }
  vec2 u = unit - 0.5;
  float aspect = area.z / area.w;
  if (camera.w != 0.0) {
    float c = cos(camera.w), s = sin(camera.w);
    u.x *= aspect; u = vec2(u.x * c + u.y * s, -u.x * s + u.y * c); u.x /= aspect;
  }
  u = u / camera.x + 0.5 + camera.yz;
  if (warp.z > 0.0) {
    vec2 d = (unit - 0.5) * vec2(aspect, 1);
    float ring = length(d) - warp.w * 1.1;
    u -= normalize(d + 1e-5) * exp(-ring * ring * 180.0) * warp.z;
  }
  if (warp.y > 0.0) {
    float row = floor(unit.y * 24.0);
    float on = step(0.72, rand(vec2(row, extra.z)));
    u.x += (rand(vec2(row, extra.z + 3.0)) - 0.5) * 0.25 * warp.y * on;
    if (rand(floor(unit * vec2(7, 14)) + extra.z) > 0.965) u.y += 0.12 * warp.y;
  }
  if (warp.x > 0.0) { vec2 cell = vec2(warp.x, warp.x * aspect); u = (floor(u / cell) + 0.5) * cell; }

  vec3 c;
  if (blur.x != 0.0 || blur.y != 0.0 || blur.z != 0.0) {
    c = vec3(0);
    float jitter = rand(gl_FragCoord.xy) - 0.5;
    for (int i = 0; i < 16; i++) {
      float k = (float(i) + jitter - 7.5) / 16.0;
      c += split(u + blur.xy * k + (0.5 - u) * blur.z * (k + 0.5));
    }
    c /= 16.0;
  } else c = split(u);

  if (extra.x > 0.0) {
    vec3 halo = vec3(0);
    for (int i = 0; i < 24; i++) {
      float a = float(i) * 2.39996, r = sqrt(float(i) + 0.5) * 0.014;
      vec3 s = pick(u + vec2(cos(a), sin(a) * aspect) * r);
      halo += s * smoothstep(0.55, 1.0, max(s.r, max(s.g, s.b)));
    }
    c += halo / 24.0 * extra.x * 1.4;
  }
  c *= exp2(tone.x);
  if (tone.z != 0.0) {
    vec3 k = vec3(0.57735); float h = cos(tone.z);
    c = c * h + cross(k, c) * sin(tone.z) + k * dot(k, c) * (1.0 - h);
  }
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.0 + max(-1.0, tone.y));
  c *= 1.0 - tone.w * smoothstep(0.3, 0.85, length(unit - 0.5) * 1.15);
  if (unit.y < extra.y || unit.y > 1.0 - extra.y) c = vec3(0);
  color = vec4(mix(clamp(c, 0.0, 1.0), flash.rgb, clamp(flash.a, 0.0, 1.0)), 1);
}`
