import type { Frame } from "./vision/geometry.ts"

/** Large enough for the far side of a tilted board, small enough for phones */
const MAX_SIZE = 1280

/** Captures frames of the camera shown in the video element. */
export class Camera {
  #stream: MediaStream | undefined
  #canvas = document.createElement("canvas")
  #context = this.#canvas.getContext("2d", { willReadFrequently: true })!
  #stopped = false

  constructor(readonly video: HTMLVideoElement) {}

  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "environment",
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    })
    if (this.#stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.#stream = stream
    this.video.srcObject = stream
    await this.video.play()
  }

  stop() {
    this.#stopped = true
    this.#stream?.getTracks().forEach((t) => t.stop())
    this.video.srcObject = null
  }

  get active(): boolean {
    return this.#stream?.getVideoTracks()[0]?.readyState === "live"
  }

  /** The current frame, or undefined while there is none. */
  capture(): Frame | undefined {
    const { video } = this
    if (video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth) return
    const scale = Math.min(
      1,
      MAX_SIZE / Math.max(video.videoWidth, video.videoHeight),
    )
    const width = Math.round(video.videoWidth * scale)
    const height = Math.round(video.videoHeight * scale)
    if (this.#canvas.width !== width || this.#canvas.height !== height) {
      this.#canvas.width = width
      this.#canvas.height = height
    }
    this.#context.drawImage(video, 0, 0, width, height)
    return this.#context.getImageData(0, 0, width, height)
  }
}

/** Keeps the screen on. Returns a release function. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | undefined
  let released = false
  const request = async () => {
    if (document.visibilityState !== "visible") return
    try {
      lock = await navigator.wakeLock?.request("screen")
      if (released) lock?.release()
    } catch {
      // Not available, e.g. in the low power mode
    }
  }
  request()
  // The lock is lost whenever the page is hidden
  document.addEventListener("visibilitychange", request)
  return () => {
    released = true
    document.removeEventListener("visibilitychange", request)
    lock?.release()
  }
}
