import { Signal } from "@kt3k/cell"
import { type Game, type GameSummary, parseGame } from "./go/game.ts"
import {
  listLocal,
  loadLocal,
  removeLocal,
  saveLocal,
  settings,
} from "./store.ts"

export type SyncStatus =
  | "off" // no server is configured
  | "synced"
  | "syncing"
  | "offline" // will be retried
  | "key-required"
  | "rejected"

export const syncStatus = new Signal<SyncStatus>("synced")

const gamePath = (id: string) => `${settings.apiUrl}/api/games/${id}`

const queue = new Set<string>()
let running = false
let retryDelay = 1000
let retryTimer: number | undefined

/** Sends the local state of the game to the server, retrying as needed. */
export function push(id: string) {
  queue.add(id)
  flush()
}

/** Sends everything which could not be sent before. */
export function pushUnsynced() {
  for (const { game, syncedRev } of listLocal()) {
    if (game.rev > syncedRev) queue.add(game.id)
  }
  flush()
}

async function flush() {
  if (running || queue.size === 0) return
  if (!settings.apiUrl) {
    syncStatus.update("off")
    return
  }
  clearTimeout(retryTimer)
  running = true
  syncStatus.update("syncing")
  let failure: SyncStatus | undefined
  for (const id of [...queue]) {
    const r = await send(id)
    if (r === "offline") {
      failure = r
      break
    }
    if (r !== "synced") failure = r
    // The game may have changed while it was sent
    const local = loadLocal(id)
    if (r !== "synced" || !local || local.syncedRev >= local.game.rev) {
      queue.delete(id)
    }
  }
  running = false
  if (failure === "offline") {
    syncStatus.update("offline")
    retryTimer = setTimeout(flush, retryDelay)
    retryDelay = Math.min(retryDelay * 2, 30_000)
    return
  }
  retryDelay = 1000
  if (failure) syncStatus.update(failure)
  else if (queue.size > 0) flush()
  else syncStatus.update("synced")
}

async function send(id: string): Promise<SyncStatus> {
  const local = loadLocal(id)
  if (!local) return "synced"
  const { rev } = local.game
  try {
    const res = await fetch(gamePath(id), {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${local.token}`,
        "x-gocam-key": encodeURIComponent(settings.recorderKey),
      },
      body: JSON.stringify(local.game),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 401) return "key-required"
    if (res.status >= 500 || res.status === 429) return "offline"
    if (!res.ok) return "rejected"
  } catch {
    return "offline"
  }
  const latest = loadLocal(id)
  if (latest) saveLocal({ ...latest, syncedRev: rev })
  return "synced"
}

globalThis.addEventListener?.("online", () => {
  retryDelay = 1000
  flush()
})

export async function fetchGames(
  before?: string,
): Promise<{ games: GameSummary[]; next: string | null }> {
  if (!settings.apiUrl) return { games: [], next: null }
  const query = before ? `?before=${before}` : ""
  const res = await fetch(`${settings.apiUrl}/api/games${query}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json()
}

/** Deletes a game of this device, on the server too. */
export async function deleteGame(id: string): Promise<void> {
  const local = loadLocal(id)
  if (!local) return
  if (settings.apiUrl && local.syncedRev > 0) {
    const res = await fetch(gamePath(id), {
      method: "DELETE",
      headers: { "authorization": `Bearer ${local.token}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }
  queue.delete(id)
  removeLocal(id)
}

export type WatchState = "connecting" | "open" | "not-found" | "deleted"

/** Receives the game now and whenever it changes. Returns a stop function. */
export function watchGame(
  id: string,
  onGame: (game: Game) => void,
  onState: (state: WatchState) => void,
): () => void {
  let ws: WebSocket | undefined
  let timer: number | undefined
  let stopped = false
  let delay = 1000
  let heard = Date.now()

  const connect = async () => {
    onState("connecting")
    try {
      const res = await fetch(gamePath(id), {
        signal: AbortSignal.timeout(15_000),
      })
      if (stopped) return
      if (res.status === 404) return onState("not-found")
      const game = parseGame(await res.json())
      if (stopped || !game) return
      onGame(game)
    } catch {
      return retry()
    }
    ws = new WebSocket(`${gamePath(id).replace(/^http/, "ws")}/ws`)
    ws.onopen = () => {
      heard = Date.now()
      delay = 1000
      onState("open")
    }
    ws.onmessage = (e) => {
      heard = Date.now()
      if (e.data === "pong") return
      const message = JSON.parse(e.data)
      if (message.type === "deleted") {
        stop()
        onState("deleted")
        return
      }
      const game = parseGame(message.game)
      if (game) onGame(game)
    }
    ws.onclose = retry
  }
  const retry = () => {
    if (stopped) return
    onState("connecting")
    clearTimeout(timer)
    timer = setTimeout(connect, delay)
    delay = Math.min(delay * 2, 30_000)
  }
  // Mobile networks drop connections silently
  const ping = setInterval(() => {
    if (ws?.readyState !== WebSocket.OPEN) return
    if (Date.now() - heard > 60_000) ws.close()
    else ws.send("ping")
  }, 25_000)
  const stop = () => {
    stopped = true
    clearInterval(ping)
    clearTimeout(timer)
    ws?.close()
  }
  connect()
  return stop
}
