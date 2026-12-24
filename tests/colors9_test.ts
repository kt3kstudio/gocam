import { assertEquals } from "@std/assert"
import { Classifier, UNKNOWN } from "../src/vision/classify.ts"
import type { Corners } from "../src/vision/geometry.ts"
import { boards, testColors } from "./colors.ts"
import { randomStones, render } from "./render.ts"

testColors(9)

Deno.test("does not see stones in a hand over a blue board", () => {
  const stones = randomStones(9, .3, 3)
  const { frame, corners } = render({
    size: 9,
    stones,
    elevation: 50,
    azimuth: 0,
    hand: { x: 4, y: 4 },
    ...boards["blue, white lines"],
  })
  const c = new Classifier(corners as Corners, 9, 1280, 720)
  const seen = c.classify(frame)
  const wrong = seen.filter((v, p) => v && v !== stones[p] && v !== UNKNOWN)
  assertEquals(wrong.length, 0)
})
