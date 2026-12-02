// Update plumbing for the installed app (§19 PWA). A new service worker
// installs in the background while the old one keeps serving; when it is
// ready the app asks the user, and only a click applies it. Nothing
// reloads behind anyone's back.
import { APP_VERSION } from './version'

export const update = $state({
  /** A downloaded update is waiting for a click. */
  pending: false,
  /** The version that is waiting, from the freshest changelog. */
  version: null as string | null,
  /** What changed, for the prompt. */
  items: [] as string[],
})

let waiting: ServiceWorker | null = null

async function describePending() {
  try {
    const res = await fetch(`/changelog.json?t=${Date.now()}`, { cache: 'no-store' })
    const data = await res.json()
    update.version = data.version ?? APP_VERSION
    const entry = (data.entries ?? []).find((e: { version: string }) => e.version === update.version)
    update.items = entry?.items?.slice(0, 3) ?? []
  } catch {
    update.version = APP_VERSION
    update.items = []
  }
}

/** Registers the service worker and watches for a new version. */
export function watchUpdates() {
  if (!('serviceWorker' in navigator)) return
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing
        installing?.addEventListener('statechange', () => {
          // An update matters only when an old worker already controls the
          // page; on first install there is nothing to update from.
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            waiting = installing
            void describePending()
            update.pending = true
          }
        })
      })
      // Look for updates on each launch, each return to the tab, and hourly.
      setInterval(() => reg.update().catch(() => {}), 3_600_000)
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {})
      })
      reg.update().catch(() => {})
    })
    .catch(() => {})
}

/** Swaps in the waiting worker and reloads once it controls the page. */
export function applyUpdate() {
  const w = waiting
  if (!w) return
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
  w.postMessage({ type: 'SKIP_WAITING' })
}

export function dismissUpdate() {
  update.pending = false
}
