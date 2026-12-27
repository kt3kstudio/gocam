import { maskSurroundings } from "./mask.ts"
import { MAX_PER_GAME, type Reason, type Sample } from "./sample.ts"
import { loadLocal, settings } from "./store.ts"
import type { Frame } from "./vision/geometry.ts"

const PERIOD_MS = 5 * 60_000
/** The shortest interval between two pictures for the same reason */
const MIN_INTERVAL_MS = 60_000
/** A glare stays for long, but looks the same */
const GLARE_INTERVAL_MS = 10 * 60_000
/** Except for mistakes, a picture is not needed soon after another one */
const PAUSE_MS = 10_000
const RETRY_MS = 10_000
const MAX_TRIES = 3

/**
 * Sends some pictures of the board to the server, where people check them to
 * improve the recognition. It does nothing if the user has turned it off.
 * Pictures which cannot be sent soon are dropped.
 */
export class Sampler {
  #last = new Map<Reason, number>()
  #count = 0
  #closed = false

  constructor(readonly gameId: string) {}

  /** Call this regularly while recording. */
  isPeriodDue(now: number): boolean {
    const last = Math.max(...this.#last.values())
    return this.#last.size > 0 && now - last > PERIOD_MS
  }

  async take(
    frame: Frame,
    info: Omit<Sample, "width" | "height" | "version" | "stones" | "observed">,
    stones: Uint8Array,
    observed: Uint8Array | undefined,
  ) {
    const now = Date.now()
    const { reason, corners, size } = info
    if (this.#closed || !settings.shareImages || !settings.apiUrl) return
    if (this.#count >= MAX_PER_GAME) return
    const interval = reason === "glare" ? GLARE_INTERVAL_MS : MIN_INTERVAL_MS
    if (now - (this.#last.get(reason) ?? -Infinity) < interval) return
    const isMistake = reason === "correction" || reason === "mismatch"
    const isSoon = now - Math.max(...this.#last.values()) < PAUSE_MS
    this.#last.set(reason, now)
    if (isSoon && !isMistake) return
    this.#count++

    const { width, height } = frame
    const sample: Sample = {
      ...info,
      width,
      height,
      stones: stones.join(""),
      observed: observed?.join("") ?? "",
      version: document.querySelector("body > footer a")?.textContent ?? "",
    }
    const data = maskSurroundings(frame, corners, size)
    if (!data) return
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    canvas.getContext("2d")!.putImageData(
      new ImageData(data, width, height),
      0,
      0,
    )
    const image = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", .92)
    )
    if (image) await this.#send(sample, image)
  }

  async #send(sample: Sample, image: Blob) {
    const body = new FormData()
    body.set("sample", JSON.stringify(sample))
    body.set("image", image)
    for (let i = 0; i < MAX_TRIES; i++) {
      // It may have been turned off in the meantime
      const local = loadLocal(this.gameId)
      if (!settings.shareImages || !local) return
      try {
        const res = await fetch(
          `${settings.apiUrl}/api/games/${this.gameId}/samples`,
          {
            method: "POST",
            headers: { "authorization": `Bearer ${local.token}` },
            body,
            signal: AbortSignal.timeout(30_000),
          },
        )
        if (res.ok) return
        // 404: the game itself is not on the server yet
        if (res.status < 500 && res.status !== 404) {
          this.#closed = true
          return
        }
      } catch {
        // Offline
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}
