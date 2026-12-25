import type { Context } from "@kt3k/cell"
import { type Game, moveColor, type Replay, replay } from "../go/game.ts"
import { BLACK } from "../go/rules.ts"
import { fromSgfPoint } from "../go/game.ts"
import { toSgf } from "../go/sgf.ts"
import { moveName } from "../speech.ts"
import { loadLocal, settings } from "../store.ts"
import { deleteGame, push, watchGame, type WatchState } from "../sync.ts"
import { boardSvg } from "./board_svg.ts"
import { barHtml, commentHtml, Evaluator } from "./evaluation.ts"
import { playersHtml, resultText, share } from "./html.ts"

export function GameView({ el, on, query, onUnmount }: Context) {
  const id = el.dataset.id!
  el.innerHTML = `
  <main class="page">
    <header class="flex items-center gap-3">
      <a class="btn" data-variant="ghost" href="#/">戻る</a>
      <span class="badge state" data-variant="secondary" role="status"></span>
    </header>
    <p class="message" hidden></p>
    <div class="content grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_18rem]" hidden>
      <div class="mx-auto flex w-full max-w-[calc(100dvh-10rem)] min-w-0 flex-col gap-3">
        <div class="diagram"></div>
        <div class="evaluation flex flex-col gap-1" hidden></div>
      </div>
      <div class="flex flex-col gap-4">
        <div>
          <h1 class="players text-lg font-semibold"></h1>
          <p class="info text-sm text-muted-foreground"></p>
        </div>
        <p class="position tabular-nums" aria-live="polite"></p>
        <input type="range" class="input slider w-full" min="0" step="1" aria-label="手数">
        <div class="button-group grid grid-cols-4">
          <button type="button" class="btn first" data-variant="outline" aria-label="最初へ">|◀</button>
          <button type="button" class="btn prev" data-variant="outline" aria-label="1手戻る">◀</button>
          <button type="button" class="btn next" data-variant="outline" aria-label="1手進む">▶</button>
          <button type="button" class="btn last" data-variant="outline" aria-label="最新へ">▶|</button>
        </div>
        <p class="captures text-sm text-muted-foreground"></p>
        <fieldset class="flex flex-wrap gap-x-6 gap-y-3">
          <legend class="sr-only">形勢の表示</legend>
          <label class="label">
            <input type="checkbox" role="switch" class="input show-bar">形勢バー
          </label>
          <label class="label">
            <input type="checkbox" role="switch" class="input show-comment">形勢の解説
          </label>
        </fieldset>
        <section class="commentary flex flex-col gap-2 text-sm" aria-label="形勢の解説" aria-live="polite" hidden></section>
        <p class="evaluation-note text-xs text-muted-foreground"></p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn share" data-variant="outline">共有</button>
          <button type="button" class="btn sgf" data-variant="outline">SGFを保存</button>
          <button type="button" class="btn delete" data-variant="ghost" hidden>削除</button>
        </div>
        <p class="feedback text-sm break-all" role="status"></p>
      </div>
    </div>
  </main>`

  let game: Game | undefined
  let replayed: Replay | undefined
  let index = 0
  let state: WatchState | undefined
  const slider = query<HTMLInputElement>(".slider")!
  const showBar = query<HTMLInputElement>(".show-bar")!
  const showComment = query<HTMLInputElement>(".show-comment")!
  showBar.checked = settings.evaluationBar
  showComment.checked = settings.commentary
  const own = loadLocal(id)
  query(".delete")!.hidden = !own

  const renderState = () => {
    const badge = query(".state")!
    badge.textContent = !game
      ? ""
      : game.status === "finished"
      ? "終局"
      : state === "connecting"
      ? "再接続中…"
      : "対局中"
    const message = query(".message")!
    message.hidden = !!game
    message.textContent = state === "not-found"
      ? "この棋譜は見つかりません。"
      : state === "deleted"
      ? "この棋譜は削除されました。"
      : settings.apiUrl
      ? "読み込み中…"
      : "同期サーバーが未設定のため表示できません。"
  }

  const renderEvaluation = () => {
    query(".evaluation")!.hidden = !showBar.checked
    query(".commentary")!.hidden = !showComment.checked
    const shown = showBar.checked || showComment.checked
    query(".evaluation-note")!.textContent = shown
      ? "囲碁AI「KataGo」の小型モデルが、日本ルールで先読みをせずに判断した目安です。"
      : "オンにすると、初回だけ約11MBのAIデータをダウンロードします。"
    if (!shown || !game || !replayed) return evaluator.stop()
    evaluator.want(game, index)
    if (showBar.checked) {
      query(".evaluation")!.innerHTML = barHtml(
        evaluator.get(game, index)?.analysis,
        evaluator.failed,
      )
    }
    if (showComment.checked) {
      const html = commentHtml(evaluator, game, replayed, index)
      const commentary = query(".commentary")!
      // Screen readers announce every change
      if (commentary.dataset.html !== html) {
        commentary.innerHTML = commentary.dataset.html = html
      }
    }
  }
  const evaluator = new Evaluator(renderEvaluation)
  onUnmount(() => evaluator.stop())

  const render = () => {
    renderState()
    query(".content")!.hidden = !game
    if (!game || !replayed) return
    const { moves, size } = game
    const move = moves[index - 1]
    query(".diagram")!.innerHTML = boardSvg(
      size,
      replayed.positions[index].stones,
      { last: move ? fromSgfPoint(move, size) : undefined },
    )
    slider.max = String(moves.length)
    slider.value = String(index)
    // Basecoat paints the part before the thumb up to here
    slider.style.setProperty(
      "--slider-value",
      `${moves.length ? index / moves.length * 100 : 0}%`,
    )
    query(".players")!.innerHTML = playersHtml(game)
    const date = new Date(game.createdAt).toLocaleDateString("ja-JP")
    query(".info")!.textContent = [
      date,
      `${size}路`,
      `コミ${game.komi}`,
      resultText(game.result),
    ].filter(Boolean).join("・")
    query(".position")!.textContent = `${index} / ${moves.length}手` +
      (index > 0 ? `　${moveName(game, index - 1)}` : "")
    let black = 0, white = 0
    for (let i = 0; i < index; i++) {
      const n = replayed.captures[i].length
      if (moveColor(game, i) === BLACK) black += n
      else white += n
    }
    query(".captures")!.textContent = `アゲハマ　黒 ${black}子・白 ${white}子`
    renderEvaluation()
  }

  const setGame = (g: Game) => {
    // This device may know more than the server
    if (game && g.rev < game.rev) return
    // Follow the game unless an earlier position is being looked at
    const follow = !game || index === game.moves.length
    game = g
    replayed = replay(g)
    index = follow ? g.moves.length : Math.min(index, g.moves.length)
    render()
  }
  const go = (i: number) => {
    if (!game) return
    index = Math.max(0, Math.min(game.moves.length, i))
    render()
  }

  if (own) setGame(own.game)
  // Finished games of this device are complete, there is nothing to wait for
  if (settings.apiUrl && own?.game.status !== "finished") {
    onUnmount(watchGame(id, setGame, (s) => {
      state = s
      if (s === "deleted") game = undefined
      render()
    }))
  }
  render()

  on("input", ".slider", () => go(Number(slider.value)))
  on("change", ".show-bar", () => {
    settings.evaluationBar = showBar.checked
    evaluator.failed = false
    renderEvaluation()
  })
  on("change", ".show-comment", () => {
    settings.commentary = showComment.checked
    evaluator.failed = false
    renderEvaluation()
  })
  on("click", ".first", () => go(0))
  on("click", ".prev", () => go(index - 1))
  on("click", ".next", () => go(index + 1))
  on("click", ".last", () => go(Infinity))
  const onKey = (e: KeyboardEvent) => {
    if (e.target === slider) return
    if (e.key === "ArrowLeft") go(index - 1)
    else if (e.key === "ArrowRight") go(index + 1)
  }
  document.addEventListener("keydown", onKey)
  onUnmount(() => document.removeEventListener("keydown", onKey))

  const feedback = (text: string) => query(".feedback")!.textContent = text
  on("click", ".share", async () => {
    if (own) push(id)
    feedback(await share("gocam の棋譜", location.href))
  })
  on("click", ".sgf", () => {
    if (!game) return
    const url = URL.createObjectURL(
      new Blob([toSgf(game)], { type: "application/x-go-sgf" }),
    )
    const a = document.createElement("a")
    a.href = url
    const date = new Date(game.createdAt).toISOString().slice(0, 10)
    a.download = `gocam-${date}-${id.slice(0, 6)}.sgf`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  })
  on("click", ".delete", async () => {
    if (!confirm("この棋譜を削除しますか？ 元には戻せません。")) return
    try {
      await deleteGame(id)
      location.hash = "#/"
    } catch {
      feedback("サーバーに接続できないため削除できませんでした。")
    }
  })
}
