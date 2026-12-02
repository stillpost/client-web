// Streaming playback host (specification §14.8). The service worker
// (public/sw.js) forwards a media element's Range requests here, because the
// keys live in this page. Each request reads only the chunks it needs from
// local storage, fetching and authenticating missing ones from the relay,
// and answers with plaintext bytes for that range. Whatever is fetched is
// also stored, so a replay or a seek back is local.
const CHUNK = 1 << 20
/** One response never carries more than this, so a seek does not pull the file. */
const MAX_SPAN = 4 * CHUNK

export interface StreamSource {
  size: number
  type: string
  chunks: number
  /** Authenticated plaintext of chunk i (local store first, else relay). */
  chunk(i: number): Promise<Uint8Array>
}

const sources = new Map<string, StreamSource>()
let hosting = false

/** True when a service worker is controlling this page. */
export function canStream(): boolean {
  return 'serviceWorker' in navigator && !!navigator.serviceWorker.controller
}

export async function registerStreamWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  } catch {
    return // no streaming; files play after downloading
  }
  if (hosting) return
  hosting = true
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'stillpost-range') void answer(e.data.file, e.data.range, e.ports[0])
  })
}

/** URL a media element can play, backed by `src`. */
export function streamUrl(fileId: string, src: StreamSource): string {
  sources.set(fileId, src)
  return `/_stillpost/media/${encodeURIComponent(fileId)}`
}

export function forgetStream(fileId: string) {
  sources.delete(fileId)
}

function parseRange(h: string | null, size: number): { start: number; end: number } | null {
  let start = 0
  let end = size - 1
  if (h) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim())
    if (!m || (m[1] === '' && m[2] === '')) return null
    if (m[1] === '') {
      start = Math.max(0, size - Number(m[2]))
    } else {
      start = Number(m[1])
      if (m[2] !== '') end = Math.min(end, Number(m[2]))
    }
  }
  if (start >= size || start > end) return null
  return { start, end: Math.min(end, start + MAX_SPAN - 1) }
}

async function answer(file: string, rangeHeader: string | null, port: MessagePort) {
  const fail = (status: number, extra: Record<string, string> = {}) => port.postMessage({ status, headers: { 'Cache-Control': 'no-store', ...extra }, body: null })
  const src = sources.get(file)
  if (!src) return fail(404)
  if (src.size === 0) return port.postMessage({ status: 200, headers: { 'Content-Type': src.type, 'Content-Length': '0', 'Cache-Control': 'no-store' }, body: new ArrayBuffer(0) })
  const r = parseRange(rangeHeader, src.size)
  if (!r) return fail(416, { 'Content-Range': `bytes */${src.size}` })
  try {
    const out = new Uint8Array(r.end - r.start + 1)
    let at = 0
    for (let i = Math.floor(r.start / CHUNK); i <= Math.floor(r.end / CHUNK); i++) {
      const c = await src.chunk(i)
      const from = Math.max(r.start, i * CHUNK) - i * CHUNK
      const to = Math.min(r.end + 1, i * CHUNK + c.length) - i * CHUNK
      out.set(c.subarray(from, to), at)
      at += to - from
    }
    port.postMessage(
      {
        status: 206,
        headers: {
          'Content-Type': src.type,
          'Content-Length': String(out.length),
          'Content-Range': `bytes ${r.start}-${r.end}/${src.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
        body: out.buffer,
      },
      [out.buffer],
    )
  } catch {
    fail(502)
  }
}
