import { BLACK, EMPTY, WHITE } from "../go/rules.ts"
import {
  type Corners,
  createProjector,
  type Frame,
  gridHomography,
  invert,
  type Point,
  transform,
} from "./geometry.ts"

/** Neither a stone nor an empty point; typically a hand is there. */
export const UNKNOWN = 3

/** Height of the visible center of a stone, in units of the grid spacing */
const STONE_HEIGHT = .2
const SAMPLE_RADIUS = .3

/**
 * Pixels which show the board this close to a grid line are ignored if there
 * is no stone. Light lines would look like a white stone, the more so since
 * video compression smears their color.
 */
const LINE_MARGIN = .11

const DISC: Point[] = [{ x: 0, y: 0 }]
for (const [r, n] of [[.35, 8], [.6, 14], [.8, 20], [1, 26]]) {
  for (let i = 0; i < n; i++) {
    const a = (i + r) * 2 * Math.PI / n
    DISC.push({
      x: Math.cos(a) * r * SAMPLE_RADIUS,
      y: Math.sin(a) * r * SAMPLE_RADIUS,
    })
  }
}

/**
 * The look of the bare board. Stones have no color of their own, so they are
 * told apart from the board by its color, whatever it is.
 */
interface Surface {
  /** The strongest and the weakest color channel of the board (0..2) */
  high: number
  low: number
  /** Brightness of the strongest channel per point */
  brightness: number[]
  /** Weakest / strongest channel per point: 1 = gray, 0 = vivid */
  grayness: number[]
}

/** The offset makes noise in dark pixels harmless. */
const ratio = (d: Uint8ClampedArray, i: number, low: number, high: number) =>
  (d[i + low] + 4) / (d[i + high] + 4)

/** Colors opposite to that of the board, e.g. skin on a blue board */
const MAX_OPPOSITE = 1.4

/** Reads the stones on the board from camera frames. */
export class Classifier {
  /** Image positions of the sampled pixels per point */
  #samples: Point[][] = []
  /** Image positions of the cell centers, where the bare board is visible */
  #cells: (Point & { col: number; row: number })[] = []
  #last: { brightness: number; grayness: number } | undefined

  constructor(
    corners: Corners,
    readonly size: number,
    readonly width: number,
    readonly height: number,
  ) {
    const h = gridHomography(corners, size)
    const toGrid = invert(h)
    const project = createProjector(h, size, width, height)
    const isOnLine = ({ x, y }: Point) => {
      const g = transform(toGrid, x, y)
      return Math.abs(g.x - Math.round(g.x)) < LINE_MARGIN ||
        Math.abs(g.y - Math.round(g.y)) < LINE_MARGIN
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        this.#samples.push(
          DISC.map((d) => project(x + d.x, y + d.y, STONE_HEIGHT))
            .filter((p) => !isOnLine(p)),
        )
        if (x < size - 1 && y < size - 1) {
          for (const [dx, dy] of [[.5, .5], [.3, .5], [.7, .5], [.5, .7]]) {
            const p = project(x + dx, y + dy, 0)
            this.#cells.push({ ...p, col: x + dx, row: y + dy })
          }
        }
      }
    }
  }

  /** Returns the state of each point, including `UNKNOWN`. */
  classify(frame: Frame): Uint8Array {
    const { size } = this
    const board = this.#estimateSurface(frame)
    const res = new Uint8Array(size * size).fill(UNKNOWN)
    if (!board) return res
    const { data } = frame
    const { low, high } = board
    this.#samples.forEach((points, p) => {
      const brightness = board.brightness[p], grayness = board.grayness[p]
      // On pale boards white stones stand out less
      const minWhite = Math.min(1.5, Math.max(1.15, 2.25 - 1.7 * grayness))
      let black = 0, white = 0, foreign = 0, total = 0
      for (const pt of points) {
        const i = this.#index(pt)
        if (i < 0) continue
        total++
        const l = data[i + high] / brightness
        // Relative to the board, this does not depend on the light's color
        const r = ratio(data, i, low, high)
        const gray = r / grayness
        // On vivid boards noise alone changes the ratio a lot
        const isGray = r - grayness > .15 * (1 - grayness)
        if (l < .42 || l < .6 && isGray && gray > 1.3) black++
        else if (r > MAX_OPPOSITE) foreign++
        else if (l > .65 && isGray && gray > 1.2 && gray * l > minWhite) white++
      }
      if (total < points.length / 2) return
      const b = black / total, w = white / total
      if (b > .6) res[p] = BLACK
      else if (w > .6) res[p] = WHITE
      else if (b + w + foreign / total < .4) res[p] = EMPTY
    })
    return res
  }

  #index({ x, y }: Point): number {
    const px = Math.round(x), py = Math.round(y)
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return -1
    return (py * this.width + px) * 4
  }

  /** Estimates how the bare board looks around each point. */
  #estimateSurface({ data }: Frame): Surface | undefined {
    const { size } = this
    const cells = this.#cells.flatMap((c) => {
      const i = this.#index(c)
      if (i < 0) return []
      const max = Math.max(data[i], data[i + 1], data[i + 2])
      const min = Math.min(data[i], data[i + 1], data[i + 2])
      return { i, col: c.col, row: c.row, max, gray: (min + 4) / (max + 4) }
    })
    if (cells.length < size * size) return
    const quantile = (a: number[], q: number) =>
      a.sort((x, y) => x - y)[Math.floor((a.length - 1) * q)]
    // Dark pixels have unreliable colors
    const bright = quantile(cells.map((c) => c.max), .9)
    const lit = cells.filter((c) => c.max > bright * .3)
    // The most colorful parts are the board, not stones
    const vivid = quantile(lit.map((c) => c.gray), .1)
    let bare = lit.filter((c) => c.gray < vivid + .35 * Math.max(.2, 1 - vivid))
    const typical = quantile(bare.map((c) => c.max), .6)
    bare = bare.filter((c) => c.max > typical * .5)

    const sums = [0, 1, 2].map((ch) =>
      bare.reduce((sum, c) => sum + data[c.i + ch], 0)
    )
    const high = sums.indexOf(Math.max(...sums))
    const low = sums.indexOf(Math.min(...sums))
    if (high === low) return
    const surface = bare.map((c) => ({
      col: c.col,
      row: c.row,
      brightness: data[c.i + high],
      grayness: ratio(data, c.i, low, high),
    }))
    if (bare.length > cells.length * .05) {
      this.#last = {
        brightness: quantile(surface.map((c) => c.brightness), .5),
        grayness: quantile(surface.map((c) => c.grayness), .5),
      }
    }
    const prior = this.#last
    if (!prior) return
    const res: Surface = { high, low, brightness: [], grayness: [] }
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        // The prior keeps the estimate stable where stones hide the board
        let n = 2
        let brightness = prior.brightness * n, grayness = prior.grayness * n
        for (const c of surface) {
          if (Math.abs(c.col - col) > 2.5 || Math.abs(c.row - row) > 2.5) {
            continue
          }
          n++
          brightness += c.brightness
          grayness += c.grayness
        }
        res.brightness.push(brightness / n)
        res.grayness.push(grayness / n)
      }
    }
    return res
  }
}
