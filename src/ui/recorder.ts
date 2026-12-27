import type { Context } from "@kt3k/cell"
import { Camera, keepAwake } from "../camera.ts"
import {
  fromSgfPoint,
  type Game,
  moveColor,
  replay,
  toSgfPoint,
  withSetup,
} from "../go/game.ts"
import { BLACK, EMPTY, play, WHITE } from "../go/rules.ts"
import { Sampler } from "../sampler.ts"
import type { Reason } from "../sample.ts"
import { moveName, pointName, speak, stopSpeaking } from "../speech.ts"
import { loadLocal, saveLocal, settings } from "../store.ts"
import { push, type SyncStatus, syncStatus } from "../sync.ts"
import { Classifier, GLARE, UNKNOWN } from "../vision/classify.ts"
import { detectBoard, refineCorners, SIZES } from "../vision/detect.ts"
import {
  type Corners,
  type Frame,
  gridHomography,
  isValidQuad,
  transform,
} from "../vision/geometry.ts"
import { Locator } from "../vision/locator.ts"
import { Tracker } from "../vision/tracker.ts"
import { boardSvg, pointAt } from "./board_svg.ts"
import { playersHtml, share, shareImagesField } from "./html.ts"

const FRAME_MS = 150
/** Interval of the automatic board search */
const SEARCH_MS = 700
/** How long the board may be hidden or moving until this is reported */
const LOST_MS = 1500
/** A glare is reported until it is gone for this long */
const GLARE_MS = 3000

const SYNC_TEXT: Record<SyncStatus, string> = {
  off: "端末のみに保存",
  synced: "同期済み",
  syncing: "同期中…",
  offline: "オフライン（再接続待ち）",
  "key-required": "記録キーが必要です",
  rejected: "同期エラー",
}

const rotate = (c: Corners, n: number) =>
  c.map((_, i) => c[(i + n) % 4]) as Corners

