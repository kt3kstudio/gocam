import { BLACK, EMPTY } from "../go/rules.ts"

const STARS: Record<number, number[]> = {
  9: [20, 24, 40, 56, 60],
  13: [42, 48, 84, 120, 126],
  19: [60, 66, 72, 174, 180, 186, 288, 294, 300],
}

/** Space around the grid, in units of the grid spacing */
const MARGIN = 1.35

const label = (x: number, y: number, n: number) =>
  `<text x="${x}" y="${y}" class="board-label">${n}</text>`

export function boardSvg(
  size: number,
  stones: Uint8Array,
  marks: { last?: number; mismatch?: number[] } = {},
): string {
  const n = size - 1
  let s =
    `<svg viewBox="${-MARGIN} ${-MARGIN} ${n + 2 * MARGIN} ${
      n + 2 * MARGIN
    }" class="board" role="img" aria-label="盤面">` +
    `<rect x="${-MARGIN}" y="${-MARGIN}" width="100%" height="100%" class="board-wood"/>`
  let d = ""
  for (let i = 0; i < size; i++) d += `M0 ${i}H${n}M${i} 0V${n}`
  s += `<path d="${d}" class="board-line"/>`
  for (const p of STARS[size] ?? []) {
    s += `<circle cx="${p % size}" cy="${
      Math.floor(p / size)
    }" r=".1" class="board-star"/>`
  }
  for (let i = 0; i < size; i++) {
    s += label(i, -.92, i + 1) + label(-.95, i, i + 1)
  }
  stones.forEach((v, p) => {
    if (v === EMPTY) return
    const x = p % size, y = Math.floor(p / size)
    const color = v === BLACK ? "black" : "white"
    s += `<circle cx="${x}" cy="${y}" r=".47" class="stone-${color}"/>`
    if (p === marks.last) {
      s += `<circle cx="${x}" cy="${y}" r=".2" class="last-on-${color}"/>`
    }
  })
  for (const p of marks.mismatch ?? []) {
    s += `<rect x="${p % size - .5}" y="${
      Math.floor(p / size) - .5
    }" width="1" height="1" class="board-mismatch"/>`
  }
  return s + "</svg>"
}

/** Returns the point at the position of a pointer event on the board. */
export function pointAt(
  svg: Element,
  e: { clientX: number; clientY: number },
  size: number,
): number | undefined {
  const r = svg.getBoundingClientRect()
  const span = size - 1 + 2 * MARGIN
  const x = Math.round((e.clientX - r.left) / r.width * span - MARGIN)
  const y = Math.round((e.clientY - r.top) / r.height * span - MARGIN)
  return x < 0 || y < 0 || x >= size || y >= size ? undefined : y * size + x
}
