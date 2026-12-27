import { fromSgfPoint, type Game, moveColor, replay } from "../go/game.ts"
import { type Color, EMPTY, play, type Position } from "../go/rules.ts"
import { GLARE, UNKNOWN } from "./classify.ts"

/** How long a new stone has to be seen until it is recorded */
const MOVE_MS = 600
/** How long a removed or moved stone has to be seen until it is taken back */
const UNDO_MS = 4000
/** How long the board has to be inexplicable until it is reported */
const MISMATCH_MS = 6000
/** This many unreadable points are ignored: they tell nothing */
const MAX_UNKNOWN = 2
/** Upper limit of moves recorded at once, e.g. after a long occlusion */
const MAX_MOVES = 6

export interface TrackerResult {
  /** The number of moves to take back before adding `moves` */
  undo: number
  /** Points of the new moves */
  moves: number[]
  /** Points which contradict the record for a long time */
  mismatch: number[]
}

/**
 * Infers moves from a series of noisy board observations. An observation is
 * only accepted if it is stable and can be explained by legal moves, which
 * makes hands over the board harmless.
 */
export class Tracker {
  #seen: Uint8Array
  /** Since when each point is continuously seen in its current state */
  #since: Float64Array
  /**
   * States which may be seen although they contradict the record, until the
   * recorded state is seen. These are captured stones which are not yet
   * removed from the board, and manual corrections.
   */
  #pending = new Map<number, number>()
  #game: Game | undefined
  #positions: Position[] = []

  constructor(size: number) {
    this.#seen = new Uint8Array(size * size).fill(UNKNOWN)
    this.#since = new Float64Array(size * size)
  }

  /** Must be called whenever the record changed. */
  setGame(game: Game) {
    const { positions, captures } = replay(game)
    const n = game.moves.length
    const prev = this.#game?.moves
    const continued = prev && prev.length <= n &&
      prev.every((m, i) => m === game.moves[i])
    for (let i = continued ? prev.length : n; i < n; i++) {
      for (const p of captures[i]) {
        this.#pending.set(p, 3 - moveColor(game, i) as Color)
      }
      if (game.moves[i] !== "") {
        this.#pending.delete(fromSgfPoint(game.moves[i], game.size))
      }
    }
    for (const [p, v] of this.#pending) {
      if (positions[n].stones[p] === v) this.#pending.delete(p)
    }
    this.#game = game
    this.#positions = positions
  }

  /** Trusts the record at `p` more than what is currently seen there. */
  trustRecord(p: number) {
    const v = this.#seen[p]
    if (v < UNKNOWN && v !== this.#positions.at(-1)?.stones[p]) {
      this.#pending.set(p, v)
    }
  }

  update(observed: Uint8Array, now: number): TrackerResult | undefined {
    const game = this.#game
    if (!game) return
    const n = game.moves.length
    const current = this.#positions[n]
    observed.forEach((v, p) => {
      if (v !== this.#seen[p]) {
        this.#seen[p] = v
        this.#since[p] = now
      }
      // Ignore flickers and hands removing the neighboring stones
      if (
        this.#pending.has(p) && now - this.#since[p] >= MOVE_MS &&
        v === current.stones[p]
      ) this.#pending.delete(p)
    })
    const diff = this.#diff(current, this.#pending)
    if (diff.length === 0) return
    const age = now - Math.max(...diff.map((p) => this.#since[p]))
    if (age < MOVE_MS) return
    const moves = this.#explain(n, this.#pending)
    if (moves) return { undo: 0, moves, mismatch: [] }
    if (age < UNDO_MS) return
    for (let undo = 1; undo <= 2 && undo <= n; undo++) {
      const moves = this.#explain(n - undo, new Map())
      // Taking back one move also covers a stone shifted to another point
      if (moves && moves.length <= 2 - undo) {
        return { undo, moves, mismatch: [] }
      }
    }
    if (age < MISMATCH_MS) return
    return { undo: 0, moves: [], mismatch: diff }
  }

  #diff(pos: Position, pending: Map<number, number>): number[] {
    const res: number[] = []
    this.#seen.forEach((v, p) => {
      // Nothing can be told about points in a glare
      if (v === GLARE) return
      if (v !== pos.stones[p] && pending.get(p) !== v) res.push(p)
    })
    const known = res.filter((p) => this.#seen[p] !== UNKNOWN)
    return res.length - known.length <= MAX_UNKNOWN ? known : res
  }

  /**
   * Finds the moves leading from the position after `n` moves to the observed
   * one. Captured stones may still be on the board.
   */
  #explain(n: number, pending: Map<number, number>): number[] | undefined {
    const game = this.#game!
    let pos = this.#positions[n]
    const added: Record<number, number[]> = { 1: [], 2: [] }
    for (const p of this.#diff(pos, pending)) {
      const v = this.#seen[p]
      if (v === UNKNOWN) return
      if (v === EMPTY) continue
      if (pos.stones[p] !== EMPTY) return
      added[v].push(p)
    }
    const count = added[1].length + added[2].length
    if (count > MAX_MOVES) return
    for (const c of [1, 2]) {
      added[c].sort((a, b) => this.#since[a] - this.#since[b])
    }
    const left = new Map(pending)
    const moves: number[] = []
    for (let i = 0; i < count; i++) {
      const color = moveColor(game, n + i)
      const p = added[color].shift()
      if (p === undefined) return
      const r = play(pos, color, p)
      if (!r) return
      pos = r.pos
      moves.push(p)
      left.delete(p)
      for (const q of r.captured) left.set(q, 3 - color as Color)
    }
    return this.#diff(pos, left).length === 0 ? moves : undefined
  }
}
