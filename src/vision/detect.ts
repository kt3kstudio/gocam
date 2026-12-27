import {
  apply,
  type Corners,
  cross,
  type Frame,
  gridHomography,
  invert,
  isValidQuad,
  type Mat3,
  mul,
  transform,
  transpose,
  type Vec3,
} from "./geometry.ts"

/** Width of the image on which grid lines are searched */
const WORK_WIDTH = 800

/** Board sizes which can be told apart automatically */
export const SIZES = [19, 13, 9]

export interface Detection {
  corners: Corners
  size: number
  /** How well the grid fits to the image */
  score: number
  /** True if the lines are lighter than the board */
  light: boolean
}

/** How strongly each pixel looks like a part of a thin line (0..1) */
export interface LineMap {
  data: Float32Array
  width: number
  height: number
  /** line map px / frame px */
  scale: number
}

function boxSums(src: Float32Array, w: number, h: number): Float64Array {
  const sums = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += src[y * w + x]
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row
    }
  }
  return sums
}

function boxMean(src: Float32Array, w: number, h: number, r: number) {
  const sums = boxSums(src, w, h)
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1)
      out[y * w + x] = (sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] -
        sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]) /
        ((y1 - y0) * (x1 - x0))
    }
  }
  return out
}

/** @param light Search light lines on a dark board instead of dark ones */
function createLineMap(frame: Frame, light: boolean): LineMap {
  const scale = Math.min(1, WORK_WIDTH / Math.max(frame.width, frame.height))
  const width = Math.round(frame.width * scale)
  const height = Math.round(frame.height * scale)
  const gray = new Float32Array(width * height)
  const { data } = frame
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y / scale)
    const y1 = Math.max(
      y0 + 1,
      Math.min(frame.height, Math.floor((y + 1) / scale)),
    )
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x / scale)
      const x1 = Math.max(
        x0 + 1,
        Math.min(frame.width, Math.floor((x + 1) / scale)),
      )
      let sum = 0
      for (let v = y0; v < y1; v++) {
        for (let u = x0; u < x1; u++) {
          const i = (v * frame.width + u) * 4
          sum += (data[i] + data[i + 1] + data[i + 2]) / 3
        }
      }
      gray[y * width + x] = sum / ((y1 - y0) * (x1 - x0))
    }
  }
  if (light) gray.forEach((v, i) => gray[i] = 255 - v)
  // A line is darker than the pixels on *both* sides of it. This rejects
  // step edges such as the outlines of stones and of the board.
  const smooth = boxMean(gray, width, height, 1)
  const map = new Float32Array(width * height)
  const d = 4
  const dirs = [[d, 0], [0, d], [3, 3], [3, -3]]
  for (let y = d; y < height - d; y++) {
    for (let x = d; x < width - d; x++) {
      const i = y * width + x
      const c = (gray[i] + smooth[i]) / 2
      let best = 0
      for (const [dx, dy] of dirs) {
        const o = dy * width + dx
        const side = Math.min(smooth[i + o], smooth[i - o])
        const v = (side - c) / (side + 10)
        if (v > best) best = v
      }
      map[i] = Math.min(1, best * 4)
    }
  }
  return { data: map, width, height, scale }
}

function sample(m: LineMap, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y)
  if (!(x0 >= 0 && y0 >= 0 && x0 < m.width - 1 && y0 < m.height - 1)) return 0
  const fx = x - x0, fy = y - y0
  const i = y0 * m.width + x0
  const { data, width } = m
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) +
    (data[i + width] * (1 - fx) + data[i + width + 1] * fx) * fy
}

/**
 * Scores how well the grid of the given homography (grid to line map) covers
 * the lines of the image: the mean response on the grid lines, minus the one
 * halfway between them and on their extensions outside the grid.
 */
