import type { Context } from "@kt3k/cell"
import { type GameSummary, summarize } from "../go/game.ts"
import { createLocalGame, listLocal, settings } from "../store.ts"
import { fetchGames, pushUnsynced } from "../sync.ts"
import { esc, playersHtml, resultText } from "./html.ts"

/** Live games without changes for this long are regarded as abandoned */
const ABANDONED_MS = 3 * 60 * 60 * 1000

const isLive = (g: GameSummary) =>
  g.status === "live" && Date.now() - g.updatedAt < ABANDONED_MS

function gameItem(g: GameSummary, own: boolean): string {
  const date = new Date(g.createdAt).toLocaleString("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
  })
  const state = g.status === "finished"
    ? resultText(g.result) || "終局"
    : isLive(g)
    ? "対局中"
    : "中断"
  const resume = own && g.status === "live"
    ? `<a class="btn" data-variant="outline" data-size="sm" href="#/record/${g.id}">記録を再開</a>`
    : ""
  return `<li class="flex items-center gap-3 border-b py-3 last:border-0">
    <a class="min-w-0 flex-1 hover:underline" href="#/game/${g.id}">
      <span class="block truncate font-medium">${playersHtml(g)}</span>
      <span class="block text-sm text-muted-foreground">${
    esc(date)
  }・${g.size}路・${g.moveCount}手</span>
    </a>
    <span class="badge" data-variant="${isLive(g) ? "default" : "secondary"}">${
    esc(state)
  }</span>
    ${resume}
  </li>`
}

export function Home({ el, on, query, onUnmount }: Context) {
  el.innerHTML = `
  <main class="page">
    <header class="flex items-center justify-between">
      <h1 class="text-2xl font-semibold">gocam</h1>
      <button type="button" class="btn open-settings" data-variant="ghost">設定</button>
    </header>
    <div class="grid items-start gap-6 md:grid-cols-[20rem_1fr]">
      <form class="card new-game">
        <header><h2>新しい対局を記録</h2></header>
        <section class="flex flex-col gap-4">
          <div class="field">
            <label for="black">黒番</label>
            <input class="input" id="black" name="black" maxlength="30" autocomplete="off">
          </div>
          <div class="field">
            <label for="white">白番</label>
            <input class="input" id="white" name="white" maxlength="30" autocomplete="off">
          </div>
          <div class="grid grid-cols-2 gap-4">
            <div class="field">
              <label for="size">碁盤</label>
              <select class="select w-full" id="size" name="size">
                <option value="19">19路</option>
                <option value="13">13路</option>
                <option value="9">9路</option>
              </select>
            </div>
            <div class="field">
              <label for="komi">コミ</label>
              <input class="input" id="komi" name="komi" type="number" step="0.5" min="-100" max="100" value="6.5" required>
            </div>
          </div>
        </section>
        <footer><button type="submit" class="btn w-full">カメラを開く</button></footer>
      </form>
      <div class="flex min-w-0 flex-col gap-6">
        <section class="live" hidden>
          <h2 class="font-semibold">対局中</h2>
          <ul class="live-list"></ul>
        </section>
        <section>
          <h2 class="font-semibold">これまでの棋譜</h2>
          <ul class="past-list"></ul>
          <p class="notice py-3 text-sm text-muted-foreground" role="status">読み込み中…</p>
          <button type="button" class="btn more" data-variant="outline" hidden>もっと見る</button>
        </section>
      </div>
    </div>
    <dialog class="dialog settings" aria-labelledby="settings-title">
      <form method="dialog">
        <header><h2 id="settings-title">設定</h2></header>
        <section class="flex flex-col gap-4 py-4">
          <div class="field">
            <label for="api">同期サーバーのURL</label>
            <input class="input" id="api" type="url" placeholder="${
    esc(settings.apiUrl) || "https://gocam.example.workers.dev"
  }">
          </div>
          <div class="field">
            <label for="key">記録キー</label>
            <input class="input" id="key" type="password" autocomplete="off">
            <p>サーバーに RECORDER_KEY を設定した場合に入力します。</p>
          </div>
        </section>
        <footer>
          <button class="btn" data-variant="outline" value="cancel" formnovalidate>キャンセル</button>
          <button class="btn" value="save">保存</button>
        </footer>
      </form>
    </dialog>
  </main>`

  let remote: GameSummary[] = []
  let next: string | null = null
  let mounted = true

  const render = (notice: string) => {
    const locals = listLocal()
    const own = new Set(locals.map((l) => l.game.id))
    // The state of this device is the newest one for its own games
    const games = new Map(remote.map((g) => [g.id, g]))
    for (const l of locals) games.set(l.game.id, summarize(l.game))
    const sorted = [...games.values()].sort((a, b) => b.createdAt - a.createdAt)
    const items = (gs: GameSummary[]) =>
      gs.map((g) => gameItem(g, own.has(g.id))).join("")
    const live = sorted.filter(isLive)
    const past = sorted.filter((g) => !isLive(g))
    query(".live")!.hidden = live.length === 0
    query(".live-list")!.innerHTML = items(live)
    query(".past-list")!.innerHTML = items(past)
    query(".notice")!.textContent = notice ||
      (past.length === 0 ? "終局した棋譜がここに並びます。" : "")
    query(".more")!.hidden = next === null
  }

  const load = async (before?: string) => {
    try {
      const page = await fetchGames(before)
      if (!mounted) return
      if (before) {
        remote.push(...page.games)
        next = page.next
      } else {
        // Keep the older pages which are already shown
        const fresh = new Set(page.games.map((g) => g.id))
        const oldest = page.games.at(-1)?.createdAt ?? 0
        const older = remote.filter((g) =>
          !fresh.has(g.id) && g.createdAt < oldest
        )
        if (older.length === 0) next = page.next
        remote = [...page.games, ...older]
      }
      render(
        settings.apiUrl
          ? ""
          : "同期サーバーが未設定です。棋譜はこの端末だけに保存されます。",
      )
    } catch {
      if (mounted) {
        render("サーバーに接続できません。この端末の棋譜だけを表示しています。")
      }
    }
  }

  render("読み込み中…")
  load()
  const timer = setInterval(() => {
    if (document.visibilityState === "visible") load()
  }, 15_000)
  onUnmount(() => {
    mounted = false
    clearInterval(timer)
  })

  on("click", ".more", () => {
    if (next) load(next)
  })

  on("submit", ".new-game", (e) => {
    e.preventDefault()
    const data = new FormData(e.target as HTMLFormElement)
    const { game } = createLocalGame({
      black: String(data.get("black")).trim(),
      white: String(data.get("white")).trim(),
      size: Number(data.get("size")),
      komi: Number(data.get("komi")),
    })
    location.hash = `#/record/${game.id}`
  })

  const dialog = query<HTMLDialogElement>(".settings")!
  on("click", ".open-settings", () => {
    query<HTMLInputElement>("#api")!.value = settings.apiOverride
    query<HTMLInputElement>("#key")!.value = settings.recorderKey
    dialog.returnValue = ""
    dialog.showModal()
  })
  dialog.addEventListener("close", () => {
    if (dialog.returnValue !== "save") return
    settings.apiOverride = query<HTMLInputElement>("#api")!.value.trim()
    settings.recorderKey = query<HTMLInputElement>("#key")!.value
    pushUnsynced()
    remote = []
    load()
  })
}
