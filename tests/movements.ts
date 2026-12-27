import { assert } from "@std/assert"
import type { Corners } from "../src/vision/geometry.ts"
import { Locator } from "../src/vision/locator.ts"
import { boards } from "./colors.ts"
import { randomStones, render, type Scene } from "./render.ts"
import { maxError } from "./views.ts"

export const view = { elevation: 50, azimuth: 8, distance: 2.1, video: true }
const movements: Record<string, Partial<Scene>> = {
  "a bump": { offset: { x: .12, y: .08 } },
  "half a line": { offset: { x: .5, y: -.3 } },
  "exactly one line": { offset: { x: 1, y: 0 } },
  "several lines": { offset: { x: -2.2, y: 1.4 } },
  "a turn": { azimuth: 20 },
  "a turn and a shift": { azimuth: -6, offset: { x: 1.6, y: -1 } },
  "another tilt": { elevation: 58, distance: 2.3 },
}

export function testMovements(size: number) {
  for (
    const [look, colors] of [["wood", {}], [
      "blue",
      boards["blue, white lines"],
    ]] as [string, Partial<Scene>][]
  ) {
    for (const [name, change] of Object.entries(movements)) {
      Deno.test(`finds the board after ${name}: ${look}, ${size}`, () => {
        for (const density of [0, .25]) {
          const stones = randomStones(size, density, 3)
          const scene = { size, stones, ...view, ...colors }
          const a = render(scene)
          const l = new Locator(
            a.corners as Corners,
            size,
            look === "blue",
            1280,
            720,
          )
          assert(l.update(a.frame, stones, 0))
          const b = render({ ...scene, ...change })
          assert(l.update(b.frame, stones, 1000), "not found")
          const error = maxError(l.corners, b.corners)
          assert(error < 4, `error of ${error.toFixed(1)}px`)
        }
      })
    }
  }
}
