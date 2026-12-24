import { DurableObject } from "cloudflare:workers"
import {
  type Game,
  type GameSummary,
  ID_PATTERN,
  parseGame,
  summarize,
} from "../src/go/game.ts"

// Deno's type checker hides this global of @cloudflare/workers-types
declare const crypto: Crypto

interface Env {
  GAMES: DurableObjectNamespace<GameRoom>
  LIBRARY: DurableObjectNamespace<Library>
  /** If set, only clients which know this key can create games. */
  RECORDER_KEY?: string
}

const MAX_BODY = 64 * 1024
const PAGE_SIZE = 30

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-gocam-key",
  "access-control-max-age": "86400",
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { ...CORS, "cache-control": "no-store" },
  })
const error = (status: number, message: string) =>
  json({ error: message }, status)

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

type WriteResult = "ok" | "forbidden" | "key-required" | "stale"

/** Holds one game and broadcasts its changes to the spectators. */
export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    )
  }

  #get(): Game | undefined {
    return this.ctx.storage.kv.get<Game>("game")
  }

  read(): Game | undefined {
    return this.#get()
  }

  /** The first writer owns the game; later writes need the same token. */
  async write(
    game: Game,
    tokenHash: string,
    mayCreate: boolean,
  ): Promise<WriteResult> {
    const { kv } = this.ctx.storage
    const owner = kv.get<string>("owner")
    if (owner === undefined && !mayCreate) return "key-required"
    if (owner !== undefined && owner !== tokenHash) return "forbidden"
    const current = this.#get()
    if (current && current.rev > game.rev) return "stale"
    kv.put("owner", tokenHash)
    kv.put("game", game)
    this.#broadcast({ type: "game", game })
    // Idempotent: the client retries the same revision if this fails
    await this.env.LIBRARY.getByName("main").put(summarize(game))
    return "ok"
  }

  async remove(tokenHash: string): Promise<WriteResult> {
    const { kv } = this.ctx.storage
    if (kv.get<string>("owner") !== tokenHash) return "forbidden"
    const game = this.#get()
    if (game) await this.env.LIBRARY.getByName("main").remove(game.id)
    // The owner is kept so that nobody else can take over the id
    kv.delete("game")
    this.#broadcast({ type: "deleted" })
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, "deleted")
    return "ok"
  }

  #broadcast(message: unknown) {
    const data = JSON.stringify(message)
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data)
      } catch {
        // The socket is closing
      }
    }
  }

  override fetch(): Response {
    const game = this.#get()
    if (!game) return error(404, "not found")
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    server.send(JSON.stringify({ type: "game", game }))
    return new Response(null, { status: 101, webSocket: client })
  }

  // Spectators have nothing to say
  override webSocketMessage() {}
}

/** The list of all games. */
export class Library extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        summary TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS games_created ON games (created_at, id);
    `)
  }

  put(s: GameSummary) {
    this.ctx.storage.sql.exec(
      `INSERT INTO games (id, created_at, summary) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         created_at = excluded.created_at, summary = excluded.summary`,
      s.id,
      s.createdAt,
      JSON.stringify(s),
    )
  }

  remove(id: string) {
    this.ctx.storage.sql.exec("DELETE FROM games WHERE id = ?", id)
  }

  /** Newest first. `before` is the cursor returned by the previous page. */
  list(before: { createdAt: number; id: string }) {
    const rows = this.ctx.storage.sql.exec<{ summary: string }>(
      `SELECT summary FROM games WHERE (created_at, id) < (?, ?)
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      before.createdAt,
      before.id,
      PAGE_SIZE + 1,
    ).toArray()
    const games = rows.map((r) => JSON.parse(r.summary) as GameSummary)
    const more = games.length > PAGE_SIZE
    games.length = Math.min(games.length, PAGE_SIZE)
    const last = games.at(-1)
    return {
      games,
      next: more && last ? `${last.createdAt}-${last.id}` : null,
    }
  }
}

const FAILURES: Record<Exclude<WriteResult, "ok">, [number, string]> = {
  forbidden: [403, "forbidden"],
  "key-required": [401, "recorder key required"],
  stale: [409, "a newer revision exists"],
}

const respond = (r: WriteResult) =>
  r === "ok" ? json({ ok: true }) : error(...FAILURES[r])

/** The key is percent-encoded since headers are limited to Latin-1. */
function recorderKey(req: Request): string {
  try {
    return decodeURIComponent(req.headers.get("x-gocam-key") ?? "")
  } catch {
    return ""
  }
}

async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS })
  }
  const url = new URL(req.url)
  if (url.pathname === "/api/games" && req.method === "GET") {
    const m = url.searchParams.get("before")?.match(/^(\d{1,15})-([a-z0-9]+)$/)
    const before = m
      ? { createdAt: Number(m[1]), id: m[2] }
      : { createdAt: Number.MAX_SAFE_INTEGER, id: "" }
    return json(await env.LIBRARY.getByName("main").list(before))
  }
  const m = url.pathname.match(/^\/api\/games\/([^/]+)(\/ws)?$/)
  if (!m || !ID_PATTERN.test(m[1])) return error(404, "not found")
  const room = env.GAMES.getByName(m[1])
  if (m[2]) {
    if (req.headers.get("upgrade") !== "websocket") {
      return error(426, "websocket expected")
    }
    return room.fetch(req)
  }
  if (req.method === "GET") {
    const game = await room.read()
    return game ? json(game) : error(404, "not found")
  }
  if (req.method !== "PUT" && req.method !== "DELETE") {
    return error(405, "method not allowed")
  }
  const token = req.headers.get("authorization")?.match(/^Bearer (\w{32,})$/)
    ?.[1]
  if (!token) return error(401, "token required")
  const hash = await sha256(token)
  if (req.method === "DELETE") return respond(await room.remove(hash))

  const body = await req.text()
  if (body.length > MAX_BODY) return error(413, "too large")
  let game: Game | undefined
  try {
    game = parseGame(JSON.parse(body))
  } catch {
    // Not JSON
  }
  if (!game || game.id !== m[1]) return error(400, "invalid game")
  const mayCreate = !env.RECORDER_KEY ||
    await sha256(recorderKey(req)) ===
      await sha256(env.RECORDER_KEY)
  return respond(await room.write(game, hash, mayCreate))
}

export default { fetch: handle } satisfies ExportedHandler<Env>
