/** RGBA image. Compatible with the DOM `ImageData`. */
export interface Frame {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/**
 * Image positions of the outermost grid intersections, in the order of
 * top-left, top-right, bottom-right, bottom-left of the game record.
 */
export type Corners = [Point, Point, Point, Point]

/** Row-major 3x3 matrix */
export type Mat3 = number[]
export type Vec3 = [number, number, number]

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
    }
  }
  return r
}

export function apply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ]
}

export function transform(m: Mat3, x: number, y: number): Point {
  const [a, b, w] = apply(m, [x, y, 1])
  return { x: a / w, y: b / w }
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function invert(m: Mat3): Mat3 {
  const r0: Vec3 = [m[0], m[1], m[2]]
  const r1: Vec3 = [m[3], m[4], m[5]]
  const r2: Vec3 = [m[6], m[7], m[8]]
  const c0 = cross(r1, r2)
  const c1 = cross(r2, r0)
  const c2 = cross(r0, r1)
  const d = dot(r0, c0)
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]]
    .map((v) => v / d)
}

export function transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]
}

/** The homography mapping the unit square to the given corners. */
function squareTo([a, b, c, d]: Corners): Mat3 {
  const dx1 = b.x - c.x, dy1 = b.y - c.y
  const dx2 = d.x - c.x, dy2 = d.y - c.y
  const sx = a.x - b.x + c.x - d.x
  const sy = a.y - b.y + c.y - d.y
  const det = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / det
  const h = (dx1 * sy - sx * dy1) / det
  return [
    b.x - a.x + g * b.x,
    d.x - a.x + h * d.x,
    a.x,
    b.y - a.y + g * b.y,
    d.y - a.y + h * d.y,
    a.y,
    g,
    h,
    1,
  ]
}

/** The homography mapping grid coordinates (0..size-1) to the image. */
export function gridHomography(corners: Corners, size: number): Mat3 {
  const s = 1 / (size - 1)
  return mul(squareTo(corners), [s, 0, 0, 0, s, 0, 0, 0, 1])
}

/** True if the corners form a convex, clockwise (on screen) quadrilateral. */
export function isValidQuad(c: Corners): boolean {
  return c.every((p, i) => {
    const q = c[(i + 1) % 4], r = c[(i + 2) % 4]
    return (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) > 1e-6
  })
}

/** Projects 3D board coordinates. The unit is the grid spacing; z is up. */
export type Projector = (x: number, y: number, z: number) => Point

/**
 * Recovers the camera pose from the grid homography, assuming square pixels
 * and a centered principal point. This allows projecting points above the
 * board surface, where the visible part of a stone actually is.
 */
export function createProjector(
  h: Mat3,
  size: number,
  width: number,
  height: number,
): Projector {
  const cx = width / 2, cy = height / 2
  const m = mul([1, 0, -cx, 0, 1, -cy, 0, 0, 1], h)
  // Orthogonality and equal length of the two board axes give two linear
  // equations a * q + b = 0 for q = 1 / f^2.
  const a1 = m[0] * m[1] + m[3] * m[4], b1 = m[6] * m[7]
  const a2 = m[0] ** 2 + m[3] ** 2 - m[1] ** 2 - m[4] ** 2
  const b2 = m[6] ** 2 - m[7] ** 2
  const long = Math.max(width, height)
  let f = 1 / Math.sqrt(-(a1 * b1 + a2 * b2) / (a1 * a1 + a2 * a2))
  // Nearly frontal views do not determine f: use that of a typical phone
  if (!(f > 0.5 * long && f < 2.5 * long)) f = 0.8 * long
  const r1: Vec3 = [m[0] / f, m[3] / f, m[6]]
  const r2: Vec3 = [m[1] / f, m[4] / f, m[7]]
  const scale = Math.sqrt(Math.hypot(...r1) * Math.hypot(...r2))
  let up = cross(r1, r2).map((v) => v / scale) as Vec3
  const mid = (size - 1) / 2
  const [px, py, pw] = apply(m, [mid, mid, 1])
  // "up" is the normal which points to the camera
  if (dot(up, [px / f, py / f, pw]) * Math.sign(pw) > 0) {
    up = up.map((v) => -v) as Vec3
  }
  const s = Math.sign(pw)
  const ux = s * (up[0] * f + up[2] * cx)
  const uy = s * (up[1] * f + up[2] * cy)
  const uw = s * up[2]
  return (x, y, z) => {
    const w = h[6] * x + h[7] * y + h[8] + uw * z
    return {
      x: (h[0] * x + h[1] * y + h[2] + ux * z) / w,
      y: (h[3] * x + h[4] * y + h[5] + uy * z) / w,
    }
  }
}
