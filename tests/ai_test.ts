import { assert, assertAlmostEquals, assertEquals } from "@std/assert"
import { type Analysis, analyze, analyzeView } from "../src/ai/analysis.ts"
import { comment } from "../src/ai/commentary.ts"
import type { Record } from "../src/ai/features.ts"
import { findLadders } from "../src/ai/ladder.ts"
import { parseModel } from "../src/ai/model.ts"
import { type Game, replay } from "../src/go/game.ts"
import { BLACK, WHITE } from "../src/go/rules.ts"
import { MODEL_FILE } from "../src/analyzer.ts"
import expected from "./katago.json" with { type: "json" }

const file = await Deno.open(
  new URL(`../static/${MODEL_FILE}`, import.meta.url),
)
const model = parseModel(
  new Uint8Array(
    await new Response(
      file.readable.pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer(),
  ),
)

const points = (s: string) =>
  (s.match(/../g) ?? []).map((p) => p === "--" ? "" : p)

// The expected values are the output of "kata-raw-nn 0" of KataGo itself
for (const { size, komi, black, white, moves, wins, lead } of expected) {
  const record: Record = {
    size,
    komi,
    setup: { b: points(black), w: points(white) },
    first: "b",
    moves: points(moves),
  }
  Deno.test(`KataGo's evaluation: ${size}x${size}, move ${record.moves.length}, komi ${komi}`, () => {
    const a = analyze(model, record)
    assertAlmostEquals(a.blackWins, wins, .002)
    assertAlmostEquals(a.blackLead, lead, .03)
  })
}

const game = (part: Partial<Game>): Game => ({
  id: "a".repeat(14),
  size: 9,
  black: "",
  white: "",
  komi: 6.5,
  setup: { b: [], w: [] },
  first: "b",
  moves: [],
  status: "live",
  result: "",
  createdAt: 0,
  updatedAt: 0,
  rev: 1,
  ...part,
})

Deno.test("turned boards are turned back", () => {
  // Black has the left side, White the right side
  const rows = "abcdefghi".split("")
  const record = game({
    setup: {
      b: rows.flatMap((y) => ["c" + y, "d" + y]),
      w: rows.flatMap((y) => ["f" + y, "g" + y]),
    },
  })
  for (let view = 0; view < 8; view++) {
    const { ownership } = analyzeView(model, record, view)
    for (let y = 0; y < 9; y++) {
      assert(ownership[y * 9] > .8, `view ${view}`)
      assert(ownership[y * 9 + 8] < -.8, `view ${view}`)
    }
  }
})

Deno.test("ladders", () => {
  // White's stone at 3-3 escapes only when a friend waits on the diagonal
  const setup = { b: ["cb", "bc", "db"], w: ["cc"] }
  const at = (w: string[]) =>
    findLadders(replay(game({ setup: { ...setup, w } })).positions[0])
      .filter((l) => l.chain.points.includes(20))
  assertEquals(at(["cc"]).length, 1)
  assertEquals(at(["cc", "ff"]).length, 0)
})

const analysis = (part: Partial<Analysis>): Analysis => ({
  blackWins: .5,
  blackLead: 0,
  ownership: Array(81).fill(0),
  player: BLACK,
  policy: Array(81).fill(0),
  ...part,
})

Deno.test("commentary: an even game", () => {
  const g = game({})
  assertEquals(comment(g, replay(g), 0, analysis({})), [
    "形勢はほぼ互角です。",
    "次は黒番です。",
  ])
})

Deno.test("commentary: a mistake, areas, lost stones and candidates", () => {
  const g = game({ moves: ["aa", "ba", "ee", "ab"] })
  const now = analysis({
    blackWins: .2,
    blackLead: -8.3,
    ownership: Array(81).fill(-.9),
  })
  const before = analysis({ player: WHITE, blackWins: .8, blackLead: 4 })
  const policy = Array(81).fill(0)
  policy[2] = .5
  policy[20] = .2
  assertEquals(comment(g, replay(g), 4, { ...now, policy }, before), [
    "白が優勢です（勝率80%、白8.5目ほどのリード）。",
    "白1の2で1子を取りました。白1の2は形勢を大きく引き寄せる手になりました。",
    "ほぼ盤全体で白の勢力が強いです。",
    "次は黒番です。AIの候補は3の1、3の3。",
  ])
  const three = comment(g, replay(g), 3, { ...now, player: WHITE }, {
    ...before,
    player: BLACK,
  })
  assertEquals(three[1], "黒5の5は12目ほど損をしたかもしれません。")
  assert(!three.some((s) => s.includes("助かりにくそう")))
})

Deno.test("commentary: no next move after the end", () => {
  const g = game({ moves: ["ee"], status: "finished", result: "B+R" })
  const c = comment(g, replay(g), 1, analysis({ blackWins: 1, blackLead: 30 }))
  assertEquals(c, ["黒が勝勢です（勝率99%、黒30目ほどのリード）。"])
})
