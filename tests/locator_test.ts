import { assert, assertEquals } from "@std/assert"
import { BLACK, WHITE } from "../src/go/rules.ts"
import type { Corners } from "../src/vision/geometry.ts"
import { Locator } from "../src/vision/locator.ts"
import { view } from "./movements.ts"
import { randomStones, render } from "./render.ts"

Deno.test("does not mistake a hidden board for a moved one", () => {
  const stones = randomStones(9, .25, 3)
  const scene = { size: 9, stones, ...view }
  const a = render(scene)
  const l = new Locator(a.corners as Corners, 9, false, 1280, 720)
  l.update(a.frame, stones, 0)
  const before = l.corners
  const black = {
    ...a.frame,
    data: new Uint8ClampedArray(a.frame.data.length),
  }
  assertEquals(l.update(black, stones, 500), false)
  assertEquals(l.update(black, stones, 1000), false)
  assert(l.update(a.frame, stones, 3000))
  assertEquals(l.corners, before)
})

Deno.test("accepts moves which were made while the board moved", () => {
  const stones = randomStones(9, .25, 3)
  const scene = { size: 9, stones, ...view }
  const a = render(scene)
  const l = new Locator(a.corners as Corners, 9, false, 1280, 720)
  l.update(a.frame, stones, 0)
  const next = stones.slice()
  next[next.indexOf(0)] = BLACK
  next[next.lastIndexOf(0)] = WHITE
  const b = render({ ...scene, stones: next, offset: { x: 1, y: .5 } })
  assert(l.update(b.frame, stones, 1000))
  assertEquals(l.classifier.classify(b.frame), next)
})
