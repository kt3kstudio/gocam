import { DurableObject } from "cloudflare:workers"
import {
  type Game,
  type GameSummary,
  ID_PATTERN,
  parseGame,
  summarize,
} from "../src/go/game.ts"
import { MAX_IMAGE, parseSample } from "../src/sample.ts"
import { Samples } from "./samples.ts"

export { Samples }

// Deno's type checker hides this global of @cloudflare/workers-types
declare const crypto: Crypto

interface Env {
  GAMES: DurableObjectNamespace<GameRoom>
  LIBRARY: DurableObjectNamespace<Library>
  SAMPLES: DurableObjectNamespace<Samples>
  /** If set, only clients which know this key can create games. */
  RECORDER_KEY?: string
  /** Allows checking the pictures. Without it, none are accepted. */
  REVIEW_KEY?: string
}

const MAX_BODY = 64 * 1024
const PAGE_SIZE = 30

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, x-gocam-key, x-gocam-review-key",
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

  /** Whether the token belongs to this game, or undefined if there is none */
  isOwner(tokenHash: string): boolean | undefined {
    if (!this.#get()) return
    return this.ctx.storage.kv.get<string>("owner") === tokenHash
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
    if (game) {
      await this.env.LIBRARY.getByName("main").remove(game.id)
      await this.env.SAMPLES.getByName("main").removeGame(game.id)
    }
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

/** Keys are percent-encoded since headers are limited to Latin-1. */
async function hasKey(req: Request, header: string, key: string) {
  try {
    const given = decodeURIComponent(req.headers.get(header) ?? "")
    return await sha256(given) === await sha256(key)
  } catch {
    return false
  }
}

const bearer = (req: Request) =>
  req.headers.get("authorization")?.match(/^Bearer (\w{32,})$/)?.[1]

/** Receives a picture from the device which records the game. */
async function addSample(req: Request, env: Env, id: string) {
  if (req.method !== "POST") return error(405, "method not allowed")
  if (!env.REVIEW_KEY) return error(403, "pictures are not collected")
  const token = bearer(req)
  if (!token) return error(401, "token required")
  if (!(Number(req.headers.get("content-length")) <= MAX_IMAGE + 16 * 1024)) {
    return error(413, "too large")
  }
  const isOwner = await env.GAMES.getByName(id).isOwner(await sha256(token))
  if (isOwner === undefined) return error(404, "not found")
  if (!isOwner) return error(403, "forbidden")
  let sample, image: ArrayBuffer | undefined
  try {
    const form = await req.formData()
    sample = parseSample(JSON.parse(String(form.get("sample"))))
    image = await (form.get("image") as unknown as Blob).arrayBuffer()
  } catch {
    // Malformed
  }
  if (!sample || !image) return error(400, "invalid sample")
  if (image.byteLength > MAX_IMAGE) return error(413, "too large")
  const [a, b, c] = new Uint8Array(image)
  if (a !== 0xff || b !== 0xd8 || c !== 0xff) return error(400, "not a JPEG")
  const added = await env.SAMPLES.getByName("main").add(id, sample, image)
  return added ? json({ ok: true }) : error(429, "enough pictures")
}

/** Lets those who know the key check the pictures. */
async function reviewSamples(req: Request, env: Env, url: URL) {
  if (!env.REVIEW_KEY) return error(403, "REVIEW_KEY is not set")
  if (!await hasKey(req, "x-gocam-review-key", env.REVIEW_KEY)) {
    return error(401, "review key required")
  }
  const samples = env.SAMPLES.getByName("main")
  const m = url.pathname.match(/^\/api\/samples(?:\/(\d{1,15})(\/image)?)?$/)
  if (!m) return error(404, "not found")
  const id = Number(m[1])
  if (!m[1]) {
    if (req.method !== "GET") return error(405, "method not allowed")
    const { searchParams: q } = url
    return json({
      samples: await samples.list(
        q.get("approved") === "1",
        Number(q.get("after")) || 0,
      ),
    })
  }
  if (m[2]) {
    if (req.method !== "GET") return error(405, "method not allowed")
    const image = await samples.image(id)
    if (!image) return error(404, "not found")
    return new Response(image, {
      headers: {
        ...CORS,
        "content-type": "image/jpeg",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    })
  }
  if (req.method === "DELETE") {
    await samples.remove(id)
    return json({ ok: true })
  }
  if (req.method !== "PATCH") return error(405, "method not allowed")
  let changes: unknown
  try {
    changes = await req.json()
  } catch {
    // Not JSON
  }
  const r = await samples.approve(id, changes)
  if (r === "not-found") return error(404, "not found")
  return r === "ok" ? json({ ok: true }) : error(400, "invalid sample")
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
  if (/^\/api\/samples(\/|$)/.test(url.pathname)) {
    return reviewSamples(req, env, url)
  }
  const m = url.pathname.match(/^\/api\/games\/([^/]+)(\/ws|\/samples)?$/)
  if (!m || !ID_PATTERN.test(m[1])) return error(404, "not found")
  if (m[2] === "/samples") return addSample(req, env, m[1])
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
  const token = bearer(req)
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
    await hasKey(req, "x-gocam-key", env.RECORDER_KEY)
  return respond(await room.write(game, hash, mayCreate))
}

export default { fetch: handle } satisfies ExportedHandler<Env>
