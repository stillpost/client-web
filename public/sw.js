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

// Web-push wake-ups (§15.7): pushes carry no content, so there is nothing
// to decrypt here and nothing to leak. An open page syncs at once; with no
// page open, the worker says what it can know. It can learn one thing
// without the relay's help: whether a newer release is out there — the
// changelog lives on the static host, so checking it reveals nothing to
// the relay and nothing about this subscription to anyone else.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of pages) c.postMessage({ type: 'stillpost-push' })
      if (pages.some((c) => c.visibilityState === 'visible')) return
      const newer = await newerRelease()
      if (newer) {
        await self.registration.showNotification('Stillpost', {
          body: 'A new version of Stillpost is out. Tap to see what changed.',
          tag: 'stillpost-update',
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: { url: '/#whatsnew' },
        })
      } else {
        await self.registration.showNotification('Stillpost', {
          body: 'Something is waiting on Stillpost.',
          tag: 'stillpost-mail',
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: { url: '/' },
        })
      }
    })(),
  )
})

/** True when the freshest changelog names a version other than the one
 * this worker was built with. Offline or unreachable, the answer is no. */
async function newerRelease() {
  try {
    const res = await fetch(`/changelog.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return false
    const data = await res.json()
    const version = data.version ?? ''
    return version !== '' && version !== '__APP_VERSION__'
  } catch {
    return false
  }
}

// The browser may replace or expire a push subscription behind our back;
// tell an open page so it re-registers with the relay, instead of the
// wake-ups silently stopping.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of pages) c.postMessage({ type: 'stillpost-push-resub' })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const visible = pages.find((c) => c.visibilityState === 'visible')
      if (visible) return visible.focus()
      if (pages.length) return pages[0].focus()
      return self.clients.openWindow(event.notification.data?.url ?? '/')
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  // The changelog feeds the update prompt: always fresh, cache as fallback.
  if (url.pathname === '/changelog.json' && event.request.method === 'GET') {
    event.respondWith(fetch(event.request).then((res) => {
      const copy = res.clone()
      caches.open(SHELL).then((c) => c.put(event.request, copy))
      return res
    }).catch(() => caches.match(event.request).then((h) => h ?? new Response('Offline', { status: 503 }))))
    return
  }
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
    // no-cache, not default: the HTTP cache may hold a stale index.html,
    // and serving it flaps the app between versions - the page then sees
    // a changelog newer than itself and nags on every launch.
    const res = await fetch(event.request, { cache: 'no-cache' })
    const cache = await caches.open(SHELL)
    cache.put('/', res.clone())
    // The shell moved on; drop cached main chunks the new page no longer
    // names. Workers, the wasm and fonts stay — the page loads those by
    // their own hashed names, not through the HTML.
    try {
      const html = await res.clone().text()
      const keep = new Set([...html.matchAll(/assets\/index-[\w.-]+\.(?:js|css)/g)].map((m) => new URL('/' + m[0], self.location.origin).href))
      for (const req of await cache.keys()) {
        const path = new URL(req.url).pathname
        if (/^\/assets\/index-[\w-]+\.(?:js|css)$/.test(path) && !keep.has(req.url)) await cache.delete(req)
      }
    } catch {}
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
