import { assert, assertEquals } from "@std/assert"
import jpeg from "jpeg-js"
import { type Photo, photoStones } from "../src/photo.ts"
import { Classifier, UNKNOWN } from "../src/vision/classify.ts"
import { detectBoard } from "../src/vision/detect.ts"
import { cornerError } from "./views.ts"

const DIR = new URL("./photos/", import.meta.url)

for (const { name } of Deno.readDirSync(DIR)) {
  if (!name.endsWith(".json")) continue
  const photo: Photo = JSON.parse(Deno.readTextFileSync(new URL(name, DIR)))
  const load = () => {
    const file = new URL(name.replace(/json$/, "jpg"), DIR)
    const { width, height, data } = jpeg.decode(Deno.readFileSync(file), {
      useTArray: true,
    })
    return { width, height, data: new Uint8ClampedArray(data) }
  }
  const { size, corners } = photo

  Deno.test(`reads the stones of photo ${name}`, () => {
    const frame = load()
    const seen = new Classifier(corners, size, frame.width, frame.height)
      .classify(frame)
    const truth = photoStones(photo)
    // Unreadable points are fine: they do not end up in the record
    const wrong = [...seen].flatMap((v, p) =>
      v < UNKNOWN && v !== truth[p]
        ? [`${p % size + 1}-${Math.floor(p / size) + 1}: ${".XO"[v]}`]
        : []
    )
    assertEquals(wrong, [])
  })

  Deno.test({
    name: `finds the board of photo ${name}`,
    ignore: photo.detect === false,
    fn() {
      const found = detectBoard(load(), [size])
      assert(found, "not found")
      const spacing = Math.hypot(
        corners[0].x - corners[1].x,
        corners[0].y - corners[1].y,
      ) / (size - 1)
      const error = cornerError(found.corners, corners)
      assert(error < spacing * .25, `error of ${error.toFixed(1)}px`)
    },
  })
}
