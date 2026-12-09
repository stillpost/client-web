// QR scanning for pairing and verification. BarcodeDetector is the fast
// path where the browser offers it; jsQR decodes frames everywhere else,
// so a camera is a camera regardless of engine. The caller owns the
// <video> element and the stream; this module only turns frames into
// payloads.
import jsQR from 'jsqr'
import { bestChannel, locateLuma, readLuma } from './stillcode'

type Ring = { cx: number; cy: number; r: number }
const NORM = 512 // size of the normalised crop around a located ring
const NORM_R = 190 // the ring's radius in that crop

const lumaOf = bestChannel

/** Reads a Stillcode out of the camera, helping itself along: a quick read of
 * a small frame; when no code reads but a ring is found, it locks onto the
 * ring, cuts it out of the full-resolution frame at a fixed size (an upscale
 * when it is far), averages several aligned frames to beat noise and blur,
 * and tells the camera to zoom and refocus on it. */
class SealAssist {
  private small = document.createElement('canvas')
  private crop = document.createElement('canvas')
  private acc: Float32Array | null = null
  private n = 0
  private stable = 0
  private lastAim = 0
  private lastFocus = 0
  private prog = 0
  constructor(private guide: Guide) {}

  private grab(video: HTMLVideoElement, canvas: HTMLCanvasElement, sx: number, sy: number, sw: number, sh: number, w: number, h: number) {
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h)
    return lumaOf(ctx.getImageData(0, 0, w, h).data)
  }

  private lost() {
    this.stable = 0
    this.acc = null
    this.n = 0
    this.prog = 0
    this.guide.found(null)
  }

  async step(video: HTMLVideoElement): Promise<string | null> {
    const vw = video.videoWidth
    const vh = video.videoHeight
    if (!vw || !vh) return null
    const k = Math.min(1, 480 / Math.max(vw, vh))
    const w = Math.round(vw * k)
    const h = Math.round(vh * k)
    try {
      const luma = this.grab(video, this.small, 0, 0, vw, vh, w, h)
      const quick = await readLuma(luma, w, h)
      if (quick) return quick
      const loc = await locateLuma(luma, w, h)
      if (!loc) {
        this.lost()
        return null
      }
      const ring: Ring = { cx: loc.cx / k, cy: loc.cy / k, r: loc.r / k }
      this.stable++
      let conf = loc.conf
      const show = () => {
        // rise with the best look so far, fall slowly when the view gets worse
        this.prog = conf > this.prog ? conf : this.prog * 0.9 + conf * 0.1
        this.guide.progress(this.prog)
      }
      show()
      this.guide.found(ring, vw, vh)
      // 1. cut the ring out of the full-resolution frame at a fixed scale
      const side = (NORM / NORM_R) * ring.r
      const l2 = this.grab(video, this.crop, ring.cx - side / 2, ring.cy - side / 2, side, side, NORM, NORM)
      const direct = await readLuma(l2, NORM, NORM)
      if (direct) return direct
      // 2. align on the ring and average with the last few frames
      const loc2 = await locateLuma(l2, NORM, NORM)
      if (loc2) {
        conf = Math.max(conf, loc2.conf)
        show()
      }
      if (loc2 && Math.abs(loc2.r - NORM_R) < 45) {
        const dx = Math.round(NORM / 2 - loc2.cx)
        const dy = Math.round(NORM / 2 - loc2.cy)
        if (Math.abs(dx) < 40 && Math.abs(dy) < 40) {
          if (!this.acc) this.acc = Float32Array.from(l2)
          const a = 1 / Math.min(this.n + 1, 5)
          const acc = this.acc
          for (let y = 0; y < NORM; y++) {
            const sy = Math.min(NORM - 1, Math.max(0, y - dy))
            for (let x = 0; x < NORM; x++) {
              const sx = Math.min(NORM - 1, Math.max(0, x - dx))
              acc[y * NORM + x] += (l2[sy * NORM + sx] - acc[y * NORM + x]) * a
            }
          }
          this.n++
          if (this.n >= 2) {
            const au = Uint8Array.from(acc, (v) => v)
            const avg = await readLuma(au, NORM, NORM)
            if (avg) return avg
            const la = await locateLuma(au, NORM, NORM)
            if (la) {
              conf = Math.max(conf, la.conf)
              show()
            }
          }
        }
      }
      // Legible enough (about half the cells clear): stop touching the camera, because
      // every zoom or focus change blurs the frame we are about to read.
      if (this.prog >= 0.5) this.guide.note(`Reading ${Math.round(this.prog * 100)}%: hold steady`)
      else void this.aim(video, ring, vw, vh)
    } catch {
      /* a bad frame is normal */
    }
    return null
  }

  /** Zoom toward the code and refocus on it. Only where the camera allows. */
  private async aim(video: HTMLVideoElement, ring: Ring, vw: number, vh: number) {
    const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0]
    if (!track) return
    const now = performance.now()
    const frac = (2 * ring.r) / Math.min(vw, vh)
    this.guide.note(frac > 0.85 ? 'Move back a little: too close to focus' : `Code found, reading ${Math.round(this.prog * 100)}%: hold steady`)
    const caps: any = (track as any).getCapabilities?.() ?? {}
    const settings: any = track.getSettings?.() ?? {}
    if (caps.zoom && this.stable >= 4 && now - this.lastAim > 800) {
      const off = Math.hypot(ring.cx / vw - 0.5, ring.cy / vh - 0.5)
      const cur: number = settings.zoom ?? caps.zoom.min
      let target = cur
      if (frac < 0.4 && off < 0.2) target = Math.min(caps.zoom.max, cur * Math.min(1.5, 0.5 / frac))
      else if (frac > 0.85) target = Math.max(caps.zoom.min, cur / 1.3)
      if (Math.abs(target - cur) / cur > 0.08) {
        this.lastAim = now
        this.guide.note(target > cur ? 'Zooming in on the code…' : 'Backing off…')
        await track.applyConstraints({ advanced: [{ zoom: target } as any] }).catch(() => {})
        return
      }
    }
    if (this.stable >= 3 && now - this.lastFocus > 1200) {
      this.lastFocus = now
      const pt = { x: ring.cx / vw, y: ring.cy / vh }
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot', pointsOfInterest: [pt] } as any] }).catch(() => {})
      setTimeout(() => track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {}), 1200)
    }
  }
}

