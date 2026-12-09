// QR scanning for pairing and verification. BarcodeDetector is the fast
// path where the browser offers it; jsQR decodes frames everywhere else,
// so a camera is a camera regardless of engine. The caller owns the
// <video> element and the stream; this module only turns frames into
// payloads.
import jsQR from 'jsqr'
import { readStillcode } from './stillcode'

/** Tries a Stillcode on the current frame (downscaled: the codec needs far
 * less than a camera's full resolution). */
async function readSeal(video: HTMLVideoElement, maxDim = 800): Promise<string | null> {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh) return null
  const k = Math.min(1, maxDim / Math.max(vw, vh))
  const w = Math.round(vw * k)
  const h = Math.round(vh * k)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(video, 0, 0, w, h)
  try {
    return await readStillcode(ctx.getImageData(0, 0, w, h).data, w, h)
  } catch {
    return null
  }
}

/** Grabs one frame from a playing <video> and tries to decode a QR or a
 * Stillcode. Returns the payload (a Stillcode yields the same text its QR
 * twin would) or null. */
export async function readFrame(video: HTMLVideoElement, detector?: any, full = true): Promise<string | null> {
  if (detector) {
    try {
      const found = await detector.detect(video)
      const raw = found[0]?.rawValue as string | undefined
      if (raw) return raw
    } catch {
      /* transient decoder hiccups are normal between frames */
    }
    return (await readSeal(video, 480)) ?? (full ? readSeal(video, 800) : null)
  }
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return null
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(video, 0, 0)
  const img = ctx.getImageData(0, 0, w, h)
  const hit = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' })
  return hit?.data ?? (await readSeal(video, 480)) ?? (full ? await readSeal(video, 800) : null)
}

/** A framing guide over the camera: a dashed ring to fill with the code and a
 * live status line, so it is visible that the camera is looking and what to
 * change when it cannot read. Returns an updater and a remover. */
function attachGuide(video: HTMLVideoElement) {
  const host = video.parentElement
  if (!host) return { tick: (_n: number) => {}, remove: () => {} }
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative'
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = 'position:absolute;inset:0;pointer-events:none;display:grid;place-items:center;'
  el.innerHTML =
    '<div style="width:62%;aspect-ratio:1;max-height:86%;border:3px dashed rgba(255,255,255,.85);border-radius:50%;box-shadow:0 0 0 999px rgba(0,0,0,.28)"></div>' +
    '<div data-s style="position:absolute;bottom:.5rem;left:0;right:0;text-align:center;color:#fff;font-size:.85rem;text-shadow:0 1px 3px #000"></div>'
  host.appendChild(el)
  const track = () => (video.srcObject as MediaStream | null)?.getVideoTracks()[0]
  const refocus = async (e: Event) => {
    // tap to focus: one focus pass at the tapped point, then back to continuous
    const r = video.getBoundingClientRect()
    const pe = e as MouseEvent
    const pt = { x: (pe.clientX - r.left) / r.width, y: (pe.clientY - r.top) / r.height }
    try {
      await track()?.applyConstraints({ advanced: [{ focusMode: 'single-shot', pointsOfInterest: [pt] } as any] })
      setTimeout(() => track()?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {}), 1500)
    } catch {
      /* focus control is not available everywhere */
    }
  }
  host.addEventListener('click', refocus)
  const status = el.querySelector('[data-s]') as HTMLElement
  return {
    tick(n: number) {
      status.textContent =
        n < 10
          ? 'Looking for a code…'
          : n < 30
            ? 'Looking… fill the circle with the code and hold steady'
            : 'Still nothing: move closer, tilt less, tap the code to focus'
    },
    remove: () => {
      host.removeEventListener('click', refocus)
      el.remove()
    },
  }
}

/** Opens the camera and decodes QR frames until one matches `accept`, the
 * stream dies, or the caller cancels. Returns the payload. */
export async function scanQr(
  video: HTMLVideoElement,
  accept: (raw: string) => boolean,
  isCancelled: () => boolean,
): Promise<string> {
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } })
  } catch (e) {
    throw new Error(e instanceof Error && e.name === 'NotAllowedError' ? 'Camera access was declined.' : 'No camera available on this device.')
  }
  let guide = { tick: (_n: number) => {}, remove: () => {} }
  try {
    video.srcObject = stream
    await video.play()
    // Keep refocusing (where the browser allows it) instead of locking on the first guess.
    try {
      await stream.getVideoTracks()[0]?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] })
    } catch {
      /* not every camera exposes focus control */
    }
    guide = attachGuide(video)
    const detector = 'BarcodeDetector' in window ? new (window as any).BarcodeDetector({ formats: ['qr_code'] }) : undefined
    let frames = 0
    while (!isCancelled()) {
      guide.tick(frames++)
      // a quick small read every frame, the full-size read every other one
      const raw = await readFrame(video, detector, frames % 2 === 0)
      if (raw && accept(raw)) return raw
      // pace on new camera frames rather than a fixed sleep
      await new Promise<void>((r) => {
        const v = video as any
        if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(() => r())
        else setTimeout(r, 33)
      })
    }
    throw new Error('cancelled')
  } finally {
    guide.remove()
    stream.getTracks().forEach((t) => t.stop())
  }
}

/** The pairing payload both directions exchange:
 * `#pair=<host>&code=<CODE>`, scanned as a QR or pasted as text. */
export function parsePairPayload(raw: string): { host: string; code: string } | null {
  const text = raw.trim()
  // Native clients encode stillpost://pair?host=...&code=...; the web
  // client's own QR carries #pair=...&code=... in its hash.
  const m = /(?:#pair=|stillpost:\/\/pair\?host=)([^&]*)&code=([^&\s]+)/.exec(text)
  if (!m) return null
  return { host: decodeURIComponent(m[1]), code: decodeURIComponent(m[2]) }
}
