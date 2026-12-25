import type { Analysis } from "../ai/analysis.ts"
import { comment, leadText, percent } from "../ai/commentary.ts"
import type { Request, Response } from "../analyzer.ts"
import type { Game, Replay } from "../go/game.ts"

/** Evaluates the shown position in a worker, while it is wanted. */
export class Evaluator {
  #worker: Worker | undefined
  #known = new Map<string, { analysis: Analysis; done: boolean }>()
  #wanted = ""
  failed = false

  constructor(private onChange: () => void) {}

  static key(game: Game, index: number): string {
    const { size, komi, setup, first, moves } = game
    return JSON.stringify([size, komi, setup, first, moves.slice(0, index)])
  }

  get(game: Game, index: number) {
    return this.#known.get(Evaluator.key(game, index))
  }

  /** Asks for a position, and for the one before to compare it with. */
  want(game: Game, index: number) {
    const request: Request = [index, index - 1].filter((i) => i >= 0)
      .map((i) => {
        const { size, komi, setup, first, moves } = game
        return {
          key: Evaluator.key(game, i),
          record: { size, komi, setup, first, moves: moves.slice(0, i) },
        }
      })
      .filter(({ key }) => !this.#known.get(key)?.done)
    const wanted = request.map((r) => r.key).join()
    if (wanted === this.#wanted || this.failed) return
    this.#wanted = wanted
    this.#start().postMessage(request)
  }

  #start(): Worker {
    if (this.#worker) return this.#worker
    const worker = this.#worker = new Worker("analyzer.js", { type: "module" })
    const fail = () => {
      this.stop()
      this.failed = true
      this.onChange()
    }
    worker.onerror = fail
    worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if ("error" in data) return fail()
      const { key, analysis, done } = data
      this.#known.set(key, { analysis, done })
      this.onChange()
    }
    return worker
  }

  /** Frees the memory of the network. Results are kept. */
  stop() {
    this.#worker?.terminate()
    this.#worker = undefined
    this.#wanted = ""
    this.failed = false
  }
}

export function barHtml(a: Analysis | undefined, failed: boolean): string {
  if (!a) {
    const text = failed ? "形勢を計算できませんでした。" : "形勢を計算中…"
    return `<p class="text-sm text-muted-foreground">${text}</p>`
  }
  const black = percent(a.blackWins)
  const white = `${100 - parseInt(black)}%`
  const lead = leadText(a)
  const text = lead ? `${lead}リード` : "ほぼ互角"
  return `
  <div class="flex justify-between text-sm tabular-nums">
    <span>黒 ${black}</span><span>${text}</span><span>白 ${white}</span>
  </div>
  <div class="evaluation-bar" role="img"
    aria-label="勝率 黒${black}、白${white}。${text}">
    <div style="width: ${black}"></div>
  </div>`
}

export function commentHtml(
  evaluator: Evaluator,
  game: Game,
  replay: Replay,
  index: number,
): string {
  const now = evaluator.get(game, index)
  const before = index > 0 ? evaluator.get(game, index - 1) : undefined
  const paragraphs = evaluator.failed
    ? [
      "形勢を計算できませんでした。通信状態を確認して、もう一度オンにしてください。",
    ]
    // Wait for the final numbers, so that the text does not keep changing
    : now?.done
    ? comment(
      game,
      replay,
      index,
      now.analysis,
      before?.done ? before.analysis : undefined,
    )
    : ["形勢を計算中…"]
  return paragraphs.map((p) => `<p>${p}</p>`).join("")
}
