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
uniform vec4 src, dst, shape, colorA, colorB, cover, softEdge;
uniform vec3 borderColor, keyColor, keyRange;
uniform vec2 fade, kind, texels;
uniform float rotation, lutSize; uniform int coverMode;
uniform vec2 outline[128], maskStyle; uniform int corners; // maskStyle: soft edge in canvas pixels, inverted.
in vec2 local; out vec4 color;

/** Distance to a closed shape of straight lines, below 0 inside. */
float shapeDistance(vec2 p) {
  vec2 last = (outline[corners - 1] - 0.5) * dst.zw;
  float d = dot(p - last, p - last), side = 1.0;
  for (int i = 0; i < corners; i++) {
    vec2 point = (outline[i] - 0.5) * dst.zw;
    vec2 e = last - point, w = p - point;
    vec2 off = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
    d = min(d, dot(off, off));
    bvec3 crossing = bvec3(p.y >= point.y, p.y < last.y, e.x * w.y > e.y * w.x);
    if (all(crossing) || all(not(crossing))) side = -side;
    last = point;
  }
  return side * sqrt(d);
}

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

  float cut = 1.0;
  if (corners > 0) {
    float away = shapeDistance(local);
    float width = max(maskStyle.x, 1.0);
    cut = 1.0 - smoothstep(-width * 0.5, width * 0.5, away);
    if (maskStyle.y > 0.5) cut = 1.0 - cut;
    else d = max(d, away); // The border follows the shape.
  }

  // How much smaller the picture is than the original, when a light copy is shown.
  float lod = max(0.0, 5.0 - log2(texels.x / float(textureSize(image, 0).x)));
  vec2 unit = local / dst.zw + 0.5;
  if (shape.w > 0.5) unit.x = 1.0 - unit.x;
  vec2 uv = src.xy + clamp(unit, 0.0, 1.0) * src.zw;
  vec4 c;
  if (kind.y > 0.0) {
    c = soft(uv, lod, 32.0 / texels);
    c.rgb *= 0.65;
  } else if (coverMode > 0 && uv.x > cover.x && uv.y > cover.y && uv.x < cover.x + cover.z && uv.y < cover.y + cover.w) {
    if (coverMode == 1) c = soft(uv, lod, 28.0 / texels);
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
  c *= inside * cut;
  if (shape.z > 0.0) {
    vec2 lowered = local - vec2(0, 10);
    float away = corners > 0 && maskStyle.y < 0.5 ? shapeDistance(lowered) : box(lowered, halfSize, shape.x);
    float under = shape.z * 0.8 * (1.0 - smoothstep(-20.0, 40.0, away));
    c += vec4(0, 0, 0, under) * (1.0 - c.a);
  }
  // Distance from the left, top, right and bottom edge; a width of 0 keeps that edge as it is.
  vec4 inward = vec4(local + halfSize, halfSize - local);
  vec4 melt = mix(vec4(1), smoothstep(vec4(0), max(softEdge, 0.001), inward), step(0.001, softEdge));
  color = c * fade.x * melt.x * melt.y * melt.z * melt.w;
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
uniform vec3 canvas; uniform vec4 area, camera, blur, warp, flash, tone, extra;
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
  // Outside rounded corners lies another layer.
  vec2 corner = abs(u) * area.zw - area.zw * 0.5 + extra.w;
  float inside = extra.w > 0.0 ? clamp(0.5 - (length(max(corner, 0.0)) - extra.w), 0.0, 1.0) : 1.0;
  if (inside == 0.0) { color = vec4(textureLod(image, at, 0.0).rgb, 1); return; }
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
  c = mix(clamp(c, 0.0, 1.0), flash.rgb, clamp(flash.a, 0.0, 1.0));
  color = vec4(inside < 1.0 ? mix(textureLod(image, at, 0.0).rgb, c, inside) : c, 1);
}`

/** Moving backgrounds, in the order of BACKDROPS in core. The same `seconds` always gives the same picture. Uses PASS_VERTEX. */
export const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 canvas, first, second; uniform float seconds; uniform int style;
in vec2 at; out vec4 color;

float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float cloud(vec2 p) {
  float sum = 0.0, size = 0.5;
  for (int i = 0; i < 4; i++) { sum += noise(p) * size; p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; size *= 0.5; }
  return sum;
}

vec3 liquid(vec2 p, float t) {
  vec2 q = vec2(cloud(p * 1.7 + vec2(0, t * 0.16)), cloud(p * 1.7 + vec2(5.2, -t * 0.13)));
  float f = cloud(p * 1.5 + q * 2.6 + vec2(t * 0.1, 0));
  vec3 c = mix(first * 0.25, first, smoothstep(0.2, 0.5, f));
  c = mix(c, second, smoothstep(0.4, 0.75, f + (q.x - 0.45) * 0.7));
  float ridge = 1.0 - abs(fract(f * 5.0) * 2.0 - 1.0);
  return c * (0.75 + 0.35 * ridge * ridge);
}
vec3 aurora(vec2 p, float t) {
  vec3 c = mix(second, first, 0.3) * 0.13;
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    float y = 0.16 + k * 0.42 + 0.3 * (noise(vec2(p.x * 1.6 + t * 0.14 + k * 9.0, t * 0.12 + k)) - 0.5);
    float d = p.y - y;
    float curtain = d < 0.0 ? exp(d * 5.0) : exp(-d * 24.0);
    float streaks = 0.55 + 0.6 * noise(vec2(p.x * 16.0 + sin(p.y * 3.0 + t * 0.4) + k * 3.0, t * 0.35));
    c += mix(first, second, fract(k * 0.5) + 0.35 * noise(vec2(p.x * 2.0 - t * 0.1, k))) * curtain * streaks * 0.75;
  }
  return c;
}
vec3 bokeh(vec2 p, float t) {
  vec3 c = mix(first, second, clamp(p.y * 0.55 + 0.25 * sin(t * 0.2 + p.x * 2.0), 0.0, 1.0)) * 0.3;
  for (int i = 0; i < 4; i++) {
    float k = float(i), cells = 2.5 + k * 1.6;
    vec2 g = p * cells + vec2(sin(t * 0.17 + k) * 0.4 + k * 5.7, t * (0.16 + k * 0.05));
    vec2 id = floor(g);
    float r = hash(id + k * 17.0);
    if (r < 0.35) continue;
    float size = 0.13 + 0.17 * hash(id + 3.1);
    vec2 middle = 0.5 + (vec2(hash(id + 7.7), hash(id + 9.2)) - 0.5) * 0.35;
    float d = length(fract(g) - middle);
    float soft = 0.02 * cells * (0.4 + r);
    float disc = 1.0 - smoothstep(size - soft, size + soft, d);
    float rim = 0.55 + 0.45 * smoothstep(size * 0.5, size, d);
    c += mix(first, second, hash(id + 1.3)) * disc * rim * (0.3 + 0.35 * (0.5 + 0.5 * sin(t * 0.9 + r * 40.0)));
  }
  return c;
}
vec3 stars(vec2 p, float t) {
  vec2 from = p - vec2(0.5, 0.27);
  float haze = cloud(p * 2.2 + vec2(t * 0.05, 0));
  vec3 c = mix(first, second, haze) * (0.08 + 0.5 * haze * haze);
  for (int i = 0; i < 7; i++) {
    float z = fract(float(i) / 7.0 + t * 0.09);
    vec2 g = from * mix(15.0, 1.2, z) + float(i) * 23.7;
    vec2 id = floor(g);
    float r = hash(id);
    vec2 d = fract(g) - 0.5 - (vec2(r, fract(r * 57.0)) - 0.5) * 0.7;
    // Stars stretch away from the point they fly out of.
    vec2 along = normalize(from + 1e-4);
    float l = dot(d, along), w = dot(d, vec2(-along.y, along.x));
    float glow = 0.0022 / (l * l * 0.22 + w * w + 0.0004) * smoothstep(0.5, 0.15, max(abs(fract(g).x - 0.5), abs(fract(g).y - 0.5)));
    c += mix(vec3(1), mix(first, second, fract(r * 91.0)), 0.55) * glow * step(0.45, r) * smoothstep(0.0, 0.25, z) * smoothstep(1.0, 0.75, z) * 0.45;
  }
  return c;
}
vec3 rays(vec2 p, float t) {
  vec2 d = p - vec2(0.5, 0.27);
  float a = atan(d.y, d.x), r = length(d);
  float edge = 0.02 + 0.006 / (r + 0.02);
  float beam = smoothstep(-edge * 6.0, edge * 6.0, sin(a * 9.0 + t * 0.5));
  float thin = smoothstep(0.55, 1.0, sin(a * 14.0 - t * 0.33));
  vec3 c = mix(first * 0.55, second * 0.95, beam) + second * thin * 0.18;
  return c * (0.5 + 0.6 * exp(-r * 1.7)) + mix(second, vec3(1), 0.4) * exp(-r * 5.0) * (0.5 + 0.08 * sin(t * 1.7));
}
vec3 grid(vec2 p, float t) {
  float horizon = 0.2;
  vec3 c = first * 0.07 + second * 0.03;
  float d = p.y - horizon;
  c += mix(first, second, clamp(0.5 - d * 3.0, 0.0, 1.0)) * exp(-abs(d) * 9.0) * 0.75;
  float depth = 0.16 / max(abs(d), 0.004);
  vec2 g = vec2((p.x - 0.5) * depth * 7.0, depth * 3.0 + t * 0.9);
  vec2 wide = vec2(depth * 7.0, depth * depth * 19.0) / canvas.x; // One pixel, in cells.
  vec2 off = abs(fract(g + 0.5) - 0.5);
  vec2 line = (1.0 - smoothstep(vec2(0), wide * 1.5 + 0.035, off)) * (1.0 - smoothstep(0.15, 0.6, wide));
  vec2 bloom = exp(-off * 11.0) * 0.32 * (1.0 - smoothstep(0.15, 0.6, wide));
  vec3 ink = d > 0.0 ? first : second;
  return c + ink * (max(line.x, line.y) + max(bloom.x, bloom.y)) * smoothstep(0.0, 0.1, abs(d)) * 0.85;
}

void main() {
  vec2 p = at * canvas.xy / canvas.x;
  vec3 c = style == 1 ? aurora(p, seconds) : style == 2 ? bokeh(p, seconds) : style == 3 ? stars(p, seconds)
    : style == 4 ? rays(p, seconds) : style == 5 ? grid(p, seconds) : liquid(p, seconds);
  // A little grain keeps slow gradients from showing bands.
  color = vec4(clamp(c, 0.0, 1.0) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1);
}`