export function Recorder({ el, on, query, onUnmount, subscribe }: Context) {
  const id = el.dataset.id!
  const local = loadLocal(id)
  if (!local || local.game.status === "finished") {
    location.replace(local ? `#/game/${id}` : "#/")
    return
  }
  let game = local.game

  el.innerHTML = `
  <main class="page">
    <header class="flex flex-wrap items-center gap-3">
      <a class="btn" data-variant="ghost" href="#/">戻る</a>
      <h1 class="min-w-0 flex-1 truncate font-semibold">${
    playersHtml(game)
  }</h1>
      <span class="badge sync" data-variant="secondary" role="status"></span>
    </header>
    <div class="grid items-start gap-4 md:grid-cols-2">
      <div class="flex min-w-0 flex-col gap-4">
        <div class="relative overflow-hidden rounded-md bg-black">
          <video class="block max-h-[60dvh] min-h-40 w-full object-contain" playsinline muted></video>
          <svg class="overlay" preserveAspectRatio="xMidYMid meet"></svg>
        </div>
        <p class="status" role="status">カメラを起動しています…</p>
        <div class="field" data-orientation="horizontal">
          <label for="size">碁盤の大きさ</label>
          <select class="select" id="size">${
    SIZES.map((n) => `<option value="${n}">${n}路</option>`).join("")
  }</select>
        </div>
        <div class="calibration flex flex-wrap gap-2">
          <button type="button" class="btn start" disabled>この位置で記録する</button>
          <button type="button" class="btn rotate" data-variant="outline" disabled>向きを回す</button>
          <button type="button" class="btn search" data-variant="outline">自動で探す</button>
          <button type="button" class="btn manual" data-variant="outline">四隅を手で合わせる</button>
          <div class="share-images w-full pt-2" hidden>${
    shareImagesField("share-images")
  }</div>
        </div>
      </div>
      <div class="flex min-w-0 flex-col gap-4">
        <div class="diagram mx-auto w-full max-w-[calc(100dvh-10rem)]"></div>
        <p class="position text-lg tabular-nums"></p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn undo" data-variant="outline">1手戻す</button>
          <button type="button" class="btn pass" data-variant="outline">パス</button>
          <button type="button" class="btn tap" data-variant="outline" aria-pressed="false">図で入力</button>
          <button type="button" class="btn voice" data-variant="outline" aria-pressed="false"></button>
          <button type="button" class="btn adjust" data-variant="outline" hidden>位置合わせ</button>
          <button type="button" class="btn share" data-variant="outline">観戦リンク</button>
          <button type="button" class="btn finish">終局</button>
        </div>
        <p class="feedback text-sm break-all" role="status"></p>
      </div>
    </div>
    <dialog class="dialog result" aria-labelledby="result-title">
      <form method="dialog">
        <header><h2 id="result-title">終局</h2></header>
        <section class="flex flex-col gap-4 py-4">
          <div class="field">
            <label for="result">結果</label>
            <select class="select w-full" id="result">
              <option value="B+R">黒の中押し勝ち</option>
              <option value="W+R">白の中押し勝ち</option>
              <option value="B+">黒の勝ち（目数を入力）</option>
              <option value="W+">白の勝ち（目数を入力）</option>
              <option value="0">持碁</option>
              <option value="">記録しない</option>
            </select>
          </div>
          <div class="field margin-field" hidden>
            <label for="margin">目数</label>
            <input class="input" id="margin" type="number" min="0.5" max="400" step="0.5" value="0.5">
          </div>
        </section>
        <footer>
          <button class="btn" data-variant="outline" value="cancel" formnovalidate>対局に戻る</button>
          <button class="btn" value="save">棋譜を保存</button>
        </footer>
      </form>
    </dialog>
  </main>`

  const video = query<HTMLVideoElement>("video")!
  const overlay = el.querySelector<SVGSVGElement>(".overlay")!
  const camera = new Camera(video)
  let tracker = new Tracker(game.size)
  const sampler = new Sampler(id)

  let recording = false
  /** The corners are placed by hand: do not search the board */
  let manual = false
  /** The size was chosen by hand: do not detect it */
  let sizeChosen = game.moves.length > 0
  /** Whether the lines of the board are light, once it is known */
  let lightLines: boolean | undefined
  let corners: Corners | undefined
  let frameSize = { width: 0, height: 0 }
  let classifier: Classifier | undefined
  let observed: Uint8Array | undefined
  let mismatch: number[] = []
  let tapInput = false
  let lastSearch = 0
  /** Finds the board again if it is moved while recording */
  let locator: Locator | undefined
  let lastGlare = -Infinity
  let mounted = true

  const status = (text: string) => {
    const s = query(".status")!
    if (s.textContent !== text) s.textContent = text
  }
  const feedback = (text: string) => query(".feedback")!.textContent = text

  // --- The game record ---

  const renderGame = () => {
    const { positions } = replay(game)
    const n = game.moves.length
    const move = game.moves[n - 1]
    query(".diagram")!.innerHTML = boardSvg(
      game.size,
      positions[n].stones,
      { last: move ? fromSgfPoint(move, game.size) : undefined, mismatch },
    )
    const turn = moveColor(game, n) === BLACK ? "黒番" : "白番"
    query(".position")!.textContent = n > 0
      ? `${n}手目　${moveName(game, n - 1)}　→ ${turn}`
      : `${turn}から始まります`
    query<HTMLButtonElement>(".undo")!.disabled = n === 0
    const size = query<HTMLSelectElement>("#size")!
    size.value = String(game.size)
    size.disabled = n > 0
  }

  const update = (changes: Partial<Game>) => {
    game = {
      ...game,
      ...changes,
      rev: game.rev + 1,
      updatedAt: Math.max(Date.now(), game.createdAt),
    }
    const current = loadLocal(id)
    if (!current) return
    try {
      saveLocal({ ...current, game })
    } catch {
      feedback("端末の保存容量が足りません。古い棋譜を削除してください。")
    }
    push(id)
    tracker.setGame(game)
    renderGame()
  }

  /** Only possible before the first move. The setup has to be read again. */
  const setSize = (size: number) => {
    if (size === game.size || game.moves.length > 0) return
    tracker = new Tracker(size)
    mismatch = []
    update({ size, setup: { b: [], w: [] }, first: "b" })
  }

  const addMoves = (moves: string[]) => {
    const first = game.moves.length
    update({ moves: [...game.moves, ...moves] })
    const { captures } = replay(game)
    moves.forEach((m, i) => {
      const color = moveColor(game, first + i) === BLACK ? "黒" : "白"
      const taken = captures[first + i].length
      speak(
        `${color}、${pointName(m)}` + (taken > 0 ? `、${taken}子取り` : ""),
      )
    })
  }

  const takeBack = (n: number) => {
    update({ moves: game.moves.slice(0, game.moves.length - n) })
    speak(`${n}手戻しました`)
  }

  /** Sends a picture together with the current record, unless turned off. */
  const sample = (reason: Reason, frame = camera.capture()) => {
    if (!recording || !frame || !corners) return
    if (frame.width !== frameSize.width || frame.height !== frameSize.height) {
      return
    }
    const { stones } = replay(game).positions[game.moves.length]
    sampler.take(
      frame,
      { reason, size: game.size, corners },
      stones,
      observed,
    ).catch((e) => console.warn("Could not send a picture", e))
  }

  // --- Calibration ---

  const setCorners = (
    c: Corners | undefined,
    { width, height } = frameSize,
  ) => {
    corners = c
    classifier = c && new Classifier(c, game.size, width, height)
    observed = undefined
    query<HTMLButtonElement>(".start")!.disabled = !c
    query<HTMLButtonElement>(".rotate")!.disabled = !c
    renderOverlay()
  }

  const renderOverlay = () => {
    const { width, height } = frameSize
    overlay.setAttribute("viewBox", `0 0 ${width || 1} ${height || 1}`)
    if (!corners || recording && !mismatch.length) {
      overlay.innerHTML = ""
      return
    }
    const h = gridHomography(corners, game.size)
    const n = game.size - 1
    const at = (x: number, y: number) => {
      const p = transform(h, x, y)
      return `${p.x.toFixed(1)} ${p.y.toFixed(1)}`
    }
    let d = ""
    for (let i = 0; i <= n; i++) {
      d += `M${at(i, 0)}L${at(i, n)}M${at(0, i)}L${at(n, i)}`
    }
    let s = `<path class="overlay-grid" d="${d}"/>`
    const r = Math.hypot(
      corners[2].x - corners[3].x,
      corners[2].y - corners[3].y,
    ) / n * .3
    observed?.forEach((v, p) => {
      if (v === EMPTY || v === UNKNOWN) return
      const q = transform(h, p % game.size, Math.floor(p / game.size))
      s +=
        `<circle class="overlay-stone" data-color="${v}" cx="${q.x}" cy="${q.y}" r="${r}"/>`
    })
    if (!recording) {
      corners.forEach((c, i) => {
        s +=
          `<circle class="overlay-corner" data-corner="${i}" cx="${c.x}" cy="${c.y}" r="${
            width / 32
          }"/>`
      })
      // Shows which corner becomes the top-left of the record
      const p = transform(h, 0, 0)
      s += `<text x="${p.x}" y="${p.y}" fill="#fff" font-size="${
        width / 40
      }" text-anchor="middle" dominant-baseline="central" pointer-events="none">1</text>`
    }
    overlay.innerHTML = s
  }

  const search = (frame: Frame) => {
    lastSearch = Date.now()
    const fixed = sizeChosen || game.moves.length > 0
    const found = detectBoard(frame, fixed ? [game.size] : SIZES)
    if (found) {
      setSize(found.size)
      lightLines = found.light
      setCorners(found.corners, frame)
    } else {
      status(
        "碁盤を探しています。碁盤全体が映るようにしてください。斜めからでも構いません。",
      )
    }
  }

  /** Aligns the camera orientation with the stones already recorded. */
  const alignOrientation = (frame: Frame) => {
    const { stones } = replay(game).positions[game.moves.length]
    if (!corners || !stones.some((v) => v !== EMPTY)) return
    let best = corners, bestScore = -1
    for (let i = 0; i < 4; i++) {
      const c = rotate(corners, i)
      const seen = new Classifier(c, game.size, frame.width, frame.height)
        .classify(frame)
      const score = seen.filter((v, p) => v !== EMPTY && v === stones[p]).length
      if (score > bestScore) {
        best = c
        bestScore = score
      }
    }
    if (best !== corners) setCorners(best, frame)
  }

  const setRecording = (v: boolean) => {
    recording = v
    mismatch = []
    query(".calibration")!.hidden = v
    query(".adjust")!.hidden = !v
    renderOverlay()
    renderGame()
  }

  const start = () => {
    const frame = camera.capture()
    if (!frame || !corners || !classifier) return
    const isNew = game.moves.length === 0 &&
      game.setup.b.length + game.setup.w.length === 0
    if (isNew) {
      const stones = classifier.classify(frame)
        .map((v) => v >= UNKNOWN ? EMPTY : v)
      update(withSetup(game, stones))
    } else {
      alignOrientation(frame)
      tracker.setGame(game)
    }
    locator = new Locator(
      corners,
      game.size,
      lightLines,
      frame.width,
      frame.height,
    )
    setRecording(true)
    status("記録中です。")
    observed = classifier.classify(frame)
    sample(manual ? "manual" : "start", frame)
    speak("記録を始めます")
  }

  // --- The main loop ---

  /** Reads the board while recording, wherever it is */
  const record = (frame: Frame, locator: Locator) => {
    const now = Date.now()
    const { stones } = replay(game).positions[game.moves.length]
    const before = locator.classifier
    const wasLost = locator.lostSince !== undefined
    const readable = locator.update(frame, stones, now)
    let reason: Reason | undefined
    if (readable) {
      observed = locator.classifier.classify(frame, stones)
      if (observed.some((v, p) => v === GLARE && stones[p] === EMPTY)) {
        lastGlare = now
        reason = "glare"
      }
      const r = tracker.update(observed, now)
      if (r?.undo) {
        takeBack(r.undo)
        reason = "correction"
      }
      if (r?.moves.length) {
        addMoves(r.moves.map((p) => toSgfPoint(p, game.size)))
      }
      let next = r?.mismatch ?? []
      if (next.length > 0 && mismatch.length === 0) {
        if (locator.reconsider(frame, stones)) next = []
        else {
          speak("盤面を確認してください")
          reason = "mismatch"
        }
      }
      if (next.join() !== mismatch.join()) {
        mismatch = next
        renderGame()
        renderOverlay()
      }
    }
    if (locator.classifier !== before) {
      corners = locator.corners
      classifier = locator.classifier
      renderOverlay()
      if (wasLost && readable) reason ??= "moved"
    }
    if (readable && !reason && sampler.isPeriodDue(now)) reason = "periodic"
    if (reason) sample(reason, frame)
    status(
      !readable && now - locator.lostSince! > LOST_MS
        ? "碁盤が隠れているか、動いています。碁盤全体が映ると、記録を続けます。"
        : mismatch.length > 0
        ? "赤い印の点が棋譜と合いません。石を直すか、「1手戻す」「図で入力」で棋譜を直してください。"
        : now - lastGlare < GLARE_MS
        ? "記録中です。照明の反射で読みにくい点があります。照明かカメラの角度を少し変えると確実です。"
        : "記録中です。",
    )
  }

  const step = () => {
    if (document.visibilityState !== "visible") return
    const frame = camera.capture()
    if (!frame) return
    if (
      frame.width !== frameSize.width || frame.height !== frameSize.height
    ) {
      // The device was rotated: the old corners are meaningless
      const interrupted = recording
      frameSize = { width: frame.width, height: frame.height }
      if (interrupted) setRecording(false)
      setCorners(undefined)
    }
    if (!classifier) {
      if (!manual && Date.now() - lastSearch > SEARCH_MS) search(frame)
      return
    }
    if (recording && locator) {
      record(frame, locator)
      return
    }
    observed = classifier.classify(frame)
    if (drag === undefined) renderOverlay()
    const count = (c: number) => observed!.filter((v) => v === c).length
    const b = count(BLACK), w = count(WHITE), glare = count(GLARE)
    status(
      "格子が碁盤の線に重なっているか確認してください。" +
        (b + w > 0 ? `いま盤上に 黒${b}子・白${w}子 が見えます。` : "") +
        (glare > 0
          ? `黄色の印の${glare}か所は照明の反射で読めません。照明かカメラの角度を少し変えてください。`
          : ""),
    )
  }

  // --- Events ---

  let drag: number | undefined
  const toFrame = (e: PointerEvent) => {
    const p = new DOMPoint(e.clientX, e.clientY)
      .matrixTransform(overlay.getScreenCTM()!.inverse())
    return {
      x: Math.max(0, Math.min(frameSize.width, p.x)),
      y: Math.max(0, Math.min(frameSize.height, p.y)),
    }
  }
  overlay.addEventListener("pointerdown", (e) => {
    const corner = (e.target as SVGElement).dataset.corner
    if (corner === undefined) return
    drag = Number(corner)
    manual = true
    overlay.setPointerCapture(e.pointerId)
  })
  overlay.addEventListener("pointermove", (e) => {
    if (drag === undefined || !corners) return
    const c = corners.slice() as Corners
    c[drag] = toFrame(e)
    if (isValidQuad(c)) setCorners(c)
  })
  const endDrag = () => {
    if (drag === undefined) return
    drag = undefined
    const frame = camera.capture()
    if (frame && corners) {
      const r = refineCorners(frame, corners, game.size)
      lightLines = r.light
      setCorners(r.corners, frame)
    }
  }
  overlay.addEventListener("pointerup", endDrag)
  overlay.addEventListener("pointercancel", endDrag)

  on("click", ".start", start)
  on("click", ".rotate", () => {
    if (corners) setCorners(rotate(corners, 1))
  })
  on("change", "#size", () => {
    sizeChosen = true
    manual = false
    lastSearch = 0
    setSize(Number(query<HTMLSelectElement>("#size")!.value))
    // The grid is different now, so it has to be found and confirmed again
    setRecording(false)
    setCorners(undefined)
  })
  on("click", ".search", () => {
    manual = false
    sizeChosen = false
    lastSearch = 0
    setCorners(undefined)
  })
  on("click", ".manual", () => {
    const { width: w, height: h } = frameSize
    if (!w) return
    manual = true
    if (!corners) {
      setCorners([
        { x: w * .3, y: h * .25 },
        { x: w * .7, y: h * .25 },
        { x: w * .8, y: h * .8 },
        { x: w * .2, y: h * .8 },
      ])
    }
    feedback(
      "水色の丸を、盤の線の四隅（碁盤の縁ではなく線の角）へ動かしてください。",
    )
  })
  on("click", ".adjust", () => {
    manual = true
    setRecording(false)
  })
  on("click", ".undo", () => {
    const last = game.moves.at(-1)
    if (last === undefined) return
    takeBack(1)
    // Otherwise the stone would be recorded again at once
    if (last) tracker.trustRecord(fromSgfPoint(last, game.size))
    sample("correction")
  })
  on("click", ".pass", () => addMoves([""]))
  on("click", ".tap", () => {
    tapInput = !tapInput
    query(".tap")!.setAttribute("aria-pressed", String(tapInput))
    query(".tap")!.dataset.variant = tapInput ? "secondary" : "outline"
    feedback(tapInput ? "図の交点をタップすると次の手になります。" : "")
  })
  on("click", ".diagram", (e) => {
    if (!tapInput) return
    const p = pointAt(query(".diagram svg")!, e, game.size)
    if (p === undefined) return
    const n = game.moves.length
    if (!play(replay(game).positions[n], moveColor(game, n), p)) {
      feedback("そこには打てません。")
      return
    }
    addMoves([toSgfPoint(p, game.size)])
    tracker.trustRecord(p)
    sample("correction")
  })
  const shareImages = query<HTMLInputElement>("#share-images")!
  shareImages.checked = settings.shareImages
  query(".share-images")!.hidden = !settings.apiUrl
  on("change", "#share-images", () => {
    settings.shareImages = shareImages.checked
  })
  const renderVoice = () => {
    query(".voice")!.textContent = settings.voice ? "音声オン" : "音声オフ"
    query(".voice")!.setAttribute("aria-pressed", String(settings.voice))
  }
  on("click", ".voice", () => {
    settings.voice = !settings.voice
    if (settings.voice) speak("音声オン")
    else stopSpeaking()
    renderVoice()
  })
  on("click", ".share", async () => {
    if (!settings.apiUrl) {
      feedback("観戦には同期サーバーの設定が必要です。")
      return
    }
    push(id)
    const url = new URL(`#/game/${id}`, location.href).href
    feedback(await share("囲碁の観戦", url))
  })

  const dialog = query<HTMLDialogElement>(".result")!
  const result = query<HTMLSelectElement>("#result")!
  on("click", ".finish", () => {
    dialog.returnValue = ""
    dialog.showModal()
  })
  on("change", "#result", () => {
    query(".margin-field")!.hidden = !/^[BW]\+$/.test(result.value)
  })
  dialog.addEventListener("close", () => {
    if (dialog.returnValue !== "save") return
    const margin = /^[BW]\+$/.test(result.value)
      ? String(Number(query<HTMLInputElement>("#margin")!.value))
      : ""
    update({ status: "finished", result: result.value + margin })
    speak("棋譜を保存しました")
    location.replace(`#/game/${id}`)
  })

  subscribe(syncStatus, (s) => query(".sync")!.textContent = SYNC_TEXT[s])
  query(".sync")!.textContent = SYNC_TEXT[syncStatus.get()]
  renderVoice()
  renderGame()
  push(id)

  let timer: number | undefined
  const loop = () => {
    if (!mounted) return
    try {
      step()
    } finally {
      timer = setTimeout(loop, FRAME_MS)
    }
  }
  const startCamera = async () => {
    try {
      await camera.start()
      if (mounted) loop()
    } catch (e) {
      const denied = (e as Error).name === "NotAllowedError"
      status(
        denied
          ? "カメラの使用が許可されていません。ブラウザーの設定で許可してから、もう一度開いてください。"
          : "カメラを使えません。ほかのアプリが使用中でないか確認してください。",
      )
    }
  }
  startCamera()
  // iOS ends the camera stream of apps in the background
  const revive = () => {
    if (document.visibilityState !== "visible" || camera.active) return
    if (video.srcObject) camera.start().catch(() => {})
  }
  document.addEventListener("visibilitychange", revive)
  const release = keepAwake()
  onUnmount(() => {
    mounted = false
    clearTimeout(timer)
    camera.stop()
    release()
    document.removeEventListener("visibilitychange", revive)
  })
}
