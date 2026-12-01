// Streaming playback for attachments (specification §14.8).
//
// This worker holds no keys and sees no plaintext it did not ask the page
// for. A media element requesting /_stillpost/media/<file> sends Range
// requests here; the worker forwards each one to the page that made it, and
// the page (which owns the keys) reads, authenticates and decrypts only the
// chunks that range needs, then answers. Nothing is cached.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

const PREFIX = '/_stillpost/media/'
const TIMEOUT_MS = 60000

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return
  event.respondWith(serve(event, url))
})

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
