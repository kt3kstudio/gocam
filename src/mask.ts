import {
  type Corners,
  type Frame,
  gridHomography,
  isValidQuad,
  transform,
} from "./vision/geometry.ts"

/** How far the visible part goes beyond the outermost lines, in grid units */
const MARGIN = 1.6
/** The width of the soft edge. A hard one would look like a grid line. */
const FADE = .8
const GRAY = 128

/**
 * Returns a copy of the image which shows only the board. Everything else is
 * painted over, since the surroundings are private.
 */
export function maskSurroundings(
  { width, height, data }: Frame,
  corners: Corners,
  size: number,
): Uint8ClampedArray<ArrayBuffer> | undefined {
  const h = gridHomography(corners, size)
  const a = -MARGIN, b = size - 1 + MARGIN
  const quad = [[a, a], [b, a], [b, b], [a, b]]
    .map(([x, y]) => transform(h, x, y)) as Corners
  if (!isValidQuad(quad)) return
  const center = {
    x: quad.reduce((s, p) => s + p.x, 0) / 4,
    y: quad.reduce((s, p) => s + p.y, 0) / 4,
  }
  // Half planes: the inside is where all of these are positive
  const edges = quad.map((p, i) => {
    const q = quad[(i + 1) % 4]
    const nx = p.y - q.y, ny = q.x - p.x
    const c = -(nx * p.x + ny * p.y)
    // 1 at the center, 0 at the edge
    const scale = 1 / (nx * center.x + ny * center.y + c)
    return [nx * scale, ny * scale, c * scale]
  })
  const fade = FADE / (size / 2 + MARGIN)
  const res = new Uint8ClampedArray(data)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let inside = Infinity
      for (const [nx, ny, c] of edges) {
        inside = Math.min(inside, nx * x + ny * y + c)
      }
      if (inside >= fade) continue
      const share = Math.max(0, inside / fade)
      const i = (y * width + x) * 4
      for (let k = i; k < i + 3; k++) {
        res[k] = GRAY + (data[k] - GRAY) * share
      }
      res[i + 3] = 255
    }
  }
  return res
}
