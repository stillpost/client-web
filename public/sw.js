// Streaming playback for attachments (specification §14.8) and the PWA app
// shell. This worker holds no keys and sees no plaintext it did not ask the
// page for. A media element requesting /_stillpost/media/<file> sends Range
// requests here; the worker forwards each one to the page that made it, and
// the page (which owns the keys) reads, authenticates and decrypts only the
// chunks that range needs, then answers. Nothing is cached.
//
// The shell half (§19 PWA): hashed build assets are cached on first use and
// served offline; navigations go to the network first so an update is picked
// up on the next online launch, falling back to the cached shell offline.
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/'])).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== SHELL) await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)

const PREFIX = '/_stillpost/media/'
const TIMEOUT_MS = 60000
const SHELL = 'stillpost-shell-v1'

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith(PREFIX) && event.request.method === 'GET') {
    event.respondWith(serve(event, url))
    return
  }
  if (event.request.method !== 'GET') return
  if (event.request.mode === 'navigate') {
    event.respondWith(navigate(event))
    return
  }
  if (url.pathname.startsWith('/assets/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/favicon.svg' || url.pathname.startsWith('/icons/')) {
    event.respondWith(staleWhileRevalidate(event))
  }
})

async function navigate(event) {
  try {
    const res = await fetch(event.request)
    const cache = await caches.open(SHELL)
    cache.put('/', res.clone())
    return res
  } catch {
    return (await caches.match('/')) ?? (await caches.match(event.request)) ?? new Response('Offline', { status: 503 })
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(SHELL)
  const hit = await cache.match(event.request)
  const fresh = fetch(event.request)
    .then((res) => (res.ok ? (cache.put(event.request, res.clone()), res) : res))
    .catch(() => null)
  return hit ?? (await fresh) ?? new Response('Offline', { status: 503 })
}

async function pageFor(event) {
  const id = event.clientId || event.resultingClientId
  const direct = id ? await self.clients.get(id) : null
  if (direct) return direct
  const all = await self.clients.matchAll({ type: 'window' })
  return all.find((c) => c.visibilityState === 'visible') || all[0]
}

async function serve(event, url) {
  const page = await pageFor(event)
  if (!page) return new Response('No page', { status: 503 })
  const file = decodeURIComponent(url.pathname.slice(PREFIX.length))
  const reply = await new Promise((resolve) => {
    const ch = new MessageChannel()
    const t = setTimeout(() => resolve(null), TIMEOUT_MS)
    ch.port1.onmessage = (m) => (clearTimeout(t), resolve(m.data))
    page.postMessage({ type: 'stillpost-range', file, range: event.request.headers.get('range') }, [ch.port2])
  })
  if (!reply) return new Response('Timed out', { status: 504 })
  return new Response(reply.body, { status: reply.status, headers: reply.headers })
}
