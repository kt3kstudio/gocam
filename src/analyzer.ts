// The worker which evaluates positions, so that the page stays responsive.
import { type Analysis, analyzeView, average, VIEWS } from "./ai/analysis.ts"
import type { Record } from "./ai/features.ts"
import { type Model, parseModel } from "./ai/model.ts"

export const MODEL_FILE = "katago-g170e-b10c128.bin.gz"

/** The positions to evaluate, the most urgent first. Replaces earlier ones. */
export type Request = { key: string; record: Record }[]
export type Response =
  | { key: string; analysis: Analysis; done: boolean }
  | { error: string }

const scope = globalThis as unknown as {
  onmessage: (e: MessageEvent<Request>) => void
  postMessage(r: Response): void
}

let queue: Request = []
let running = false
let model: Model | undefined
/** What is known about unfinished positions, in the order of VIEWS */
const partial = new Map<string, Analysis[]>()

async function load(): Promise<Model> {
  const res = await fetch(MODEL_FILE)
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  const data = new Uint8Array(await res.arrayBuffer())
  // Some servers have the browser decompress it already
  if (data[0] !== 0x1f || data[1] !== 0x8b) return parseModel(data)
  const stream = new Blob([data]).stream()
    .pipeThrough(new DecompressionStream("gzip"))
  return parseModel(
    new Uint8Array(await new globalThis.Response(stream).arrayBuffer()),
  )
}

async function run() {
  if (running) return
  running = true
  try {
    model ??= await load()
    while (queue.length > 0) {
      const { key, record } = queue[0]
      const views = partial.get(key) ?? []
      partial.set(key, views)
      views.push(analyzeView(model, record, VIEWS[views.length]))
      const done = views.length === VIEWS.length
      scope.postMessage({ key, analysis: average(views), done })
      if (done) {
        partial.delete(key)
        queue.shift()
      }
      // Let a new request come in
      await new Promise((r) => setTimeout(r))
    }
  } catch (e) {
    queue = []
    scope.postMessage({ error: String(e) })
  }
  running = false
}

scope.onmessage = (e) => {
  queue = e.data
  for (const key of partial.keys()) {
    if (!queue.some((q) => q.key === key)) partial.delete(key)
  }
  run()
}
