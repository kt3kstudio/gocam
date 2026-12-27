import {
  apply,
  dot,
  type Frame,
  invert,
  type Mat3,
  type Point,
  type Vec3,
} from "../src/vision/geometry.ts"

/** A physically plausible picture of a go board taken by a tilted camera. */
export interface Scene {
  size: number
  stones: Uint8Array
  /** Camera elevation above the board plane in degrees (90 = from above) */
  elevation: number
  /** Rotation around the vertical axis in degrees */
  azimuth: number
  /** Camera distance in units of the board width */
  distance?: number
  width?: number
  height?: number
  noise?: number
  /** Multiplies the light color */
  light?: Vec3
  wood?: Vec3
  /** Color of the grid lines */
  line?: Vec3
  /** Half of the width of the lines, in grid units */
  lineWidth?: number
  /** Smears the colors like video compression does */
  video?: boolean
  /** Darkens one side of the board: 0 = even light */
  gradient?: number
  /** A hand-like blob at the grid coordinates */
  hand?: Point
  /** A lamp which the varnished board and the stones reflect to the camera */
  glare?: Glare
  /** Moves the look-at point, in grid units */
  offset?: Point
}

export interface Glare {
  /** Where the board mirrors the lamp, in grid coordinates */
  x: number
  y: number
  /** 1 = the mirrored lamp is as bright as white paper on the board */
  strength: number
  /** The angle under which the lamp is seen from the board, in degrees */
  radius: number
  /** Blurs the reflection: 3 = polished, 10 = silky, in degrees */
  blur: number
}

const toLinear = (v: number) => (Math.max(0, v) / 255) ** 2.2
const toDisplay = (v: number) => 255 * Math.min(1, v) ** (1 / 2.2)

const normalize = (v: Vec3) => {
  const l = Math.hypot(...v)
  return v.map((x) => x / l) as Vec3
}

