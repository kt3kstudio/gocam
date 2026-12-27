// Downloads the approved pictures into tests/photos/ as test cases.
//
// GOCAM_API_URL: the URL of the Cloudflare Worker
// GOCAM_REVIEW_KEY: the REVIEW_KEY of the Worker

import { toPhoto } from "../src/photo.ts"
import { parseSample, type StoredSample } from "../src/sample.ts"

const DIR = "tests/photos"
const api = Deno.env.get("GOCAM_API_URL") ?? "https://gocam.kt3k.workers.dev"
const key = Deno.env.get("GOCAM_REVIEW_KEY")
if (!key) {
  console.error("Set GOCAM_REVIEW_KEY to the review key of the server")
  Deno.exit(1)
}

async function get(path: string): Promise<Response> {
  const res = await fetch(`${api}/api/samples${path}`, {
    headers: { "x-gocam-review-key": encodeURIComponent(key!) },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  return res
}

await Deno.mkdir(DIR, { recursive: true })
let after = 0, added = 0
while (true) {
  const { samples }: { samples: StoredSample[] } =
    await (await get(`?approved=1&after=${after}`)).json()
  if (samples.length === 0) break
  for (const s of samples) {
    const id = after = Number(s.id)
    const sample = parseSample(s)
    if (!sample) throw new Error(`Sample ${id} is invalid`)
    const name = `${DIR}/${id}`
    try {
      await Deno.stat(`${name}.json`)
      continue // It may have been edited by hand
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e
    }
    const image = new Uint8Array(
      await (await get(`/${id}/image`)).arrayBuffer(),
    )
    await Deno.writeFile(`${name}.jpg`, image)
    await Deno.writeTextFile(
      `${name}.json`,
      JSON.stringify(toPhoto(sample), null, 2) + "\n",
    )
    console.log(`${name}.jpg`)
    added++
  }
}
console.log(`${added} new pictures. Look at them before you commit them.`)
