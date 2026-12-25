import { fromSgfPoint, type Game, moveColor, replay } from "../go/game.ts"
import { BLACK, type Color, EMPTY, opponent } from "../go/rules.ts"
import { chainAt, findLadders } from "./ladder.ts"

const SPATIAL = 22
const GLOBAL = 19

/** What the evaluation of a position depends on */
export type Record = Pick<Game, "size" | "komi" | "setup" | "first" | "moves">

/**
 * The network's input for the position after all moves, for Japanese rules.
 * See NNInputs::fillRowV7 in KataGo, cpp/neuralnet/nninputs.cpp.
 */
export function features(record: Record) {
  const { size, komi, setup } = record
  const moves = record.moves.slice()
  // After two passes play is over: look at the position before them
  while (moves.length >= 2 && !moves.at(-1) && !moves.at(-2)) moves.length -= 2
  const { positions } = replay({ ...record, moves } as Game)
  const pos = positions.at(-1)!
  const player: Color = moveColor(record, moves.length)

  const spatial = new Float32Array(size * size * SPATIAL)
  const global = new Float32Array(GLOBAL)
  const set = (p: number, feature: number) => spatial[p * SPATIAL + feature] = 1

  pos.stones.forEach((s, p) => {
    set(p, 0)
    if (s === EMPTY) return
    set(p, s === player ? 1 : 2)
    const { length } = chainAt(pos, p).liberties
    if (length <= 3) set(p, 2 + length)
  })
  if (pos.ko >= 0) set(pos.ko, 6)

  const last = moves.slice(-5).reverse()
  last.forEach((m, i) => {
    if (m) set(fromSgfPoint(m, size), 9 + i)
    else global[i] = 1
  })

  for (const { chain, moves } of findLadders(pos)) {
    for (const p of chain.points) set(p, 14)
    if (pos.stones[chain.points[0]] === opponent(player)) {
      for (const m of moves) set(m, 17)
    }
  }
  for (const n of [1, 2]) {
    const earlier = positions[Math.max(0, positions.length - 1 - n)]
    for (const { chain } of findLadders(earlier)) {
      for (const p of chain.points) set(p, 14 + n)
    }
  }

  // Stones are counted as area by the network, which territory rules make up
  // for with one point per stone played
  let whiteKomi = komi + setup.b.length - setup.w.length
  moves.forEach((m, i) => {
    if (m) whiteKomi += moveColor(record, i) === BLACK ? 1 : -1
  })
  const limit = size * size + 20
  const own = player === BLACK ? -whiteKomi : whiteKomi
  global[5] = Math.max(-limit, Math.min(limit, own)) / 20
  global[9] = 1 // Territory scoring
  global[10] = 1 // No territory in seki
  if (moves.length > 0 && moves.at(-1) === "") global[14] = 1
  return { spatial, global, player }
}