function gridScore(m: LineMap, h: Mat3, size: number): number {
  const at = (x: number, y: number) => {
    const w = h[6] * x + h[7] * y + h[8]
    if (w <= 0) return 0
    return sample(
      m,
      (h[0] * x + h[1] * y + h[2]) / w,
      (h[3] * x + h[4] * y + h[5]) / w,
    )
  }
  const steps = (size - 1) * 3
  let on = 0, off = 0, ext = 0
  for (let i = 0; i < size; i++) {
    for (let k = 0; k <= steps; k++) {
      const t = k / 3
      on += at(i, t) + at(t, i)
      // Do not sample the crossing lines
      if (i < size - 1 && k % 3 !== 0) off += at(i + .5, t) + at(t, i + .5)
    }
    for (const t of [-.4, -.25, size - .75, size - .6]) {
      ext += at(i, t) + at(t, i)
    }
  }
  return on / (2 * size * (steps + 1)) -
    off / (4 * (size - 1) ** 2) -
    ext / (8 * size) / size * 2
}

const scaleCorners = (c: Corners, s: number) =>
  c.map((p) => ({ x: p.x * s, y: p.y * s })) as Corners

/** Improves the corners by a local search within about `radius` map pixels. */
function refineInMap(
  m: LineMap,
  corners: Corners,
  size: number,
  radius: number,
): { corners: Corners; score: number } {
  let best = corners
  let score = gridScore(m, gridHomography(best, size), size)
  const tryMove = (c: Corners) => {
    if (!isValidQuad(c)) return false
    const s = gridScore(m, gridHomography(c, size), size)
    if (s <= score) return false
    best = c
    score = s
    return true
  }
  for (let step = radius; step >= .2; step /= 2) {
    for (let iter = 0; iter < 12; iter++) {
      let improved = false
      for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const move = (which: number[]) =>
          tryMove(
            best.map((p, i) =>
              which.includes(i) ? { x: p.x + dx, y: p.y + dy } : p
            ) as Corners,
          )
        for (
          const which of [[0, 1, 2, 3], [0, 1], [1, 2], [2, 3], [3, 0]]
        ) improved = move(which) || improved
        for (let i = 0; i < 4; i++) improved = move([i]) || improved
      }
      if (!improved) break
    }
  }
  return { corners: best, score }
}

/**
 * Tries all positions within the radius, first of the whole grid and then of
 * each corner. Greedy steps of this length would end on other lines.
 */
function searchAround(
  m: LineMap,
  corners: Corners,
  size: number,
  radius: number,
): Corners {
  let best = corners
  let bestScore = gridScore(m, gridHomography(corners, size), size)
  for (const which of [[0, 1, 2, 3], [0], [1], [2], [3]]) {
    const from = best
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        const c = from.map((p, i) =>
          which.includes(i) ? { x: p.x + dx, y: p.y + dy } : p
        ) as Corners
        if (!isValidQuad(c)) continue
        const score = gridScore(m, gridHomography(c, size), size)
        if (score > bestScore) {
          best = c
          bestScore = score
        }
      }
    }
  }
  return best
}

/**
 * Snaps roughly placed corners to the grid lines of the image.
 * @param radius The maximal expected error in frame pixels
 * @param light Whether the lines are light, if this is known
 */
export function refineCorners(
  frame: Frame,
  corners: Corners,
  size: number,
  radius = frame.width / 160,
  light?: boolean,
): Detection {
  const results = (light === undefined ? [false, true] : [light]).map(
    (light) => {
      const m = createLineMap(frame, light)
      const near = searchAround(
        m,
        scaleCorners(corners, m.scale),
        size,
        Math.ceil(radius * m.scale),
      )
      const r = shiftAndRefine(m, near, size, 1)
      return {
        corners: scaleCorners(r.corners, 1 / m.scale),
        score: r.score,
        size,
        light,
      }
    },
  )
  return results.reduce((a, b) => b.score > a.score ? b : a)
}

/** n·p = 0 with |(n0, n1)| = 1, in coordinates centered on the image */
interface Line {
  n: Vec3
  votes: number
}

