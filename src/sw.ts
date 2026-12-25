// The service worker: makes the app start without a network connection.
// It always prefers the network, so updates are visible immediately.

interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void
}
interface FetchEvent extends ExtendableEvent {
  request: Request
  respondWith(r: Promise<Response>): void
}

const CACHE = "gocam-v1"
const SHELL = [
  "./",
  "main.js",
  "analyzer.js",
  "style.css",
  "manifest.webmanifest",
  "icon.svg",
  "icon-192.png",
]
const sw = globalThis as unknown as
  & { skipWaiting(): Promise<void>; clients: { claim(): Promise<void> } }
  & Window

sw.addEventListener("install", (e) => {
  ;(e as ExtendableEvent).waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() =>
      sw.skipWaiting()
    ),
  )
})

sw.addEventListener("activate", (e) => {
  ;(e as ExtendableEvent).waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k.startsWith("gocam-") && k !== CACHE)
          .map((k) => caches.delete(k)),
      )
    ).then(() => sw.clients.claim()),
  )
})

async function respond(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE)
  // The network of the evaluation is large, and its name changes with it
  if (request.url.endsWith(".bin.gz")) {
    const cached = await cache.match(request)
    if (cached) return cached
  }
  try {
    const res = await fetch(request)
    if (res.ok) await cache.put(request, res.clone())
    return res
  } catch (e) {
    const cached = await cache.match(request, { ignoreSearch: true })
    if (cached) return cached
    throw e
  }
}

sw.addEventListener("fetch", (e) => {
  const { request } = e as unknown as FetchEvent
  if (request.method !== "GET") return
  if (new URL(request.url).origin !== location.origin) return
  ;(e as unknown as FetchEvent).respondWith(respond(request))
})
