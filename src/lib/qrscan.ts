// QR scanning for pairing and verification. BarcodeDetector is the fast
// path where the browser offers it; jsQR decodes frames everywhere else,
// so a camera is a camera regardless of engine. The caller owns the
// <video> element and the stream; this module only turns frames into
// payloads.
import jsQR from 'jsqr'
import { readStillcode } from './stillcode'

/** Tries a Stillcode on the current frame (downscaled: the codec needs far
 * less than a camera's full resolution). */
async function readSeal(video: HTMLVideoElement): Promise<string | null> {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh) return null
  const k = Math.min(1, 800 / Math.max(vw, vh))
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
export async function readFrame(video: HTMLVideoElement, detector?: any): Promise<string | null> {
  if (detector) {
    try {
      const found = await detector.detect(video)
      const raw = found[0]?.rawValue as string | undefined
      if (raw) return raw
    } catch {
      /* transient decoder hiccups are normal between frames */
    }
    return readSeal(video)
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
  return hit?.data ?? (await readSeal(video))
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
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
  } catch (e) {
    throw new Error(e instanceof Error && e.name === 'NotAllowedError' ? 'Camera access was declined.' : 'No camera available on this device.')
  }
  try {
    video.srcObject = stream
    await video.play()
    const detector = 'BarcodeDetector' in window ? new (window as any).BarcodeDetector({ formats: ['qr_code'] }) : undefined
    while (!isCancelled()) {
      const raw = await readFrame(video, detector)
      if (raw && accept(raw)) return raw
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error('cancelled')
  } finally {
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