function houghLines(m: LineMap, max: number): Line[] {
  const { width, height, data } = m
  const cx = width / 2, cy = height / 2
  const T = 180
  const R = Math.ceil(Math.hypot(cx, cy)) + 1
  const cols = 2 * R + 1
  const acc = new Float32Array(T * cols)
  const cos: number[] = [], sin: number[] = []
  for (let t = 0; t < T; t++) {
    cos.push(Math.cos(t * Math.PI / T))
    sin.push(Math.sin(t * Math.PI / T))
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = data[y * width + x]
      if (v < .15) continue
      const w = Math.min(v, .5)
      for (let t = 0; t < T; t++) {
        const rho = (x - cx) * cos[t] + (y - cy) * sin[t] + R
        const r0 = Math.floor(rho)
        acc[t * cols + r0] += w * (1 - rho + r0)
        acc[t * cols + r0 + 1] += w * (rho - r0)
      }
    }
  }
  const lines: Line[] = []
  let top = 0
  while (lines.length < max) {
    let bi = 0
    for (let i = 1; i < acc.length; i++) if (acc[i] > acc[bi]) bi = i
    const votes = acc[bi]
    top ||= votes
    if (votes <= 0 || votes < top * .15) break
    const t = Math.floor(bi / cols), r = bi % cols
    // Sub-bin position of the peak
    const l = acc[bi - 1] ?? 0, n = acc[bi + 1] ?? 0
    const rho = r - R + (n - l) / (2 * (2 * votes - l - n) + 1e-6)
    lines.push({ n: [cos[t], sin[t], -rho], votes })
    for (let dt = -5; dt <= 5; dt++) {
      const wrapped = t + dt < 0 || t + dt >= T
      const tt = (t + dt + T) % T
      const rr = wrapped ? 2 * R - r : r
      for (let dr = -4; dr <= 4; dr++) {
        const q = rr + dr
        if (q >= 0 && q < cols) acc[tt * cols + q] = 0
      }
    }
  }
  return lines
}

/** The sine of the angle between the line and the direction to `vp`. */
function deviation({ n }: Line, vp: Vec3): number {
  // The point of the line closest to the image center
  const mx = -n[2] * n[0], my = -n[2] * n[1]
  const dx = vp[0] - vp[2] * mx, dy = vp[1] - vp[2] * my
  return Math.abs(n[0] * dx + n[1] * dy) / (Math.hypot(dx, dy) + 1e-9)
}

const MAX_DEVIATION = Math.sin(1.6 * Math.PI / 180)

/** Finds the most supported points where a bundle of lines meets. */
function vanishingPoints(lines: Line[], width: number): Vec3[] {
  const cands: { vp: Vec3; score: number }[] = []
  const n = Math.min(lines.length, 45)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const vp = cross(lines[i].n, lines[j].n)
      const len = Math.hypot(...vp)
      if (len < 1e-9) continue
      // Lines meeting inside of the image are not parallel on the board
      if (Math.hypot(vp[0], vp[1]) < Math.abs(vp[2]) * width * .5) continue
      let score = 0
      for (const l of lines) {
        const d = deviation(l, vp)
        if (d < MAX_DEVIATION) score += l.votes * (1 - d / MAX_DEVIATION / 2)
      }
      cands.push({ vp: vp.map((v) => v / len) as Vec3, score })
    }
  }
  cands.sort((a, b) => b.score - a.score)
  const res: Vec3[] = []
  for (const { vp } of cands) {
    const own = lines.filter((l) => deviation(l, vp) < MAX_DEVIATION)
    const dup = res.some((o) => {
      const shared = own.filter((l) => deviation(l, o) < MAX_DEVIATION).length
      return shared > own.length * .3
    })
    if (!dup) res.push(vp)
    if (res.length >= 4) break
  }
  return res
}

