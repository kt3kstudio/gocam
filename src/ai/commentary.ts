import { fromSgfPoint, type Game, type Replay, toSgfPoint } from "../go/game.ts"
import { moveColor } from "../go/game.ts"
import { BLACK, type Color, EMPTY } from "../go/rules.ts"
import { moveName, pointName } from "../speech.ts"
import type { Analysis } from "./analysis.ts"
import { chainAt } from "./ladder.ts"

const colorName = (c: Color) => c === BLACK ? "黒" : "白"

/** The lead in points, rounded to a half. Undefined when it says nothing. */
export function leadText(a: Analysis): string | undefined {
  const points = Math.round(Math.abs(a.blackLead) * 2) / 2
  // Close games can be led in points by the side less likely to win
  if (points < 1 || a.blackLead > 0 !== a.blackWins > .5) return
  return `${a.blackLead > 0 ? "黒" : "白"}${points}目`
}

function situation(a: Analysis): string {
  const leader = a.blackWins >= .5 ? "黒" : "白"
  const wins = Math.max(a.blackWins, 1 - a.blackWins)
  const lead = leadText(a)
  const by = lead ? `、${lead}ほどのリード` : ""
  if (wins < .58) return "形勢はほぼ互角です。"
  const how = wins < .7 ? "やや優勢" : wins < .9 ? "優勢" : "勝勢"
  return `${leader}が${how}です（勝率${percent(wins)}${by}）。`
}

/** Never claims certainty */
export const percent = (p: number) =>
  `${Math.max(1, Math.min(99, Math.round(p * 100)))}%`

const REGIONS = [
  ["左上", "上辺", "右上"],
  ["左辺", "中央", "右辺"],
  ["左下", "下辺", "右下"],
]

function regionOf(p: number, size: number): string {
  const edge = Math.floor(size / 3)
  const part = (v: number) => v < edge ? 0 : v >= size - edge ? 2 : 1
  return REGIONS[part(Math.floor(p / size))][part(p % size)]
}

function lastMove(
  game: Game,
  captured: number,
  index: number,
  now: Analysis,
  before: Analysis | undefined,
): string {
  const move = game.moves[index - 1]
  const name = moveName(game, index - 1).replace(" ", "")
  const color = moveColor(game, index - 1)
  if (move === "") return `${colorName(color)}がパスしました。`
  let text = captured > 0 ? `${name}で${captured}子を取りました。` : ""
  if (!before) return text
  const sign = color === BLACK ? 1 : -1
  const points = sign * (now.blackLead - before.blackLead)
  const wins = sign * (now.blackWins - before.blackWins)
  // Smaller changes are within the error of the evaluation
  if (points <= -5 && wins <= -.1) {
    text += `${name}は${Math.round(-points)}目ほど損をしたかもしれません。`
  } else if (points >= 5 && wins >= .1) {
    text += `${name}は形勢を大きく引き寄せる手になりました。`
  } else if (
    before.policy[fromSgfPoint(move, game.size)] === Math.max(...before.policy)
  ) {
    text += `${name}はAIの第一候補と同じ手です。`
  }
  return text
}

/** Which side has which parts of the board */
function areas(size: number, a: Analysis): string {
  const sums = new Map<string, { sum: number; n: number }>()
  a.ownership.forEach((v, p) => {
    const r = regionOf(p, size)
    const s = sums.get(r) ?? { sum: 0, n: 0 }
    sums.set(r, { sum: s.sum + v, n: s.n + 1 })
  })
  const of = (sign: number) =>
    [...sums].filter(([_, s]) => sign * s.sum / s.n > .5).map(([r]) => r)
  for (const [color, sign] of [["黒", 1], ["白", -1]] as const) {
    if (of(sign).length >= 8) return `ほぼ盤全体で${color}の勢力が強いです。`
  }
  const parts = [["黒", of(1)] as const, ["白", of(-1)] as const]
    .filter(([_, r]) => r.length > 0)
    .map(([c, r]) => `${c}は${r.join("・")}`)
  return parts.length > 0 ? `${parts.join("、")}で勢力が強いです。` : ""
}

/** Stones which are likely lost, or whose fate is open */
function groups(pos: Replay["positions"][number], a: Analysis): string[] {
  const seen = new Set<number>()
  const lost = new Map<string, number>(), open = new Map<string, number>()
  pos.stones.forEach((s, p) => {
    if (s === EMPTY || seen.has(p)) return
    const { points } = chainAt(pos, p)
    for (const q of points) seen.add(q)
    const sign = s === BLACK ? 1 : -1
    const safety = sign * points.reduce((n, q) => n + a.ownership[q], 0) /
      points.length
    const list = safety < -.6 ? lost : Math.abs(safety) < .3 ? open : undefined
    if (!list) return
    const key = `${regionOf(p, pos.size)}の${colorName(s as Color)}`
    list.set(key, (list.get(key) ?? 0) + points.length)
  })
  const largest = (m: Map<string, number>) =>
    [...m].filter(([_, n]) => n >= 2).toSorted((x, y) => y[1] - x[1])
      .slice(0, 2).map(([name, n]) => `${name}${n}子`).join("、")
  // The same name twice would read as a contradiction
  for (const name of lost.keys()) open.delete(name)
  const l = largest(lost), o = largest(open)
  return [
    l && `${l}は助かりにくそうです。`,
    o && `${o}は生き死にがまだはっきりしません。`,
  ]
}

function next(size: number, a: Analysis): string {
  const moves = a.policy.map((v, p) => ({ v, p })).filter(({ v }) => v >= .1)
    .toSorted((x, y) => y.v - x.v).slice(0, 3)
    .map(({ p }) => pointName(toSgfPoint(p, size)))
  return `次は${colorName(a.player)}番です。` +
    (moves.length > 0 ? `AIの候補は${moves.join("、")}。` : "")
}

/** Describes the position after `index` moves in a few sentences. */
export function comment(
  game: Game,
  replay: Replay,
  index: number,
  now: Analysis,
  before?: Analysis,
): string[] {
  const ended = game.status === "finished" && index === game.moves.length
  return [
    situation(now),
    index > 0 &&
    lastMove(game, replay.captures[index - 1].length, index, now, before),
    areas(game.size, now),
    ...groups(replay.positions[index], now),
    !ended && next(game.size, now),
  ].filter((s) => !!s) as string[]
}
