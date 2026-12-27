import { assertEquals, assertThrows } from "@std/assert"
import {
  type Game,
  parseGame,
  replay,
  toSgfPoint,
  withSetup,
} from "../src/go/game.ts"
import { toSgf } from "../src/go/sgf.ts"
import { GLARE, UNKNOWN } from "../src/vision/classify.ts"
import { Tracker, type TrackerResult } from "../src/vision/tracker.ts"

const SIZE = 9
const at = (x: number, y: number) => y * SIZE + x

function newGame(moves: number[] = [], first: "b" | "w" = "b"): Game {
  return {
    id: "abcdefghijkl",
    size: SIZE,
    black: "黒",
    white: "白",
    komi: 6.5,
    setup: { b: [], w: [] },
    first,
    moves: moves.map((p) => toSgfPoint(p, SIZE)),
    status: "live",
    result: "",
    createdAt: 0,
    updatedAt: 0,
    rev: 1,
  }
}

/** Simulates the app: applies what the tracker reports to the game. */
class Table {
  now = 0
  board = new Uint8Array(SIZE * SIZE)
  tracker = new Tracker(SIZE)
  results: TrackerResult[] = []
  constructor(public game = newGame()) {
    this.board = replay(game).positions.at(-1)!.stones.slice()
    this.tracker.setGame(game)
  }
  wait(ms: number, view = this.board) {
    for (const end = this.now + ms; this.now < end; this.now += 100) {
      const r = this.tracker.update(view, this.now)
      if (!r) continue
      this.results.push(r)
      if (r.undo || r.moves.length) {
        const kept = this.game.moves.slice(0, this.game.moves.length - r.undo)
        this.game = {
          ...this.game,
          moves: [...kept, ...r.moves.map((p) => toSgfPoint(p, SIZE))],
        }
        this.tracker.setGame(this.game)
      }
    }
    return this
  }
  put(color: number, p: number) {
    this.board[p] = color
    return this
  }
  get moves() {
    return this.game.moves.join(" ")
  }
}

Deno.test("records alternating moves", () => {
  const t = new Table()
  t.wait(1000).put(1, at(2, 2)).wait(1000).put(2, at(6, 6)).wait(1000)
  assertEquals(t.moves, "cc gg")
})

Deno.test("does not record a stone which is seen only shortly", () => {
  const t = new Table()
  t.put(1, at(2, 2)).wait(300).put(0, at(2, 2)).wait(3000)
  assertEquals(t.moves, "")
})

Deno.test("records several moves made under a hand in order", () => {
  const t = new Table()
  t.put(1, at(1, 1)).wait(200).put(2, at(2, 2)).wait(200).put(1, at(0, 0))
    .wait(1500)
  assertEquals(t.moves, "bb cc aa")
})

Deno.test("waits while a hand hides stones", () => {
  const t = new Table(newGame([at(2, 2), at(6, 6), at(3, 3), at(5, 5)]))
  const view = t.board.slice()
  view[at(2, 2)] = view[at(3, 3)] = view[at(5, 5)] = UNKNOWN
  view[at(7, 7)] = 1
  t.wait(5000, view)
  assertEquals(t.moves, "cc gg dd ff")
  t.put(1, at(7, 7)).wait(1000)
  assertEquals(t.moves, "cc gg dd ff hh")
})

Deno.test("is not blocked by a few unreadable points", () => {
  const t = new Table()
  const view = t.board.slice()
  view[at(8, 8)] = UNKNOWN
  t.wait(1000, view)
  view[at(2, 2)] = 1
  t.wait(1000, view)
  assertEquals(t.moves, "cc")
  // A stone there is recorded once it can be read
  view[at(8, 8)] = 2
  t.wait(1000, view)
  assertEquals(t.moves, "cc ii")
})

Deno.test("handles captures even if the stones are removed late", () => {
  // White at the corner has one liberty left
  const t = new Table(newGame([at(1, 0), at(0, 0)]))
  t.put(1, at(0, 1)).wait(3000)
  assertEquals(t.moves, "ba aa ab")
  // White plays elsewhere before the captured stone is removed
  t.put(2, at(5, 5)).wait(1000)
  t.put(0, at(0, 0)).wait(10000)
  assertEquals(t.moves, "ba aa ab ff")
  assertEquals(t.results.length, 2)
})

Deno.test("handles stones removed before the capturing move", () => {
  const t = new Table(newGame([at(1, 0), at(0, 0)]))
  t.put(0, at(0, 0)).wait(1000).put(1, at(0, 1)).wait(1000)
  assertEquals(t.moves, "ba aa ab")
})

