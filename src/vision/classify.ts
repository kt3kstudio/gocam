import { BLACK, EMPTY, WHITE } from "../go/rules.ts"
import {
  type Corners,
  createProjector,
  type Frame,
  gridHomography,
  type Point,
} from "./geometry.ts"

/** Neither a stone nor an empty point; typically a hand is there. */
export const UNKNOWN = 3

/** Height of the visible center of a stone, in units of the grid spacing */
const STONE_HEIGHT = .2
const SAMPLE_RADIUS = .3

const DISC: Point[] = [{ x: 0, y: 0 }]
for (const [r, n] of [[.4, 6], [.72, 11], [1, 16]]) {
  for (let i = 0; i < n; i++) {
    const a = (i + r) * 2 * Math.PI / n
    DISC.push({
      x: Math.cos(a) * r * SAMPLE_RADIUS,
      y: Math.sin(a) * r * SAMPLE_RADIUS,
    })
  }
}

/** Brightness and blue/red ratio of the bare board */
interface Wood {
  y: number
  br: number
}

const luminance = (d: Uint8ClampedArray, i: number) =>
  d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11
const blueRed = (d: Uint8ClampedArray, i: number) => (d[i + 2] + 4) / (d[i] + 4)

/** Reads the stones on the board from camera frames. */
export class Classifier {
  /** Image positions of the sampled pixels per point */
  #samples: Point[][] = []
  /** Image positions of the cell centers, where the bare board is visible */
  #cells: (Point & { col: number; row: number })[] = []
  #lastWood: Wood | undefined

  constructor(
    corners: Corners,
    readonly size: number,
    readonly width: number,
    readonly height: number,
  ) {
    const project = createProjector(
      gridHomography(corners, size),
      size,
      width,
      height,
    )
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        this.#samples.push(
          DISC.map((d) => project(x + d.x, y + d.y, STONE_HEIGHT)),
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
    const wood = this.#estimateWood(frame)
    const res = new Uint8Array(size * size).fill(UNKNOWN)
    if (!wood) return res
    const { data } = frame
    this.#samples.forEach((points, p) => {
      const ref = wood[p]
      // On pale boards white stones stand out less
      const minWhite = Math.min(1.5, Math.max(1.15, 2.25 - 1.7 * ref.br))
      let black = 0, white = 0, total = 0
      for (const pt of points) {
        const i = this.#index(pt)
        if (i < 0) continue
        total++
        const l = luminance(data, i) / ref.y
        // Stones reflect all colors evenly while wood absorbs blue. The ratio
        // to the bare board does not depend on the color of the light.
        const neutral = blueRed(data, i) / ref.br
        if (l < .42 || l < .6 && neutral > 1.3) black++
        else if (l > .65 && neutral > 1.2 && neutral * l > minWhite) white++
      }
      if (total < points.length / 2) return
      const b = black / total, w = white / total
      if (b > .6) res[p] = BLACK
      else if (w > .6) res[p] = WHITE
      else if (b + w < .4) res[p] = EMPTY
    })
    return res
  }

  #index({ x, y }: Point): number {
    const px = Math.round(x), py = Math.round(y)
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return -1
    return (py * this.width + px) * 4
  }

  /** Estimates how the bare board looks around each point. */
  #estimateWood({ data }: Frame): Wood[] | undefined {
    const { size } = this
    const cells: (Wood & { col: number; row: number })[] = []
    for (const c of this.#cells) {
      const i = this.#index(c)
      if (i < 0) continue
      cells.push({
        y: luminance(data, i),
        br: blueRed(data, i),
        col: c.col,
        row: c.row,
      })
    }
    if (cells.length < size * size) return
    const quantile = (a: number[], q: number) =>
      a.sort((x, y) => x - y)[Math.floor((a.length - 1) * q)]
    // Dark pixels have unreliable colors
    const bright = quantile(cells.map((c) => c.y), .9)
    const lit = cells.filter((c) => c.y > bright * .3)
    const br = quantile(lit.map((c) => c.br), .1)
    let bare = lit.filter((c) => c.br < br + .35 * Math.max(.2, 1 - br))
    const y = quantile(bare.map((c) => c.y), .6)
    bare = bare.filter((c) => c.y > y * .5)
    let global: Wood | undefined
    if (bare.length > cells.length * .05) {
      global = {
        y: quantile(bare.map((c) => c.y), .5),
        br: quantile(bare.map((c) => c.br), .5),
      }
      this.#lastWood = global
    } else {
      global = this.#lastWood
    }
    if (!global) return
    const res: Wood[] = []
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        // The prior keeps the estimate stable where stones hide the board
        let n = 2, sy = global.y * n, sbr = global.br * n
        for (const c of bare) {
          if (Math.abs(c.col - col) > 2.5 || Math.abs(c.row - row) > 2.5) {
            continue
          }
          n++
          sy += c.y
          sbr += c.br
        }
        res.push({ y: sy / n, br: sbr / n })
      }
    }
    return res
  }
}
