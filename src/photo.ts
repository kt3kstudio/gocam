import type { Sample } from "./sample.ts"
import type { Corners } from "./vision/geometry.ts"

/** The expected result for a picture in tests/photos, stored as JSON */
export interface Photo {
  reason: string
  size: number
  corners: Corners
  /** Rows of `.` empty, `X` black and `O` white */
  stones: string[]
  /** Set this to false if the board cannot be found, e.g. behind a hand */
  detect: boolean
}

export function toPhoto(s: Sample): Photo {
  const rows = Array.from(
    { length: s.size },
    (_, y) =>
      [...s.stones.slice(y * s.size, (y + 1) * s.size)]
        .map((c) => ".XO"[Number(c)]).join(""),
  )
  const corners = s.corners.map(({ x, y }) => ({
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
  })) as Corners
  return {
    reason: s.reason,
    size: s.size,
    corners,
    stones: rows,
    detect: true,
  }
}

export const photoStones = (p: Photo) =>
  Uint8Array.from(p.stones.join(""), (c) => ".XO".indexOf(c))
