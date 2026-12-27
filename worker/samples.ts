import { DurableObject } from "cloudflare:workers"
import {
  MAX_PER_GAME,
  parseSample,
  type Sample,
  type StoredSample,
} from "../src/sample.ts"

/** Pictures are deleted after this time, or if there are too many */
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const CLEANUP_MS = 24 * 60 * 60 * 1000
const MAX_SAMPLES = 2000
const PAGE_SIZE = 100

type Row = {
  id: number
  created_at: number
  approved: number
  sample: string
}

const toSample = (r: Row): StoredSample => ({
  ...JSON.parse(r.sample) as Sample,
  id: r.id,
  createdAt: r.created_at,
  approved: r.approved === 1,
})

/** Pictures of boards, waiting for being checked and used as test cases. */
export class Samples extends DurableObject {
  #sql = this.ctx.storage.sql

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never)
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        approved INTEGER NOT NULL DEFAULT 0,
        sample TEXT NOT NULL,
        image BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS samples_game ON samples (game);
    `)
  }

  /** Returns whether the picture was stored. */
  async add(game: string, sample: Sample, image: ArrayBuffer) {
    const { n } = this.#sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM samples WHERE game = ?",
      game,
    ).one()
    if (n >= MAX_PER_GAME) return false
    this.#sql.exec(
      "INSERT INTO samples (game, created_at, sample, image) VALUES (?, ?, ?, ?)",
      game,
      Date.now(),
      JSON.stringify(sample),
      image,
    )
    this.#sql.exec(
      `DELETE FROM samples WHERE id IN (
         SELECT id FROM samples ORDER BY approved DESC, id DESC
         LIMIT -1 OFFSET ?)`,
      MAX_SAMPLES,
    )
    if (await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(Date.now() + CLEANUP_MS)
    }
    return true
  }

  override async alarm() {
    this.#sql.exec(
      "DELETE FROM samples WHERE created_at < ?",
      Date.now() - RETENTION_MS,
    )
    const { n } = this.#sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM samples",
    ).one()
    if (n > 0) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_MS)
  }

  /** Oldest first, starting after the given id */
  list(approved: boolean, after: number): StoredSample[] {
    return this.#sql.exec<Row>(
      `SELECT id, created_at, approved, sample FROM samples
       WHERE approved = ? AND id > ? ORDER BY id LIMIT ?`,
      approved ? 1 : 0,
      after,
      PAGE_SIZE,
    ).toArray().map(toSample)
  }

  image(id: number): ArrayBuffer | undefined {
    return this.#sql.exec<{ image: ArrayBuffer }>(
      "SELECT image FROM samples WHERE id = ?",
      id,
    ).toArray()[0]?.image
  }

  /** Stores the corrected stones and corners. */
  approve(id: number, changes: unknown): "ok" | "not-found" | "invalid" {
    const [row] = this.#sql.exec<Row>(
      "SELECT id, created_at, approved, sample FROM samples WHERE id = ?",
      id,
    ).toArray()
    if (!row) return "not-found"
    const { stones, corners } = Object(changes)
    const sample = parseSample({ ...JSON.parse(row.sample), stones, corners })
    if (!sample) return "invalid"
    this.#sql.exec(
      "UPDATE samples SET approved = 1, sample = ? WHERE id = ?",
      JSON.stringify(sample),
      id,
    )
    return "ok"
  }

  remove(id: number) {
    this.#sql.exec("DELETE FROM samples WHERE id = ?", id)
  }

  removeGame(game: string) {
    this.#sql.exec("DELETE FROM samples WHERE game = ?", game)
  }
}
