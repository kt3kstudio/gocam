import {
  type Color,
  EMPTY,
  neighbors,
  opponent,
  play,
  type Position,
} from "../go/rules.ts"

export interface Chain {
  points: number[]
  liberties: number[]
}

export function chainAt(pos: Position, p: number): Chain {
  const color = pos.stones[p]
  const seen = new Uint8Array(pos.stones.length)
  const points = [p], liberties: number[] = []
  seen[p] = 1
  for (let i = 0; i < points.length; i++) {
    for (const n of neighbors(points[i], pos.size)) {
      if (seen[n]) continue
      if (pos.stones[n] === color) points.push(n)
      else if (pos.stones[n] === EMPTY) liberties.push(n)
      else continue
      seen[n] = 1
    }
  }
  return { points, liberties }
}

/** The moves which capture a chain in atari next to `chain` */
function rescues(pos: Position, chain: Chain, enemy: Color): number[] {
  const moves = new Set<number>()
  const seen = new Set<number>()
  for (const p of chain.points) {
    for (const n of neighbors(p, pos.size)) {
      if (pos.stones[n] !== enemy || seen.has(n)) continue
      const c = chainAt(pos, n)
      for (const q of c.points) seen.add(q)
      if (c.liberties.length === 1) moves.add(c.liberties[0])
    }
  }
  return [...moves]
}

/** Would `color` take a single stone back and forth at `p`? */
function isKoMouth(pos: Position, p: number, color: Color): boolean {
  const ns = neighbors(p, pos.size)
  if (ns.some((n) => pos.stones[n] !== opponent(color))) return false
  const atari = ns.map((n) => chainAt(pos, n))
    .filter((c) => c.liberties.length === 1)
  return atari.length === 1 && atari[0].points.length === 1
}

const emptyAround = (pos: Position, p: number) =>
  neighbors(p, pos.size).filter((n) => pos.stones[n] === EMPTY).length

const MAX_NODES = 25000
const MAX_DEPTH = 500

/** Can the chain in atari at `p` be captured although it moves first? */
function isCaptured(start: Position, p: number): boolean {
  const own = start.stones[p] as Color
  const enemy = opponent(own)
  let nodes = 0

  const defend = (pos: Position, depth: number): boolean => {
    const chain = chainAt(pos, p)
    // Assume that every ko works for the defender
    if (chain.liberties.length >= 2 || pos.ko >= 0) return false
    const moves = new Set([
      ...rescues(pos, chain, enemy),
      ...chain.liberties,
    ])
    for (const m of moves) {
      const next = play(pos, own, m)
      if (next && !attack(next.pos, depth + 1)) return false
    }
    return true
  }
  const attack = (pos: Position, depth: number): boolean => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return false
    const chain = chainAt(pos, p)
    if (chain.liberties.length <= 1) return true
    if (chain.liberties.length >= 3) return false
    let moves = chain.liberties
    const [a, b] = moves
    const free = moves.map((m) => emptyAround(pos, m))
    if (
      free[0] === 0 && free[1] === 0 && isKoMouth(pos, a, enemy) &&
      isKoMouth(pos, b, enemy) && rescues(pos, chain, enemy).length === 0 &&
      moves.every((m) => {
        const next = play(pos, own, m)
        return !next || chainAt(next.pos, m).liberties.length <= 2
      })
    ) return true
    if (!neighbors(a, pos.size).includes(b)) {
      // The defender escapes to a point with three free neighbors
      moves = moves.filter((_, i) => free[1 - i] < 3)
    }
    moves = moves.toSorted((m, n) => emptyAround(pos, n) - emptyAround(pos, m))
    for (const m of moves) {
      const next = play(pos, enemy, m)
      if (next && defend(next.pos, depth + 1)) return true
      if (nodes > MAX_NODES) return false
    }
    return false
  }
  const res = defend({ ...start, ko: -1 }, 0)
  return res && nodes <= MAX_NODES
}

export interface Ladder {
  chain: Chain
  /** The moves which start the ladder, when it has not started yet */
  moves: number[]
}

/** All chains which can be captured by a ladder */
export function findLadders(pos: Position): Ladder[] {
  const seen = new Uint8Array(pos.stones.length)
  const res: Ladder[] = []
  pos.stones.forEach((s, p) => {
    if (s === EMPTY || seen[p]) return
    const chain = chainAt(pos, p)
    for (const q of chain.points) seen[q] = 1
    if (chain.liberties.length === 1) {
      if (isCaptured(pos, p)) res.push({ chain, moves: [] })
    } else if (chain.liberties.length === 2) {
      const moves = chain.liberties.filter((m) => {
        const next = play(pos, opponent(s as Color), m)
        return next && isCaptured(next.pos, p)
      })
      if (moves.length > 0) res.push({ chain, moves })
    }
  })
  return res
}
