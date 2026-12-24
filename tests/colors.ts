import { assert, assertEquals } from "@std/assert"
import { Classifier } from "../src/vision/classify.ts"
import { detectBoard, refineCorners } from "../src/vision/detect.ts"
import type { Corners, Vec3 } from "../src/vision/geometry.ts"
import { randomStones, render, type Scene } from "./render.ts"
import { cornerError, diff, maxError } from "./views.ts"

const DARK: Vec3 = [20, 20, 22], LIGHT: Vec3 = [235, 235, 235]
export const boards: Record<string, Partial<Scene>> = {
  "blue, black lines": { wood: [30, 80, 180], line: DARK },
  "blue, white lines": { wood: [30, 80, 180], line: LIGHT },
  "navy, white lines": { wood: [25, 45, 110], line: LIGHT },
  "light blue, black lines": { wood: [110, 170, 225], line: DARK },
  "blue, engraved lines": { wood: [30, 80, 180], line: [15, 40, 95] },
  "blue, warm light": {
    wood: [30, 80, 180],
    line: LIGHT,
    light: [1, .93, .82],
  },
  "blue, cool light": { wood: [30, 80, 180], line: DARK, light: [.8, .9, 1] },
  "blue, thick white lines in a video": {
    wood: [30, 80, 180],
    line: LIGHT,
    lineWidth: .045,
    video: true,
  },
  "vivid blue, noisy video": {
    wood: [2, 55, 165],
    line: LIGHT,
    noise: 14,
    video: true,
  },
  "green, white lines": { wood: [40, 130, 70], line: LIGHT },
}

export function testColors(size: number) {
  for (const [name, look] of Object.entries(boards)) {
    Deno.test(`colored board: ${name}, ${size}`, () => {
      const stones = randomStones(size, .35, size)
      const { frame, corners } = render(
        { size, stones, elevation: 48, azimuth: 15, ...look },
      )
      const r = detectBoard(frame)
      assert(r, "not detected")
      assertEquals(r.size, size)
      const e = cornerError(r.corners, corners)
      assert(e < 5, `error ${e.toFixed(1)}px`)
      const rough = corners.map((p) => ({ x: p.x + 5, y: p.y - 5 })) as Corners
      const refined = refineCorners(frame, rough, size).corners
      // What matters is the error relative to the distance of the lines
      const spacing = (corners[2].x - corners[3].x) / (size - 1)
      assert(maxError(refined, corners) < spacing * .1, "not snapped")
      const c = new Classifier(corners as Corners, size, 1280, 720)
      assertEquals(diff(c.classify(frame), stones), [])
    })
  }
}