Deno.test("does not record two moves of the same color", () => {
  const t = new Table(newGame([at(2, 2)]))
  t.put(1, at(4, 4)).wait(8000)
  assertEquals(t.moves, "cc")
  assertEquals(t.results.at(-1)!.mismatch, [at(4, 4)])
})

Deno.test("takes back a move", () => {
  const t = new Table(newGame([at(2, 2), at(6, 6)]))
  t.put(0, at(6, 6)).wait(2000)
  assertEquals(t.moves, "cc gg")
  t.wait(3000)
  assertEquals(t.moves, "cc")
})

Deno.test("corrects a shifted stone", () => {
  const t = new Table(newGame([at(2, 2), at(6, 6)]))
  t.put(0, at(6, 6)).put(2, at(6, 5)).wait(5000)
  assertEquals(t.moves, "cc gf")
})

Deno.test("respects manual corrections until the board agrees", () => {
  const t = new Table()
  // A misread stone is taken back by hand
  t.put(1, at(3, 3)).wait(1000)
  assertEquals(t.moves, "dd")
  t.game = newGame()
  t.tracker.setGame(t.game)
  t.tracker.trustRecord(at(3, 3))
  t.wait(8000)
  assertEquals(t.moves, "")
  // An unreadable stone is added by hand
  t.put(0, at(3, 3)).wait(1000)
  t.game = newGame([at(4, 4)])
  t.tracker.setGame(t.game)
  t.tracker.trustRecord(at(4, 4))
  t.wait(8000)
  assertEquals(t.moves, "ee")
  t.put(1, at(4, 4)).wait(1000).put(2, at(3, 3)).wait(1000)
  assertEquals(t.moves, "ee dd")
})

Deno.test("does not take back moves when the board is cleared", () => {
  const moves = [0, 2, 4, 6, 8, 20, 22, 24, 26, 40]
  const t = new Table(newGame(moves))
  const expected = t.moves
  t.board.fill(0)
  t.wait(20000)
  assertEquals(t.moves, expected)
})

Deno.test("resumes from the current stones", () => {
  const board = new Uint8Array(SIZE * SIZE)
  board[at(2, 2)] = board[at(6, 6)] = 1
  const game = withSetup(newGame(), board)
  assertEquals(game.first, "w")
  const t = new Table(game)
  t.put(2, at(4, 4)).wait(1000)
  assertEquals(t.moves, "ee")
  const sgf = toSgf({ ...t.game, black: "a]b", result: "B+R" })
  assertEquals(
    sgf,
    "(;GM[1]FF[4]CA[UTF-8]AP[gocam]SZ[9]KM[6.5]PB[a\\]b]PW[白]DT[1970-01-01]" +
      "RE[B+R]HA[2]AB[cc][gg]PL[W]\n;W[ee])\n",
  )
})

Deno.test("rules: ko and suicide are illegal", () => {
  // Black takes a ko at (2,1); white may not retake at (1,1) at once
  const ko = [[1, 0], [2, 0], [0, 1], [3, 1], [1, 2], [2, 2], [8, 8], [1, 1], [
    2,
    1,
  ]].map(([x, y]) => at(x, y))
  assertEquals(replay(newGame(ko)).captures.at(-1), [at(1, 1)])
  assertThrows(() => replay(newGame([...ko, at(1, 1)])))
  replay(newGame([...ko, at(7, 7), at(6, 6), at(1, 1)]))
  assertThrows(() => replay(newGame([at(1, 0), at(8, 8), at(0, 1), at(0, 0)])))
})

Deno.test("parseGame rejects malformed games", () => {
  const g = newGame([at(2, 2)])
  assertEquals(parseGame(g), g)
  assertEquals(parseGame({ ...g, extra: "x" }), g)
  for (
    const bad of [
      { id: "../x" },
      { size: 5 },
      { moves: ["zz"] },
      { moves: ["cc", "cc"] },
      { black: "x".repeat(61) },
      { result: "<b>" },
      { setup: undefined },
      { rev: -1 },
    ]
  ) assertEquals(parseGame({ ...g, ...bad }), undefined, JSON.stringify(bad))
})

Deno.test("goes on although many points are in a glare", () => {
  const t = new Table().put(1, at(2, 2)).wait(1000)
  const view = () => t.board.map((v, p) => p % SIZE > 4 ? GLARE : v)
  t.wait(5000, view())
  t.put(2, at(3, 6)).wait(1000, view())
  assertEquals(t.moves, "cc dg")
  assertEquals(t.results.every((r) => !r.undo && !r.mismatch.length), true)
})

Deno.test("does not take back a recorded stone in a glare", () => {
  const t = new Table().put(1, at(2, 2)).wait(1000)
  t.wait(10000, t.board.map((v) => v ? GLARE : v))
  assertEquals(t.moves, "cc")
})
