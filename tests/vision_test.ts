import { assert, assertEquals } from "@std/assert"
import { Classifier, UNKNOWN } from "../src/vision/classify.ts"
import { detectBoard, refineCorners } from "../src/vision/detect.ts"
import type { Corners } from "../src/vision/geometry.ts"
import { randomStones, render, type Scene } from "./render.ts"
import { diff, maxError } from "./views.ts"

const lights: Record<string, Partial<Scene>> = {
  warm: { light: [1, .8, .55] },
  cool: { light: [.8, .9, 1.05] },
  dark: { light: [.4, .38, .34], noise: 12 },
  "pale wood": { wood: [226, 198, 150] },
  "dark wood": { wood: [170, 115, 60] },
  uneven: { gradient: .55 },
}
for (const [name, light] of Object.entries(lights)) {
  Deno.test(`reads the stones: ${name}`, () => {
    const stones = randomStones(19, .4, 7)
    const { frame, corners } = render(
      { size: 19, stones, elevation: 45, azimuth: 20, ...light },
    )
    const c = new Classifier(corners as Corners, 19, 1280, 720)
    assertEquals(diff(c.classify(frame), stones), [])
  })
}

Deno.test("reads the stones of a nearly full board", () => {
  const stones = randomStones(19, .8, 7)
  const { frame, corners } = render(
    { size: 19, stones, elevation: 50, azimuth: 0 },
  )
  const c = new Classifier(corners as Corners, 19, 1280, 720)
  assertEquals(diff(c.classify(frame), stones), [])
})

Deno.test("snaps roughly placed corners", () => {
  const { frame, corners } = render({
    size: 19,
    stones: randomStones(19, .2),
    elevation: 45,
    azimuth: 15,
  })
  const rough = corners.map((p, i) => ({
    x: p.x + [5, -4, 5, -5][i],
    y: p.y + [-4, 4, 4, -3][i],
  })) as Corners
  const r = refineCorners(frame, rough, 19)
  assert(maxError(r.corners, corners) < 2)
})

Deno.test("does not detect a board where there is none", () => {
  const { frame } = render({
    size: 19,
    stones: new Uint8Array(361),
    elevation: 45,
    azimuth: 0,
    offset: { x: 60, y: 0 },
  })
  assertEquals(detectBoard(frame, 19), undefined)
})

Deno.test("does not see many stones in a hand", () => {
  const stones = randomStones(19, .3, 3)
  const { frame, corners } = render({
    size: 19,
    stones,
    elevation: 50,
    azimuth: 0,
    hand: { x: 9, y: 9 },
  })
  const c = new Classifier(corners as Corners, 19, 1280, 720)
  const seen = c.classify(frame)
  const wrong = seen.filter((v, p) => v !== stones[p] && v !== UNKNOWN && v)
  assertEquals(wrong.length, 0)
})
