import { assert, assertEquals } from "@std/assert"
import { Classifier } from "../src/vision/classify.ts"
import { detectBoard } from "../src/vision/detect.ts"
import type { Corners } from "../src/vision/geometry.ts"
import { randomStones, render, type Scene } from "./render.ts"

export function maxError(a: Corners, b: { x: number; y: number }[]) {
  return Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)))
}

/** The detected orientation is relative to the image, so try all rotations. */
export function cornerError(a: Corners, b: { x: number; y: number }[]) {
  return Math.min(
    ...[0, 1, 2, 3].map((r) =>
      maxError(a, [0, 1, 2, 3].map((i) => b[(i + r) % 4]))
    ),
  )
}

export function diff(a: Uint8Array, b: Uint8Array) {
  return [...a].flatMap((v, p) => v === b[p] ? [] : [`${p}: ${v} != ${b[p]}`])
}

const views: Partial<Scene>[] = [
  { elevation: 88, azimuth: 0, distance: 2.1 },
  { elevation: 60, azimuth: 0 },
  { elevation: 45, azimuth: 10 },
  { elevation: 45, azimuth: 45, distance: 2.3 },
  { elevation: 38, azimuth: -25 },
  { elevation: 50, azimuth: 30, offset: { x: 2, y: 1 }, distance: 2 },
]

/** Each size has its own test file so that they run in parallel. */
export function testViews(size: number) {
  for (const view of views) {
    for (const density of [0, .1, .35]) {
      const name =
        `${size}路 仰角${view.elevation} 方位${view.azimuth} 密度${density}`
      const stones = randomStones(size, density, size + density * 100)
      const scene = { size, stones, ...view } as Scene
      let cache: ReturnType<typeof render> | undefined
      const picture = () => cache ??= render(scene)
      Deno.test(`detects the grid: ${name}`, () => {
        const { frame, corners } = picture()
        const r = detectBoard(frame)
        assert(r, "not detected")
        assertEquals(r.size, size)
        const e = cornerError(r.corners, corners)
        assert(e < 5, `error ${e.toFixed(1)}px, score ${r.score}`)
      })
      Deno.test(`reads the stones: ${name}`, () => {
        const { frame, corners } = picture()
        const c = new Classifier(corners as Corners, size, 1280, 720)
        assertEquals(diff(c.classify(frame), stones), [])
      })
    }
  }
}