/** Grabs one frame from a playing <video> and tries to decode a QR or a
 * Stillcode. Returns the payload (a Stillcode yields the same text its QR
 * twin would) or null. */
export async function readFrame(video: HTMLVideoElement, detector: any, assist: SealAssist): Promise<string | null> {
  if (detector) {
    try {
      const found = await detector.detect(video)
      const raw = found[0]?.rawValue as string | undefined
      if (raw) return raw
    } catch {
      /* transient decoder hiccups are normal between frames */
    }
  } else {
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
    if (hit?.data) return hit.data
  }
  return assist.step(video)
}

/** A framing guide over the camera: a dashed ring to fill with the code and a
 * live status line, so it is visible that the camera is looking and what to
 * change when it cannot read. Returns an updater and a remover. */
interface Guide {
  tick(n: number): void
  /** The ring of a code the camera has found (video pixels), or null. */
  found(ring: { cx: number; cy: number; r: number } | null, vw?: number, vh?: number): void
  note(text: string): void
  /** How much of the code the camera can make out so far, 0..1. */
  progress(p: number): void
  remove(): void
}
const NO_GUIDE: Guide = { tick() {}, found() {}, note() {}, progress() {}, remove() {} }

function attachGuide(video: HTMLVideoElement): Guide {
  const host = video.parentElement
  if (!host) return NO_GUIDE
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative'
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;'
  el.innerHTML =
    '<div data-g style="position:absolute;left:19%;top:50%;width:62%;aspect-ratio:1;max-height:86%;transform:translateY(-50%);border:3px dashed rgba(255,255,255,.85);border-radius:50%;box-shadow:0 0 0 999px rgba(0,0,0,.28)"></div>' +
    '<div data-f style="position:absolute;display:none;border:4px solid #94e2d5;border-radius:50%;box-shadow:0 0 14px #94e2d5"></div>' +
    '<div data-b style="position:absolute;bottom:2rem;left:20%;right:20%;display:none"><div data-pc style="text-align:center;color:#fff;font:600 1.1rem system-ui;text-shadow:0 1px 3px #000;margin-bottom:.25rem"></div><div style="height:6px;border-radius:3px;background:rgba(255,255,255,.25)"><div data-p style="height:100%;width:0;border-radius:3px;background:#a6e3a1;transition:width .15s"></div></div></div>' +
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
  const dash = el.querySelector('[data-g]') as HTMLElement
  const ring = el.querySelector('[data-f]') as HTMLElement
  const bar = el.querySelector('[data-b]') as HTMLElement
  const fill = el.querySelector('[data-p]') as HTMLElement
  const pc = el.querySelector('[data-pc]') as HTMLElement
  el.style.transition = 'box-shadow .2s'
  let noteUntil = 0
  return {
    tick(n: number) {
      if (performance.now() < noteUntil) return
      status.textContent =
        n < 10
          ? 'Looking for a code…'
          : n < 30
            ? 'Looking… fill the circle with the code and hold steady'
            : 'Still nothing: move closer, tilt less, tap the code to focus'
    },
    found(r, vw, vh) {
      if (!r || !vw || !vh) {
        ring.style.display = 'none'
        bar.style.display = 'none'
        el.style.boxShadow = 'none'
        dash.style.display = ''
        return
      }
      // the <video> is object-fit: cover; map video pixels to the box
      const box = host.getBoundingClientRect()
      const sc = Math.max(box.width / vw, box.height / vh)
      const ox = (box.width - vw * sc) / 2
      const oy = (box.height - vh * sc) / 2
      const d = 2 * r.r * sc
      dash.style.display = 'none'
      ring.style.display = ''
      ring.style.width = ring.style.height = `${d}px`
      ring.style.left = `${ox + r.cx * sc - d / 2}px`
      ring.style.top = `${oy + r.cy * sc - d / 2}px`
    },
    progress(p: number) {
      bar.style.display = ''
      const pct = Math.round(p * 100)
      fill.style.width = `${pct}%`
      pc.textContent = pct >= 100 ? 'Got it' : `${pct}%`
      // the frame's border thickens and turns green as the code comes into focus
      el.style.boxShadow = `inset 0 0 0 ${2 + Math.round(p * 12)}px rgba(166,227,161,${(0.25 + 0.7 * p).toFixed(2)})`
      ring.style.borderColor = p > 0.5 ? '#a6e3a1' : '#94e2d5'
    },
    note(text: string) {
      status.textContent = text
      noteUntil = performance.now() + 1200
    },
    remove() {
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
  let guide: Guide = NO_GUIDE
  try {
    video.srcObject = stream
    await video.play()
    // Keep refocusing (where the browser allows it) instead of locking on the first guess.
    try {
      const t = stream.getVideoTracks()[0]
      // a first focus pass at the centre of the frame, where the code is held, then back to continuous
      await t?.applyConstraints({ advanced: [{ focusMode: 'single-shot', pointsOfInterest: [{ x: 0.5, y: 0.5 }] } as any] })
      setTimeout(() => t?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {}), 1200)
    } catch {
      try {
        await stream.getVideoTracks()[0]?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] })
      } catch {
        /* not every camera exposes focus control */
      }
    }
    guide = attachGuide(video)
    const assist = new SealAssist(guide)
    const detector = 'BarcodeDetector' in window ? new (window as any).BarcodeDetector({ formats: ['qr_code'] }) : undefined
    let frames = 0
    while (!isCancelled()) {
      guide.tick(frames++)
      const raw = await readFrame(video, detector, assist)
      if (raw && accept(raw)) {
        guide.progress(1) // a brief full-green frame before the camera closes
        await new Promise((r) => setTimeout(r, 250))
        return raw
      }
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
