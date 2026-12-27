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
/** The board mirrors a lamp there, which hides whether there is a stone. */
export const GLARE = 4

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

/** Where to look for a grid line: across it, at several places along it */
interface Segment {
  center: Point[]
  sides: Point[]
}

/** What tells a white stone from the reflection of a lamp at a point */
interface Surroundings {
  /** The bare board diagonally next to the point */
  cells: Point[][]
  /** The grid lines halfway to the next points, which no stone covers */
  between: Segment[]
  /** The grid lines at the point itself, which a stone covers */
  own: Segment[]
}

/** How well a grid covers the lines of the image */
export interface Alignment {
  /** The share of the visible lines between the points */
  inside: number
  /** The share of lines which go on beyond the most exceeded edge */
  outside: number
}

/** The least difference between a line and the board, in color levels */
const MIN_CONTRAST = 8

/** Reads the stones on the board from camera frames. */
export class Classifier {
  /** Image positions of the sampled pixels per point */
  #samples: Point[][] = []
  /** Image positions of the cell centers, where the bare board is visible */
  #cells: (Point & { col: number; row: number })[] = []
  #surroundings: Surroundings[] = []
  /** Where the lines would continue beyond each edge of the grid */
  #outside: Segment[][] = []
  /** How empty points looked in the glare, to notice stones put there */
  #glared = new Map<number, { inner: number[]; cells: number[] }>()
  #last: { brightness: number; grayness: number } | undefined
  /** Weakest / strongest channel of white things in the light of the room */
  #white = 1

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
    const segment = (x: number, y: number, along: number[], isRow: boolean) => {
      const at = (across: number) =>
        along.map((t) =>
          isRow ? project(x + t, y + across, 0) : project(x + across, y + t, 0)
        )
      return {
        center: [-.05, 0, .05].flatMap(at),
        sides: [-.2, -.15, .15, .2].flatMap(at),
      }
    }
    const inside = (v: number) => v > 0 && v < size - 1
    const surroundings = (x: number, y: number): Surroundings => {
      const cells: Point[][] = []
      for (const [dx, dy] of [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]]) {
        const cx = x + dx, cy = y + dy
        if (!inside(cx) || !inside(cy)) continue
        // Stones hide what is behind them: look at the middle of the gap
        const p = project(cx, cy, STONE_HEIGHT)
        const g = transform(toGrid, p.x, p.y)
        const mx = (cx + g.x) / 2, my = (cy + g.y) / 2
        cells.push(
          [[0, 0], [.06, 0], [-.06, 0], [0, .06], [0, -.06]]
            .map(([u, v]) => project(mx + u, my + v, 0)),
        )
      }
      const between: Segment[] = []
      const gap = [-.08, -.04, 0, .04, .08]
      for (const d of [-.5, .5]) {
        if (inside(x + d)) between.push(segment(x + d, y, gap, true))
        if (inside(y + d)) between.push(segment(x, y + d, gap, false))
      }
      const own = [[-.28, -.22, -.16], [.16, .22, .28]].flatMap((t) => [
        segment(x, y, t, true),
        segment(x, y, t, false),
      ])
      return { cells, between, own }
    }
    const all = Array.from({ length: size }, (_, i) => i)
    const beyond = [-.08, -.04, 0, .04, .08]
    for (const d of [-.45, size - .55]) {
      this.#outside.push(
        all.map((i) => segment(d, i, beyond, true)),
        all.map((i) => segment(i, d, beyond, false)),
      )
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        this.#surroundings.push(surroundings(x, y))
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

  /**
   * Returns the state of each point, including `UNKNOWN` and `GLARE`.
   * @param record The stones according to the record. If it is given, stones
   *   put into a glare are recognized by the change.
   */
  classify(frame: Frame, record?: Uint8Array): Uint8Array {
    const { size } = this
    const board = this.#estimateSurface(frame)
    const res = new Uint8Array(size * size).fill(UNKNOWN)
    if (!board) return res
    const { data } = frame
    const { low, high } = board
    this.#white = this.#estimateWhite(frame, board)
    this.#samples.forEach((points, p) => {
      const brightness = board.brightness[p]
      const grayness = board.grayness[p] / this.#white
      // On pale boards white stones stand out less
      const minWhite = Math.min(1.5, Math.max(1.15, 2.25 - 1.7 * grayness))
      let black = 0, white = 0, foreign = 0, total = 0
      for (const pt of points) {
        const i = this.#index(pt)
        if (i < 0) continue
        total++
        const l = data[i + high] / brightness
        // Relative to the board, this does not depend on the light's color
        const r = ratio(data, i, low, high) / this.#white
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
      if (res[p] === WHITE || res[p] === UNKNOWN && w > foreign / total) {
        res[p] = this.#checkGlare(frame, board, p, res[p])
        if (res[p] === GLARE && record?.[p] === EMPTY) {
          if (this.#hasChanged(frame, board.low, p)) res[p] = WHITE
        } else this.#glared.delete(p)
      }
    })
    return res
  }

  #mean(data: Uint8ClampedArray, points: Point[], channels: number[]) {
    let sum = 0, n = 0
    for (const pt of points) {
      const i = this.#index(pt)
      if (i < 0) continue
      for (const c of channels) sum += data[i + c]
      n += channels.length
    }
    return n ? sum / n : 0
  }

  /** How much lighter the grid line is than the board next to it */
  #contrast(data: Uint8ClampedArray, s: Segment): number {
    const side = this.#mean(data, s.sides, [0, 1, 2])
    const n = s.center.length / 3
    // The line may be off by a pixel
    const values = [0, 1, 2].map((k) =>
      this.#mean(data, s.center.slice(k * n, (k + 1) * n), [0, 1, 2]) - side
    )
    return values.reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a)
  }

  /** Tells whether the grid is still where it is expected. This is fast. */
  align({ data }: Frame): Alignment {
    const inside = this.#surroundings.flatMap(({ between }) =>
      between.map((s) => this.#contrast(data, s))
    )
    const sign = Math.sign(inside.reduce((a, b) => a + Math.sign(b), 0)) || 1
    const share = (values: number[]) =>
      values.filter((v) => v * sign > MIN_CONTRAST).length / values.length
    return {
      inside: share(inside),
      outside: Math.max(
        ...this.#outside.map((side) =>
          share(side.map((s) => this.#contrast(data, s)))
        ),
      ),
    }
  }

  /** Whether the point changed since it was first seen, but not the board. */
  #hasChanged({ data }: Frame, low: number, p: number): boolean {
    const read = (points: Point[]) =>
      points.map((pt) => data[Math.max(0, this.#index(pt)) + low])
    const inner = read(this.#samples[p])
    const cells = this.#surroundings[p].cells.map((c) =>
      read(c).reduce((a, b) => a + b, 0) / c.length
    )
    const before = this.#glared.get(p)
    if (!before) {
      this.#glared.set(p, { inner, cells })
      return false
    }
    const changed = (a: number[], b: number[], by: number) =>
      a.filter((v, i) => Math.abs(v - b[i]) > by).length / a.length
    // Otherwise the lamp or the exposure changed: start again
    if (changed(cells, before.cells, 8) > .5) {
      this.#glared.set(p, { inner, cells })
      return false
    }
    return changed(inner, before.inner, 12) > .6
  }

  /**
   * A lamp mirrored by the board looks white like a stone. But it also covers
   * the board around the point, and adds light to the grid lines and to the
   * board alike, so that the lines remain visible.
   */
  #checkGlare(
    { data }: Frame,
    { low, high }: Surface,
    p: number,
    state: number,
  ): number {
    const last = this.#last!
    const mean = (points: Point[], channels: number[]) =>
      this.#mean(data, points, channels)
    const { cells, between, own } = this.#surroundings[p]
    const lows = cells.map((c) => mean(c, [low]))
    const highs = cells.map((c) => mean(c, [high]))
    /** 0 = like a stone, 1 = like the board */
    const colorOf = (l: number, h: number) =>
      (this.#white - (l + 4) / (h + 4)) / (this.#white - last.grayness)
    const glared = highs.filter((h, i) =>
      h > last.brightness * .9 &&
      colorOf(lows[i], h) < .75
    )
    if (glared.length === 0) return state

    const contrast = (s: Segment) => this.#contrast(data, s)
    const expected = between.map(contrast)
      .reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a, 0)
    const ratios = own.map((s) => contrast(s) / (expected || 1))
      .sort((a, b) => a - b)
    const visible = (ratios[1] + ratios[2]) / 2
    const inner = mean(this.#samples[p], [low])
    const innerHigh = mean(this.#samples[p], [high])
    const color = colorOf(inner, innerHigh)
    const glare = glared.reduce((a, b) => a + b, 0) / glared.length
    // Glare makes the board brighter than a stone, which mirrors less of it
    const isDarker = innerHigh < glare - 20 && color < .3 &&
      (visible < .35 || Math.abs(expected) < 25)
    if (color < .3 && innerHigh < glare * .62) return BLACK
    if (state === WHITE && isDarker) return WHITE
    const max = lows.toSorted((a, b) => b - a)[lows.length > 2 ? 1 : 0]
    if (
      Math.abs(expected) > 12 && visible > .6 && inner < Math.max(...lows) + 15
    ) return EMPTY
    if (state !== WHITE) return GLARE

    if (max < 200 * this.#white && Math.max(...lows) < 215 * this.#white) {
      if (inner > max + 15 && visible < .45 && color < .1) return WHITE
      // The lines are clear except where the stone is
      if (Math.abs(expected) > 40 && Math.abs(visible) < .2) return WHITE
    }
    if (lows.length === 4 && inner < Math.min(...lows) - 10) return WHITE
    // A single bright cell may also be a stone in front of the board
    if (glared.length === 1 && cells.length > 1 && visible < .35) return state
    return GLARE
  }

  /** White stones and mirrored lamps have the color of the light. */
  #estimateWhite({ data }: Frame, { low, high }: Surface): number {
    const { brightness, grayness } = this.#last!
    const ratios: number[] = []
    for (const points of this.#samples) {
      for (const pt of points) {
        const i = this.#index(pt)
        if (i < 0 || data[i + high] < brightness * .8) continue
        const r = ratio(data, i, low, high)
        if (r - grayness > .3 * (1 - grayness)) ratios.push(r)
      }
    }
    if (ratios.length < this.#samples[0].length / 2) return 1
    ratios.sort((a, b) => a - b)
    return Math.min(1, ratios[Math.floor(ratios.length * .8)])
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
        // The light has the same color everywhere: more gray is a reflection
        res.grayness.push(
          Math.min(grayness / n, prior.grayness + .1 * (1 - prior.grayness)),
        )
      }
    }
    return res
  }
}