/** Finds the `size` equally spaced positions which gather the most votes. */
function fitProgression(
  items: { u: number; votes: number }[],
  size: number,
): { start: number; period: number } | undefined {
  let best: { start: number; period: number } | undefined
  let bestScore = 0
  const us = items.map((i) => i.u)
  const range = Math.max(...us) - Math.min(...us)
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < items.length; j++) {
      const d = items[j].u - items[i].u
      if (d <= 0) continue
      for (const k of [1, 2, 3, 5, 8]) {
        const period = d / k
        if (period < range / (size * 3) || period > range / (size * .5)) {
          continue
        }
        const slots = new Map<number, number>()
        for (const { u, votes } of items) {
          const t = (u - items[i].u) / period
          const idx = Math.round(t)
          const err = Math.abs(t - idx)
          if (err > .16) continue
          const v = votes * (1 - err * 3)
          if (v > (slots.get(idx) ?? 0)) slots.set(idx, v)
        }
        for (const s of slots.keys()) {
          let score = 0
          for (let q = s; q < s + size; q++) score += slots.get(q) ?? 0
          if (score > bestScore) {
            bestScore = score
            best = { start: items[i].u + s * period, period }
          }
        }
      }
    }
  }
  return best
}

/** Makes the corners clockwise, beginning with the image's top-left. */
function normalizeOrder(c: Corners): Corners {
  if (!isValidQuad(c)) c = [c[0], c[3], c[2], c[1]]
  let first = 0
  c.forEach((p, i) => {
    if (p.x + p.y < c[first].x + c[first].y) first = i
  })
  return [0, 1, 2, 3].map((i) => c[(first + i) % 4]) as Corners
}

function gridFromVanishingPoints(
  m: LineMap,
  lines: Line[],
  va: Vec3,
  vb: Vec3,
  size: number,
): Corners | undefined {
  const horizon = cross(va, vb)
  if (Math.abs(horizon[2]) < 1e-9) return
  const [lx, ly] = [horizon[0] / horizon[2], horizon[1] / horizon[2]]
  // Send the horizon to infinity, then make both directions the axes
  const rect: Mat3 = [1, 0, 0, 0, 1, 0, lx, ly, 1]
  const da = apply(rect, va), db = apply(rect, vb)
  const la = Math.hypot(da[0], da[1]), lb = Math.hypot(db[0], db[1])
  const axes: Mat3 = [
    da[0] / la,
    db[0] / lb,
    0,
    da[1] / la,
    db[1] / lb,
    0,
    0,
    0,
    1,
  ]
  const toPlane = mul(invert(axes), rect)
  const toImage = invert(toPlane)
  const lineToPlane = transpose(toImage)
  const bundle = (vp: Vec3, other: Vec3) =>
    lines.filter((l) =>
      deviation(l, vp) < MAX_DEVIATION && deviation(l, vp) < deviation(l, other)
    ).map((l) => ({ l: apply(lineToPlane, l.n), votes: l.votes }))
  // Lines of the bundle A are "v = const", those of B are "u = const"
  const as = bundle(va, vb), bs = bundle(vb, va)
  if (as.length < 5 || bs.length < 5) return
  let fa: { start: number; period: number } | undefined
  let fb: typeof fa
  let u0 = 0, v0 = 0
  for (let i = 0; i < 2; i++) {
    fa = fitProgression(
      as.map(({ l, votes }) => ({ u: -(l[2] + l[0] * u0) / l[1], votes })),
      size,
    )
    fb = fitProgression(
      bs.map(({ l, votes }) => ({ u: -(l[2] + l[1] * v0) / l[0], votes })),
      size,
    )
    if (!fa || !fb) return
    v0 = fa.start + fa.period * (size - 1) / 2
    u0 = fb.start + fb.period * (size - 1) / 2
  }
  const u1 = fb!.start, u2 = u1 + fb!.period * (size - 1)
  const v1 = fa!.start, v2 = v1 + fa!.period * (size - 1)
  const corners = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]].map(([u, v]) => {
    const p = transform(toImage, u, v)
    return { x: p.x + m.width / 2, y: p.y + m.height / 2 }
  }) as Corners
  const ordered = normalizeOrder(corners)
  if (!ordered.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) {
    return
  }
  return isValidQuad(ordered) ? ordered : undefined
}

