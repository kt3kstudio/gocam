import { assert, assertEquals } from "@std/assert"
import { maskSurroundings } from "../src/mask.ts"
import { photoStones, toPhoto } from "../src/photo.ts"
import { parseSample } from "../src/sample.ts"
import { Classifier } from "../src/vision/classify.ts"
import { detectBoard } from "../src/vision/detect.ts"
import type { Corners, Frame } from "../src/vision/geometry.ts"
import { randomStones, render } from "./render.ts"
import { cornerError } from "./views.ts"

const stones = randomStones(9, .4, 3)
const sample = {
  reason: "start",
  size: 9,
  width: 1280,
  height: 720,
  corners: [{ x: 1, y: 2 }, { x: 9, y: 2 }, { x: 9, y: 8 }, { x: 1, y: 8 }],
  stones: stones.join(""),
  observed: "",
  version: "80dcb6b",
}

Deno.test("accepts valid samples only", () => {
  assertEquals(parseSample({ ...sample, more: 1 }), sample as never)
  for (
    const bad of [
      { reason: "toString" },
      { size: 13 },
      { width: 0 },
      { corners: sample.corners.slice(1) },
      { corners: [null, null, null, null] },
      { stones: sample.stones.replace(/^./, "3") },
      { observed: "0" },
      { version: "<b>" },
    ]
  ) assertEquals(parseSample({ ...sample, ...bad }), undefined)
  assertEquals(parseSample(null), undefined)
})

Deno.test("converts samples to test cases", () => {
  const photo = toPhoto(parseSample(sample)!)
  assertEquals(photo.stones.length, 9)
  assertEquals(photoStones(photo), stones)
})

for (const size of [9, 13, 19]) {
  Deno.test(`hides everything but the board: ${size}`, () => {
    const stones = randomStones(size, .4, 3)
    const { frame, corners } = render(
      { size, stones, elevation: 45, azimuth: 10 },
    )
    const c = corners as Corners
    const data = maskSurroundings(frame, c, size)!
    const { width, height } = frame
    for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1]]) {
      assertEquals([...data.slice((y * width + x) * 4).slice(0, 4)], [
        128,
        128,
        128,
        255,
      ])
    }
    // The picture is still good for both kinds of tests
    const masked = { width, height, data }
    assertEquals(
      new Classifier(c, size, width, height).classify(masked),
      stones,
    )
    const error = (f: Frame) => cornerError(detectBoard(f, [size])!.corners, c)
    assert(error(masked) < error(frame) + 1)
  })
}