export function render(s: Scene): { frame: Frame; corners: Point[] } {
  const {
    size,
    stones,
    width = 1280,
    height = 720,
    noise = 6,
    light = [1, 1, 1],
    wood = [214, 164, 96],
    line = [45, 35, 25],
    gradient = .25,
  } = s
  const n = size - 1
  const dist = (s.distance ?? 1.75) * n
  const el = s.elevation * Math.PI / 180, az = s.azimuth * Math.PI / 180
  const target: Vec3 = [
    n / 2 + (s.offset?.x ?? 0),
    n / 2 + (s.offset?.y ?? 0),
    0,
  ]
  const cam: Vec3 = [
    target[0] + dist * Math.cos(el) * Math.sin(az),
    target[1] + dist * Math.cos(el) * Math.cos(az),
    dist * Math.sin(el),
  ]
  const fwd = normalize([
    target[0] - cam[0],
    target[1] - cam[1],
    target[2] - cam[2],
  ])
  const right: Vec3 = [Math.cos(az), -Math.sin(az), 0]
  const down: Vec3 = [
    Math.sin(el) * Math.sin(az),
    Math.sin(el) * Math.cos(az),
    -Math.cos(el),
  ]
  const f = .8 * width
  const rot: Mat3 = [...right, ...down, ...fwd]
  const inv = invert(rot)
  const project = (p: Vec3): Point => {
    const v = apply(rot, [p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]])
    return { x: width / 2 + f * v[0] / v[2], y: height / 2 + f * v[1] / v[2] }
  }
  let seed = 12345
  const rand = () =>
    (seed = (seed * 1103515245 + 12345) & 0x7fffffff) /
    0x7fffffff
  const data = new Uint8ClampedArray(width * height * 4)
  const sun = normalize([-.4, -.5, 1])
  const R = .47, H = .2
  const stoneAt = (x: number, y: number) =>
    x < 0 || y < 0 || x > n || y > n ? 0 : stones[y * size + x]

  const { glare } = s
  const lamp = glare && [
    2 * glare.x - cam[0],
    2 * glare.y - cam[1],
    cam[2],
  ]
  /** Adds the reflection of the lamp on a surface */
  const reflect = (color: Vec3, p: Vec3, normal: Vec3, d: Vec3): Vec3 => {
    if (!glare || !lamp) return color
    const k = 2 * dot(d, normal)
    const r = normalize(d.map((v, i) => v - k * normal[i]) as Vec3)
    const to = normalize(lamp.map((v, i) => v - p[i]) as Vec3)
    const angle = Math.acos(Math.min(1, dot(r, to))) * 180 / Math.PI
    const off = Math.max(0, angle - glare.radius) / glare.blur
    const add = glare.strength * Math.exp(-off * off)
    if (add < .002) return color
    return color.map((v) => toDisplay(toLinear(v) + add)) as Vec3
  }

  const ground: Vec3 = [90, 95, 105]
  /** Far from the board, where nothing needs antialiasing */
  const background: Vec3 = [...ground]
  const shade = (d: Vec3): Vec3 => {
    if (d[2] >= 0) return ground
    const at = (z: number): Vec3 => {
      const t = (z - cam[2]) / d[2]
      return [cam[0] + d[0] * t, cam[1] + d[1] * t, z]
    }
    if (s.hand) {
      const h = at(1.5)
      const r = Math.hypot(h[0] - s.hand.x, (h[1] - s.hand.y) / 2)
      if (r < 1.6) return [205, 150, 125]
    }
    const top = at(2 * H), hit = at(0)
    const near = (p: Vec3) =>
      p[0] > -2 && p[1] > -2 && p[0] < n + 2 && p[1] < n + 2
    if (!near(top) && !near(hit)) return background
    // Stones: flattened ellipsoids
    let best = Infinity, color: Vec3 | undefined
    const x0 = Math.floor(Math.min(top[0], hit[0]) - R)
    const x1 = Math.ceil(Math.max(top[0], hit[0]) + R)
    const y0 = Math.floor(Math.min(top[1], hit[1]) - R)
    const y1 = Math.ceil(Math.max(top[1], hit[1]) + R)
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = stoneAt(x, y)
        if (!c) continue
        const o: Vec3 = [(cam[0] - x) / R, (cam[1] - y) / R, (cam[2] - H) / H]
        const e: Vec3 = [d[0] / R, d[1] / R, d[2] / H]
        const a = dot(e, e), b = dot(o, e), q = b * b - a * (dot(o, o) - 1)
        if (q < 0) continue
        const t = (-b - Math.sqrt(q)) / a
        if (t >= best) continue
        best = t
        const p: Vec3 = [o[0] + e[0] * t, o[1] + e[1] * t, o[2] + e[2] * t]
        const nn = normalize([p[0] / R, p[1] / R, p[2] / H])
        const lit = Math.max(0, dot(nn, sun))
        const spec = lit ** 30
        color = c === 1
          ? [
            30 + 25 * lit + 110 * spec,
            30 + 25 * lit + 110 * spec,
            32 +
            25 * lit + 110 * spec,
          ]
          : [120 + 118 * lit, 120 + 116 * lit, 118 + 110 * lit]
        color = reflect(
          color,
          [x + p[0] * R, y + p[1] * R, H + p[2] * H],
          nn,
          d,
        )
      }
    }
    if (color) return color
    const [x, y] = hit
    const m = .75
    if (x < -m || y < -m || x > n + m || y > n + m) return ground
    const grain = 8 * Math.sin(x * 9 + Math.sin(y * .7) * 2)
    let k = 1
    // Shadows
    for (const h of [.1, .25]) {
      const sx = x + sun[0] / sun[2] * h, sy = y + sun[1] / sun[2] * h
      const cx = Math.round(sx), cy = Math.round(sy)
      if (stoneAt(cx, cy) && Math.hypot(sx - cx, sy - cy) < R) k = .6
    }
    const w = s.lineWidth ?? .03
    const inX = x > -w && x < n + w, inY = y > -w && y < n + w
    const onLine = inX && inY &&
      (Math.abs(x - Math.round(x)) < w || Math.abs(y - Math.round(y)) < w)
    let dotted = false
    if (size === 19) {
      const sx = Math.round((x - 3) / 6) * 6 + 3
      const sy = Math.round((y - 3) / 6) * 6 + 3
      dotted = Math.hypot(x - sx, y - sy) < .1
    }
    const paint = onLine || dotted
      ? line.map((v) => v * k)
      : wood.map((v) => (v + grain) * k)
    return reflect(paint as Vec3, hit, [0, 0, 1], d)
  }
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const c: Vec3 = [0, 0, 0]
      for (const [du, dv] of [[.25, .25], [.75, .25], [.25, .75], [.75, .75]]) {
        const d = apply(inv, [
          (u + du - .5 - width / 2) / f,
          (v + dv - .5 - height / 2) / f,
          1,
        ])
        const q = shade(d)
        if (q === background) {
          for (let i = 0; i < 3; i++) c[i] = q[i]
          break
        }
        for (let i = 0; i < 3; i++) c[i] += q[i] / 4
      }
      const g = 1 - gradient * u / width
      const e = (rand() + rand() - 1) * noise
      const i = (v * width + u) * 4
      for (let j = 0; j < 3; j++) data[i + j] = c[j] * g * light[j] + e
      data[i + 3] = 255
    }
  }
  if (s.video) smearColors(data, width, height)
  const corners = [[0, 0], [n, 0], [n, n], [0, n]]
    .map(([x, y]) => project([x, y, 0]))
  return { frame: { data, width, height }, corners }
}

export function randomStones(size: number, density: number, seed = 1) {
  const res = new Uint8Array(size * size)
  for (let i = 0; i < res.length; i++) {
    seed = (seed * 48271) % 2147483647
    const r = seed / 2147483647
    if (r < density) res[i] = r < density / 2 ? 1 : 2
  }
  return res
}

/** Keeps the brightness, but averages the color over 4x4 pixels. */
function smearColors(d: Uint8ClampedArray, width: number, height: number) {
  const luma = (i: number) => d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11
  for (let y = 0; y + 4 <= height; y += 4) {
    for (let x = 0; x + 4 <= width; x += 4) {
      const block = Array.from(
        { length: 16 },
        (_, k) => ((y + (k >> 2)) * width + x + (k & 3)) * 4,
      )
      const mean = [0, 1, 2].map((c) =>
        block.reduce((sum, i) => sum + d[i + c] - luma(i), 0) / 16
      )
      for (const i of block) {
        const l = luma(i)
        for (let c = 0; c < 3; c++) d[i + c] = l + mean[c]
      }
    }
  }
}
