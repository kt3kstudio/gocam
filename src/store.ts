import { type Game, parseGame } from "./go/game.ts"

/** A game recorded on this device */
export interface LocalGame {
  game: Game
  /** The secret which allows changing the game on the server */
  token: string
  /** The last revision known to be on the server */
  syncedRev: number
}

const PREFIX = "gocam:game:"

function randomId(length: number): string {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789" // 32 characters
  return [...crypto.getRandomValues(new Uint8Array(length))]
    .map((b) => chars[b % 32]).join("")
}

export function createLocalGame(
  options: Pick<Game, "black" | "white" | "komi">,
): LocalGame {
  const now = Date.now()
  const local: LocalGame = {
    game: {
      id: randomId(14),
      // Replaced as soon as the camera sees the board
      size: 19,
      ...options,
      setup: { b: [], w: [] },
      first: "b",
      moves: [],
      status: "live",
      result: "",
      createdAt: now,
      updatedAt: now,
      rev: 1,
    },
    token: randomId(40),
    syncedRev: 0,
  }
  saveLocal(local)
  return local
}

export function saveLocal(local: LocalGame) {
  localStorage.setItem(PREFIX + local.game.id, JSON.stringify(local))
}

export function loadLocal(id: string): LocalGame | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + id) ?? "null")
    const game = parseGame(v?.game)
    return game && { game, token: v.token, syncedRev: v.syncedRev }
  } catch {
    return undefined
  }
}

export function removeLocal(id: string) {
  localStorage.removeItem(PREFIX + id)
}

export function listLocal(): LocalGame[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(PREFIX))
    .map((k) => loadLocal(k.slice(PREFIX.length)))
    .filter((g) => g !== undefined)
    .sort((a, b) => b.game.createdAt - a.game.createdAt)
}

export const settings = {
  /** The server set at build time, unless overridden on this device */
  get apiUrl(): string {
    const v = localStorage.getItem("gocam:api") ||
      document.querySelector<HTMLMetaElement>('meta[name="gocam-api"]')
        ?.content ||
      ""
    return v.replace(/\/+$/, "")
  },
  get apiOverride(): string {
    return localStorage.getItem("gocam:api") ?? ""
  },
  set apiOverride(v: string) {
    localStorage.setItem("gocam:api", v)
  },
  get recorderKey(): string {
    return localStorage.getItem("gocam:key") ?? ""
  },
  set recorderKey(v: string) {
    localStorage.setItem("gocam:key", v)
  },
  /** Allows checking the pictures on the server, see ui/review.ts */
  get reviewKey(): string {
    return localStorage.getItem("gocam:review-key") ?? ""
  },
  set reviewKey(v: string) {
    localStorage.setItem("gocam:review-key", v)
  },
  /** Whether pictures of the board may be sent. On unless turned off. */
  get shareImages(): boolean {
    return localStorage.getItem("gocam:share-images") !== "off"
  },
  set shareImages(v: boolean) {
    localStorage.setItem("gocam:share-images", v ? "on" : "off")
  },
  get voice(): boolean {
    return localStorage.getItem("gocam:voice") !== "off"
  },
  set voice(v: boolean) {
    localStorage.setItem("gocam:voice", v ? "on" : "off")
  },
  /** Shown while watching a game. Off unless turned on. */
  get evaluationBar(): boolean {
    return localStorage.getItem("gocam:evaluation-bar") === "on"
  },
  set evaluationBar(v: boolean) {
    localStorage.setItem("gocam:evaluation-bar", v ? "on" : "off")
  },
  get commentary(): boolean {
    return localStorage.getItem("gocam:commentary") === "on"
  },
  set commentary(v: boolean) {
    localStorage.setItem("gocam:commentary", v ? "on" : "off")
  },
}
