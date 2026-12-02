// Update plumbing (§19 PWA). The service worker serves navigations from the
// network first, so every launch and every reload already picks up the newest
// build — there is no waiting worker to swap in. What the page can't see on
// its own is that a newer release exists while it keeps running: the
// changelog says so, fetched fresh on each launch, each return to the tab,
// and hourly. Applying the update is just a reload; nothing happens behind
// anyone's back.
import { APP_VERSION } from './version'

export const update = $state({
  /** A newer release exists than the one running. */
  pending: false,
  /** The version that is out there, from the freshest changelog. */
  version: null as string | null,
  /** What changed, for the prompt. */
  items: [] as string[],
})

async function check() {
  try {
    const res = await fetch(`/changelog.json?t=${Date.now()}`, { cache: 'no-store' })
    const data = await res.json()
    const version = data.version ?? APP_VERSION
    if (version === APP_VERSION) return
    update.version = version
    const entry = (data.entries ?? []).find((e: { version: string }) => e.version === version)
    update.items = entry?.items?.slice(0, 3) ?? []
    update.pending = true
  } catch {
    /* offline: the running build is the newest one anyone can reach */
  }
}

/** Registers the service worker and watches the changelog for a new release. */
export function watchUpdates() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  }
  void check()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void check()
  })
  setInterval(() => void check(), 3_600_000)
}

/** A reload is the whole update: the next navigation comes from the network. */
export function applyUpdate() {
  location.reload()
}

export function dismissUpdate() {
  update.pending = false
}
