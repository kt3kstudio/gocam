import { fromSgfPoint, toSgfPoint } from "../go/game.ts"
import { BLACK, type Color } from "../go/rules.ts"
import { features, type Record } from "./features.ts"
import type { Model } from "./model.ts"
import { evaluate } from "./net.ts"

export interface Analysis {
  /** The probability that Black wins, from 0 to 1 */
  blackWins: number
  /** The points by which Black leads, komi included */
  blackLead: number
  /** From 1 (surely Black's) to -1 (surely White's) for each point */
  ownership: number[]
  /** The player to move, and how likely the network thinks each move is */
  player: Color
  policy: number[]
}

export function analyze(model: Model, record: Record): Analysis {
  const { size } = record
  const { spatial, global, player } = features(record)
  const out = evaluate(model, size, spatial, global)
  const sign = player === BLACK ? 1 : -1

  const [win, loss, none] = softmax([...out.result])
  const stride = spatial.length / (size * size)
  return {
    blackWins: (player === BLACK ? win : loss) + none / 2,
    blackLead: sign * out.score[2] * 20 * (1 - none),
    ownership: [...out.ownership].map((v) => sign * Math.tanh(v)),
    player,
    policy: softmax([...out.policy].map((v, p) =>
      // Occupied, or forbidden by a ko
      [1, 2, 6].some((f) => spatial[p * stride + f]) ? -Infinity : v
    )),
  }
}

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits)
  const e = logits.map((v) => max === -Infinity ? 0 : Math.exp(v - max))
  const sum = e.reduce((a, b) => a + b, 0)
  return e.map((v) => sum ? v / sum : 0)
}

/**
 * The network judges a mirrored or turned board slightly differently. The
 * average of a few of them is noticeably steadier.
 */
export const VIEWS = [0, 3, 5, 6]

function turn(p: number, size: number, view: number): number {
  let x = p % size, y = Math.floor(p / size)
  if (view & 1) x = size - 1 - x
  if (view & 2) y = size - 1 - y
  if (view & 4) [x, y] = [y, x]
  return y * size + x
}

/** Analyzes the board as it looks from one of the 8 views. */
export function analyzeView(
  model: Model,
  record: Record,
  view: number,
): Analysis {
  const { size } = record
  const point = (s: string) =>
    s && toSgfPoint(turn(fromSgfPoint(s, size), size, view), size)
  const a = analyze(model, {
    ...record,
    setup: { b: record.setup.b.map(point), w: record.setup.w.map(point) },
    moves: record.moves.map(point),
  })
  const back = (v: number[]) => v.map((_, p) => v[turn(p, size, view)])
  return { ...a, ownership: back(a.ownership), policy: back(a.policy) }
}

export function average(list: Analysis[]): Analysis {
  const mean = (f: (a: Analysis) => number) =>
    list.reduce((s, a) => s + f(a), 0) / list.length
  return {
    blackWins: mean((a) => a.blackWins),
    blackLead: mean((a) => a.blackLead),
    ownership: list[0].ownership.map((_, p) => mean((a) => a.ownership[p])),
    player: list[0].player,
    policy: list[0].policy.map((_, p) => mean((a) => a.policy[p])),
  }
}
