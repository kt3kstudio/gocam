import { type Game, moveColor } from "./game.ts"
import { BLACK } from "./rules.ts"

const escape = (s: string) => s.replace(/[\\\]]/g, "\\$&")

export function toSgf(game: Game): string {
  const { setup } = game
  const date = new Date(game.createdAt).toISOString().slice(0, 10)
  let s = `(;GM[1]FF[4]CA[UTF-8]AP[gocam]SZ[${game.size}]KM[${game.komi}]` +
    `PB[${escape(game.black)}]PW[${escape(game.white)}]DT[${date}]`
  if (game.result) s += `RE[${game.result}]`
  if (setup.b.length > 1 && setup.w.length === 0) s += `HA[${setup.b.length}]`
  if (setup.b.length > 0) s += `AB${setup.b.map((p) => `[${p}]`).join("")}`
  if (setup.w.length > 0) s += `AW${setup.w.map((p) => `[${p}]`).join("")}`
  if (game.first === "w") s += "PL[W]"
  s += "\n"
  game.moves.forEach((m, i) => {
    s += `;${moveColor(game, i) === BLACK ? "B" : "W"}[${m}]`
    if (i % 10 === 9) s += "\n"
  })
  return s + ")\n"
}
