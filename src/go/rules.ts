/** Point states. `Color` is only the two stone values. */
export const EMPTY = 0
export const BLACK = 1
export const WHITE = 2
export type Color = 1 | 2

export function opponent(c: Color): Color {
  return c === BLACK ? WHITE : BLACK
}

/** An immutable board position. */
export interface Position {
  size: number
  /** Row-major point states */
  stones: Uint8Array
  /** The point that may not be retaken immediately, or -1 */
  ko: number
}

export function emptyPosition(size: number): Position {
  return { size, stones: new Uint8Array(size * size), ko: -1 }
}

export function neighbors(p: number, size: number): number[] {
  const x = p % size
  const res: number[] = []
  if (x > 0) res.push(p - 1)
  if (x < size - 1) res.push(p + 1)
  if (p >= size) res.push(p - size)
  if (p < size * (size - 1)) res.push(p + size)
  return res
}

/** Returns the group at `p` and whether it has at least one liberty. */
function group(stones: Uint8Array, p: number, size: number) {
  const color = stones[p]
  const seen = new Set([p])
  const stack = [p]
  let alive = false
  while (stack.length > 0) {
    for (const n of neighbors(stack.pop()!, size)) {
      if (stones[n] === EMPTY) alive = true
      else if (stones[n] === color && !seen.has(n)) {
        seen.add(n)
        stack.push(n)
      }
    }
  }
  return { points: [...seen], alive }
}

/** Plays a stone. Returns undefined when the move is illegal. */
export function play(
  pos: Position,
  color: Color,
  p: number,
): { pos: Position; captured: number[] } | undefined {
  const { size } = pos
  if (pos.stones[p] !== EMPTY || p === pos.ko) return undefined
  const stones = pos.stones.slice()
  stones[p] = color
  const captured: number[] = []
  for (const n of neighbors(p, size)) {
    if (stones[n] !== opponent(color)) continue
    const g = group(stones, n, size)
    if (g.alive) continue
    for (const q of g.points) {
      stones[q] = EMPTY
      captured.push(q)
    }
  }
  const own = group(stones, p, size)
  if (!own.alive) return undefined
  const isKo = captured.length === 1 && own.points.length === 1 &&
    neighbors(p, size).filter((n) => stones[n] === EMPTY).length === 1
  return { pos: { size, stones, ko: isKo ? captured[0] : -1 }, captured }
}
