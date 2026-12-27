import type { Context } from "@kt3k/cell"
import { REASONS, type StoredSample } from "../sample.ts"
import { settings } from "../store.ts"
import {
  type Corners,
  gridHomography,
  invert,
  isValidQuad,
  transform,
} from "../vision/geometry.ts"

const request = (path: string, init: RequestInit = {}) =>
  fetch(`${settings.apiUrl}/api/samples${path}`, {
    ...init,
    headers: {
      ...init.headers,
      "x-gocam-review-key": encodeURIComponent(settings.reviewKey),
    },
    signal: AbortSignal.timeout(30_000),
  })

/** Lets the developers check the pictures and correct what is on them. */
export function Review({ el, on, query, onUnmount }: Context) {
  el.innerHTML = `
  <main class="page">
    <header class="flex items-center gap-3">
      <a class="btn" data-variant="ghost" href="#/">戻る</a>
      <h1 class="flex-1 font-semibold">写真の確認</h1>
    </header>
    <form class="login flex items-end gap-2">
      <div class="field">
        <label for="review-key">確認キー</label>
        <input class="input" id="review-key" type="password" autocomplete="current-password" required>
      </div>
      <button type="submit" class="btn">開く</button>
    </form>
    <p class="notice" role="status"></p>
    <div class="sample flex flex-col gap-4" hidden>
      <p class="info text-sm text-muted-foreground"></p>
      <div class="relative overflow-hidden rounded-md bg-black">
        <img class="block w-full" alt="碁盤の写真">
        <svg class="overlay" preserveAspectRatio="xMidYMid meet"></svg>
      </div>
      <p class="text-sm">緑の輪が黒石、赤の輪が白石です。交点を押すと「なし→黒→白」と切り替わります。格子がずれていれば、水色の丸を線の四隅へ動かしてください。黄色の印は、撮影時の読み取りがいまの石と違う点です。</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn approve">正解として承認</button>
        <button type="button" class="btn reject" data-variant="destructive">使わずに削除</button>
        <button type="button" class="btn skip" data-variant="outline">後で見る</button>
      </div>
    </div>
  </main>`

  const overlay = el.querySelector<SVGSVGElement>(".overlay")!
  const img = el.querySelector<HTMLImageElement>("img")!
  let queue: StoredSample[] = []
  let after = 0
  let sample: StoredSample | undefined
  let stones: number[] = []
  let corners: Corners
  let drag: number | undefined
  let mounted = true

  const notice = (text: string) => query(".notice")!.textContent = text

  const render = () => {
    if (!sample) return
    const { size, width, observed } = sample
    overlay.setAttribute("viewBox", `0 0 ${width} ${sample.height}`)
    const h = gridHomography(corners, size)
    const n = size - 1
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
    stones.forEach((v, p) => {
      const { x, y } = transform(h, p % size, Math.floor(p / size))
      const circle = (state: number, r: number) =>
        `<circle class="overlay-stone" data-color="${state}" cx="${x}" cy="${y}" r="${r}"/>`
      if (v) s += circle(v, r)
      if (observed && Number(observed[p]) !== v) s += circle(4, r * 1.4)
    })
    corners.forEach((c, i) => {
      s +=
        `<circle class="overlay-corner" data-corner="${i}" cx="${c.x}" cy="${c.y}" r="${
          width / 60
        }"/>`
    })
    overlay.innerHTML = s
  }

  const show = async () => {
    query(".sample")!.hidden = true
    sample = undefined
    try {
      if (queue.length === 0) {
        const res = await request(`?after=${after}`)
        if (!mounted) return
        if (res.status === 401) return notice("確認キーが違います。")
        if (res.status === 403) {
          return notice("サーバーに REVIEW_KEY が設定されていません。")
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        queue = (await res.json()).samples
        query(".login")!.hidden = true
      }
      const next = queue.shift()
      if (!next) return notice("未確認の写真はありません。")
      after = next.id
      const res = await request(`/${next.id}/image`)
      if (!mounted) return
      // It was deleted in the meantime
      if (res.status === 404) return show()
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      URL.revokeObjectURL(img.src)
      img.src = URL.createObjectURL(await res.blob())
      await img.decode()
      if (!mounted) return
      sample = next
      stones = [...next.stones].map(Number)
      corners = next.corners
      query(".info")!.textContent = `#${next.id}・${REASONS[next.reason]}・${
        new Date(next.createdAt).toLocaleString("ja-JP")
      }・${next.size}路・${next.version}`
      notice("")
      query(".sample")!.hidden = false
      render()
    } catch {
      if (mounted) notice("サーバーに接続できません。")
    }
  }

  const finish = async (init: RequestInit) => {
    if (!sample) return
    try {
      const res = await request(`/${sample.id}`, init)
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`)
    } catch {
      return notice("保存できませんでした。もう一度押してください。")
    }
    await show()
  }

  on("submit", ".login", (e) => {
    e.preventDefault()
    settings.reviewKey = query<HTMLInputElement>("#review-key")!.value
    show()
  })
  on("click", ".approve", () =>
    finish({
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stones: stones.join(""), corners }),
    }))
  on("click", ".reject", () => finish({ method: "DELETE" }))
  on("click", ".skip", show)

  const toImage = (e: PointerEvent) =>
    new DOMPoint(e.clientX, e.clientY)
      .matrixTransform(overlay.getScreenCTM()!.inverse())
  overlay.addEventListener("pointerdown", (e) => {
    if (!sample) return
    const corner = (e.target as SVGElement).dataset.corner
    if (corner !== undefined) {
      drag = Number(corner)
      overlay.setPointerCapture(e.pointerId)
    }
  })
  overlay.addEventListener("pointermove", (e) => {
    if (drag === undefined) return
    const { x, y } = toImage(e)
    const c = corners.map((p, i) => i === drag ? { x, y } : p) as Corners
    if (!isValidQuad(c)) return
    corners = c
    moved = true
    render()
  })
  let moved = false
  overlay.addEventListener("pointerup", (e) => {
    drag = undefined
    if (moved) {
      moved = false
      return
    }
    if (!sample) return
    // Also reached by a click on a corner, which is a point as well
    const { size } = sample
    const { x, y } = toImage(e)
    const p = transform(invert(gridHomography(corners, size)), x, y)
    const col = Math.round(p.x), row = Math.round(p.y)
    if (col < 0 || row < 0 || col >= size || row >= size) return
    const i = row * size + col
    stones[i] = (stones[i] + 1) % 3
    render()
  })
  overlay.addEventListener("pointercancel", () => {
    drag = undefined
    moved = false
  })
  onUnmount(() => {
    mounted = false
    URL.revokeObjectURL(img.src)
  })

  if (!settings.apiUrl) notice("同期サーバーが未設定です。")
  else if (settings.reviewKey) show()
}
