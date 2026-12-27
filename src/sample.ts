import type { Corners, Point } from "./vision/geometry.ts"

/** Why the picture was taken */
export const REASONS = {
  start: "記録の開始",
  manual: "四隅を手で合わせた",
  periodic: "定期",
  glare: "照明の反射",
  mismatch: "棋譜と合わない",
  correction: "手の取り消し・手入力",
  moved: "盤が動いた",
}
export type Reason = keyof typeof REASONS

/** What is known about a picture of a board. Stones are one digit per point. */
export interface Sample {
  reason: Reason
  size: number
  width: number
  height: number
  corners: Corners
  /** The stones according to the record */
  stones: string
  /** What the app saw, see the states in classify.ts. Empty if unknown. */
  observed: string
  /** The commit of the app */
  version: string
}

export interface StoredSample extends Sample {
  id: number
  createdAt: number
  approved: boolean
}

/** Upper limit of the size of an image in bytes */
export const MAX_IMAGE = 1024 * 1024
/** Upper limit of pictures per game */
export const MAX_PER_GAME = 20

const isLength = (v: unknown): v is number =>
  Number.isInteger(v) && v as number > 0 && v as number <= 4096

function parseCorners(v: unknown): Corners | undefined {
  if (!Array.isArray(v) || v.length !== 4) return
  const corners = v.map((p): Point => ({ x: p?.x, y: p?.y }))
  const isValid = corners.every(({ x, y }) =>
    Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) < 1e4 &&
    Math.abs(y) < 1e4
  )
  return isValid ? corners as Corners : undefined
}

/** Validates data from outside. Unknown properties are removed. */
export function parseSample(v: unknown): Sample | undefined {
  if (typeof v !== "object" || v === null) return
  const s = v as Record<string, unknown>
  const { reason, size, width, height, stones, observed, version } = s
  const corners = parseCorners(s.corners)
  if (typeof reason !== "string" || !Object.hasOwn(REASONS, reason)) return
  if (size !== 9 && size !== 13 && size !== 19) return
  if (!isLength(width) || !isLength(height) || !corners) return
  if (typeof stones !== "string" || typeof observed !== "string") return
  if (stones.length !== size * size || !/^[0-2]+$/.test(stones)) return
  if (observed && observed.length !== size * size) return
  if (!/^[0-4]*$/.test(observed)) return
  if (typeof version !== "string" || !/^[0-9a-f]{0,40}$/.test(version)) return
  return {
    reason: reason as Reason,
    size,
    width,
    height,
    corners,
    stones,
    observed,
    version,
  }
}
