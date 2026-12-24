import {
  BLACK,
  type Color,
  EMPTY,
  emptyPosition,
  opponent,
  play,
  type Position,
  WHITE,
} from "./rules.ts"

/** A game record. This is the unit of storage and of synchronization. */
export interface Game {
  id: string
  size: number
  black: string
  white: string
  komi: number
  /** Stones on the board before the first move (SGF points) */
  setup: { b: string[]; w: string[] }
  /** The color of the first move */
  first: "b" | "w"
  /** SGF points. The empty string is a pass. Colors alternate from `first`. */
  moves: string[]
  status: "live" | "finished"
  /** SGF result such as "B+R" or "W+3.5". Empty when unknown. */
  result: string
  /** Epoch milliseconds */
  createdAt: number
  updatedAt: number
  /** Incremented on every change */
  rev: number
}

export type GameSummary =
  & Pick<
    Game,
    | "id"
    | "size"
    | "black"
    | "white"
    | "status"
    | "result"
    | "createdAt"
    | "updatedAt"
  >
  & { moveCount: number }

const A = "a".charCodeAt(0)

export function toSgfPoint(p: number, size: number): string {
  return String.fromCharCode(A + p % size, A + Math.floor(p / size))
}

export function fromSgfPoint(s: string, size: number): number {
  return (s.charCodeAt(1) - A) * size + s.charCodeAt(0) - A
}

export function moveColor(game: Pick<Game, "first">, index: number): Color {
  const first: Color = game.first === "b" ? BLACK : WHITE
  return index % 2 === 0 ? first : opponent(first)
}

export interface Replay {
  /** positions[n] is the position after n moves */
  positions: Position[]
  /** Points captured by move n (0-based) */
  captures: number[][]
}

/** Replays the whole game. Throws if it contains an illegal move. */
export function replay(game: Game): Replay {
  let pos = emptyPosition(game.size)
  for (const s of game.setup.b) pos.stones[fromSgfPoint(s, game.size)] = BLACK
  for (const s of game.setup.w) pos.stones[fromSgfPoint(s, game.size)] = WHITE
  const positions = [pos]
  const captures: number[][] = []
  game.moves.forEach((m, i) => {
    if (m === "") {
      pos = { ...pos, ko: -1 }
      captures.push([])
    } else {
      const r = play(pos, moveColor(game, i), fromSgfPoint(m, game.size))
      if (!r) throw new Error(`Illegal move ${i + 1}: ${m}`)
      pos = r.pos
      captures.push(r.captured)
    }
    positions.push(pos)
  })
  return { positions, captures }
}

/** Uses the stones already on the board (e.g. a handicap) as the start. */
export function withSetup(game: Game, stones: Uint8Array): Game {
  const b: string[] = []
  const w: string[] = []
  stones.forEach((s, p) => {
    if (s === EMPTY) return
    ;(s === BLACK ? b : w).push(toSgfPoint(p, game.size))
  })
  return { ...game, setup: { b, w }, first: b.length > w.length ? "w" : "b" }
}

export function summarize(g: Game): GameSummary {
  const { id, size, black, white, status, result, createdAt, updatedAt } = g
  return {
    id,
    size,
    black,
    white,
    status,
    result,
    createdAt,
    updatedAt,
    moveCount: g.moves.length,
  }
}

export const ID_PATTERN = /^[a-z0-9]{12,32}$/

/** Validates untrusted input. Returns undefined if it is not a proper game. */
export function parseGame(v: unknown): Game | undefined {
  if (typeof v !== "object" || v === null) return
  const g = v as Game
  const int = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0
  const text = (s: unknown) => typeof s === "string" && s.length <= 60
  if (typeof g.id !== "string" || !ID_PATTERN.test(g.id)) return
  if (![9, 13, 19].includes(g.size)) return
  if (!text(g.black) || !text(g.white)) return
  if (typeof g.komi !== "number" || !(Math.abs(g.komi) <= 400)) return
  if (g.first !== "b" && g.first !== "w") return
  if (g.status !== "live" && g.status !== "finished") return
  if (
    typeof g.result !== "string" ||
    !/^([BW]\+(R|T|F|\d{1,3}(\.\d{1,2})?)?|0|Void)?$/.test(g.result)
  ) return
  if (!int(g.createdAt) || !int(g.updatedAt) || !int(g.rev)) return
  const last = String.fromCharCode(A + g.size - 1)
  const point = new RegExp(`^[a-${last}]{2}$`)
  const points = (a: unknown) =>
    Array.isArray(a) && a.length <= 400 &&
    a.every((s) => typeof s === "string" && point.test(s))
  if (!points(g.setup?.b) || !points(g.setup?.w)) return
  if (
    !Array.isArray(g.moves) || g.moves.length > 1000 ||
    !g.moves.every((m) => m === "" || typeof m === "string" && point.test(m))
  ) return
  const game: Game = {
    id: g.id,
    size: g.size,
    black: g.black,
    white: g.white,
    komi: g.komi,
    setup: { b: [...g.setup.b], w: [...g.setup.w] },
    first: g.first,
    moves: [...g.moves],
    status: g.status,
    result: g.result,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    rev: g.rev,
  }
  try {
    replay(game)
  } catch {
    return
  }
  return game
}