/** The outermost lines may have been chosen wrongly: try neighboring grids. */
function shiftAndRefine(
  m: LineMap,
  corners: Corners,
  size: number,
  step = 3,
) {
  let best = refineInMap(m, corners, size, step)
  for (let round = 0; round < 3; round++) {
    const h = gridHomography(best.corners, size)
    const n = size - 1
    let next = best
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (dx === 0 && dy === 0) continue
        const c = [[dx, dy], [n + dx, dy], [n + dx, n + dy], [dx, n + dy]]
          .map(([x, y]) => transform(h, x, y)) as Corners
        if (!isValidQuad(c)) continue
        const score = gridScore(m, gridHomography(c, size), size)
        if (score > next.score) next = { corners: c, score }
      }
    }
    if (next === best) break
    best = refineInMap(m, next.corners, size, 2)
  }
  return best
}

/** Scores below this are not trustworthy */
export const MIN_SCORE = .12

/**
 * How much the lines go on outside of the grid. This is high if the grid is
 * only a part of a larger board.
 */
function overrun(m: LineMap, corners: Corners, size: number): number {
  const h = gridHomography(corners, size)
  const n = size - 1
  const sides = [0, 0, 0, 0]
  for (let i = 0; i < size; i++) {
    for (const t of [.3, .5, .7]) {
      const ends = [[i, -t], [i, n + t], [-t, i], [n + t, i]]
      ends.forEach(([x, y], side) => {
        const p = transform(h, x, y)
        sides[side] += sample(m, p.x, p.y) / (3 * size)
      })
    }
  }
  return Math.max(...sides)
}

/** Above this there is no need to look for light lines too */
const GOOD_FIT = .35

/** Finds the grid of a go board of one of the given sizes in the image. */
export function detectBoard(
  frame: Frame,
  sizes = SIZES,
): Detection | undefined {
  let best: Detection | undefined
  let bestFit = 0
  for (const light of [false, true]) {
    if (bestFit > GOOD_FIT) break
    const m = createLineMap(frame, light)
    const lines = houghLines(m, 90)
    if (lines.length < 10) continue
    const vps = vanishingPoints(lines, m.width)
    for (const size of sizes) {
      const r = detectSize(m, lines, vps, size)
      if (!r) continue
      const fit = r.score - overrun(m, r.corners, size)
      if (best && fit <= bestFit) continue
      best = {
        corners: scaleCorners(r.corners, 1 / m.scale),
        score: r.score,
        size,
        light,
      }
      bestFit = fit
    }
  }
  if (!best) return
  // The gaps next to light lines look like dark lines, and vice versa
  const other = refineCorners(
    frame,
    best.corners,
    best.size,
    undefined,
    !best.light,
  )
  return other.score > best.score ? other : best
}

function detectSize(
  m: LineMap,
  lines: Line[],
  vps: Vec3[],
  size: number,
): { corners: Corners; score: number } | undefined {
  const candidates: { corners: Corners; score: number }[] = []
  for (let i = 0; i < vps.length; i++) {
    for (let j = i + 1; j < vps.length; j++) {
      const corners = gridFromVanishingPoints(m, lines, vps[i], vps[j], size)
      if (!corners) continue
      const score = gridScore(m, gridHomography(corners, size), size)
      candidates.push({ corners, score })
    }
  }
  // Refining is slow, so only do it for the most promising ones
  const [best] = candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((c) => shiftAndRefine(m, c.corners, size))
    .sort((a, b) => b.score - a.score)
  if (!best || best.score < MIN_SCORE) return
  const margin = .02 * m.width
  const outside = best.corners.some((p) =>
    p.x < -margin || p.y < -margin || p.x > m.width + margin ||
    p.y > m.height + margin
  )
  return outside ? undefined : best
}
