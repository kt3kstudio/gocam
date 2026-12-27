import { assert, assertEquals } from "@std/assert"
import { BLACK, EMPTY, WHITE } from "../src/go/rules.ts"
import { Classifier, GLARE, UNKNOWN } from "../src/vision/classify.ts"
import type { Corners } from "../src/vision/geometry.ts"
import { boards } from "./colors.ts"
import { type Glare, randomStones, render, type Scene } from "./render.ts"

const lamps: Record<string, Omit<Glare, "x" | "y">> = {
  "soft": { strength: .5, radius: 4, blur: 6 },
  "bright": { strength: 1.5, radius: 3, blur: 4 },
  "large": { strength: 1.5, radius: 6, blur: 8 },
  "small": { strength: .8, radius: 1.5, blur: 3 },
}
const looks: Record<string, Partial<Scene>> = {
  wood: {},
  "pale wood": { wood: [226, 196, 150] },
  "blue, white lines": boards["blue, white lines"],
}

const read = (scene: Scene) => {
  const { frame, corners } = render(scene)
  return { frame, c: new Classifier(corners as Corners, scene.size, 1280, 720) }
}

export function testGlare(size: number) {
  for (const [lamp, glare] of Object.entries(lamps)) {
    for (const [look, colors] of Object.entries(looks)) {
      Deno.test(`a ${lamp} lamp is no stone: ${look}, ${size}`, () => {
        const stones = randomStones(size, .3, size + 5)
        const n = size - 1
        const { frame, c } = read({
          size,
          stones,
          elevation: 50,
          azimuth: -12,
          gradient: .1,
          video: true,
          ...colors,
          glare: { ...glare, x: n * .45, y: n * .55 },
        })
        const seen = c.classify(frame)
        const wrong = [...seen].filter((v, p) => v !== stones[p] && v < UNKNOWN)
        assertEquals(wrong, [])
        // Nor may it hide more stones than necessary
        const hidden = [...seen].filter((v, p) => v === GLARE && stones[p])
        assert(hidden.length <= size / 3, `${hidden.length} hidden stones`)
      })
    }
  }
}

export function testStonesInGlare() {
  for (const [look, colors] of Object.entries(looks)) {
    Deno.test(`sees stones put into the glare: ${look}`, () => {
      const stones = randomStones(9, .2, 3)
      const scene = {
        size: 9,
        stones,
        elevation: 48,
        azimuth: 10,
        video: true,
        ...colors,
        glare: { ...lamps.large, x: 5, y: 4 },
      }
      const { frame, c } = read(scene)
      const before = c.classify(frame, stones)
      const p = [...before].findIndex((v, p) =>
        v === GLARE && stones[p] === EMPTY
      )
      assert(p >= 0)
      for (const color of [WHITE, BLACK]) {
        const next = stones.slice()
        next[p] = color
        const seen = c.classify(
          render({ ...scene, stones: next }).frame,
          stones,
        )
        assertEquals(seen[p], color)
      }
    })
  }
}
