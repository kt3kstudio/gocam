import { mount, register, unmount } from "@kt3k/cell"
import { ID_PATTERN } from "./go/game.ts"
import { pushUnsynced } from "./sync.ts"
import { GameView } from "./ui/game_view.ts"
import { Home } from "./ui/home.ts"
import { Recorder } from "./ui/recorder.ts"
import { Review } from "./ui/review.ts"

// Cell logs all events unless this is false
Object.assign(globalThis, { __DEV__: location.hostname === "localhost" })

register(Home, "js-home")
register(Recorder, "js-recorder")
register(GameView, "js-game")
register(Review, "js-review")

const outlet = document.querySelector<HTMLElement>("#app")!
let current: { name: string; el: HTMLElement } | undefined

/** Shows the page of the URL: #/, #/record/:id, #/game/:id or #/review */
function route() {
  const [, page, id] = location.hash.split("/")
  const valid = ID_PATTERN.test(id ?? "")
  const name = valid && page === "record"
    ? "js-recorder"
    : valid && page === "game"
    ? "js-game"
    : page === "review"
    ? "js-review"
    : "js-home"
  if (current) unmount(current.name, current.el)
  const el = document.createElement("div")
  el.className = name
  if (valid) el.dataset.id = id
  current = { name, el }
  outlet.replaceChildren(el)
  mount(name, outlet)
  scrollTo(0, 0)
}

const dark = matchMedia("(prefers-color-scheme: dark)")
const applyTheme = () =>
  document.documentElement.classList.toggle("dark", dark.matches)
dark.addEventListener("change", applyTheme)
applyTheme()

addEventListener("hashchange", route)
route()
pushUnsynced()

navigator.serviceWorker?.register("sw.js").catch(() => {
  // The app works without it, but not offline
})
