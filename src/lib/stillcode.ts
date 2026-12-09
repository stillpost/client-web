// Stillcode: the scannable circular code in the Stillpost mark's shape. The
// codec (layout, error correction, camera decoding) lives in the Rust core
// (protocol/src/stillcode.rs) so every client reads and writes the same code;
// this file only draws it and feeds it camera frames.
//
// Kinds: 1 = an address ("name@host"), 2 = a pairing link ("host|code"),
// 3 = raw bytes (identity chips: a fingerprint prefix), 4 = a 60-digit
// safety code (verification).

import { core } from './core'

export const KIND_ADDRESS = 1
export const KIND_PAIR = 2
export const KIND_FINGERPRINT = 3
export const KIND_VERIFY = 4 // 60 safety-code digits packed into 25 bytes
export const KIND_PAIR_PACKED = 5 // pairing code as 20 bytes + host (<= 16 bytes)

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** The pairing code (32 Crockford base32 characters, dashes optional) as its
 * 20 bytes, or null when it is not one. */
function codeBytes(code: string): Uint8Array | null {
  const c = code.replace(/[-\s]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1')
  if (c.length !== 32) return null
  let acc = 0
  let bits = 0
  const out: number[] = []
  for (const ch of c) {
    const v = B32.indexOf(ch)
    if (v < 0) return null
    acc = ((acc << 5) | v) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((acc >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

/** 20 bytes back to the code as shown: eight groups of four. */
function codeText(b: Uint8Array): string {
  let acc = 0
  let bits = 0
  let s = ''
  for (const x of b) {
    acc = ((acc << 8) | x) & 0xfff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      s += B32[(acc >> bits) & 31]
    }
  }
  return s.match(/.{4}/g)!.join('-')
}

/** What a verify code's QR carries; a Stillcode carries the same digits. */
export const VERIFY_PREFIX = 'stillpost:verify:'

interface Layout {
  gap_half_deg: number
  ring_r: number
  ring_w: number
  dot_r: number
  cell_on_r: number
  cell_off_r: number
  max_payload: number
  tracks: { r: number; angles: number[] }[]
}

let layoutP: Promise<Layout> | undefined
const layout = () => (layoutP ??= core<Layout>('stillcode_layout'))

const enc = new TextEncoder()
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export interface SealStyle {
  /** ring and data cells */
  ring: string
  /** centre dot and the three waves */
  accent: string
  /** pixel size of the square drawing */
  size: number
  /** `long` lets the waves run out past the ring (the full mark) */
  waves?: 'none' | 'short' | 'long'
  label?: string
}

/** Draws a Stillcode for `data`. Throws when the data does not fit. */
export async function stillcodeSvg(kind: number, data: Uint8Array, s: SealStyle): Promise<string> {
  const [lay, enc_] = await Promise.all([layout(), core<{ tracks: string[] }>('stillcode_encode', { kind, data: hex(data) })])
  const f = (n: number) => n.toFixed(4)
  const small = s.size < 56
  const cells: string[] = []
  lay.tracks.forEach((t, k) => {
    const bits = enc_.tracks[k]
    t.angles.forEach((deg, i) => {
      const on = bits[i] === '1'
      if (!on && small) return
      const a = (deg * Math.PI) / 180
      cells.push(`<circle cx="${f(t.r * Math.cos(a))}" cy="${f(t.r * Math.sin(a))}" r="${on ? lay.cell_on_r * (small ? 1.5 : 1) : lay.cell_off_r}"${on ? '' : ' opacity="0.45"'}/>`)
    })
  })
  const g = (lay.gap_half_deg * Math.PI) / 180
  const x1 = lay.ring_r * Math.cos(g)
  const y1 = lay.ring_r * Math.sin(g)
  const ring = `<path d="M${f(x1)} ${f(y1)}A${lay.ring_r} ${lay.ring_r} 0 1 1 ${f(x1)} ${f(-y1)}" fill="none" stroke-width="${lay.ring_w}" stroke-linecap="round"/>`
  const waves = s.waves ?? 'short'
  const x2 = waves === 'long' ? 1.32 : 1.0
  let waveSvg = ''
  if (waves !== 'none') {
    const line = (y: number, amp: number) => {
      let d = ''
      for (let x = 0.58; x <= x2; x += 0.02) d += `${d ? 'L' : 'M'}${f(x)} ${f(y + amp * Math.sin((x - 0.58) * 14))} `
      return `<path d="${d}"/>`
    }
    waveSvg = `<g fill="none" stroke="${s.accent}" stroke-width="0.05" stroke-linecap="round">${line(-0.2, 0.06)}${line(0, 0.03)}${line(0.2, 0)}</g>`
  }
  const right = waves === 'long' ? 1.38 : 1.03
  const vbW = 1.03 + right
  const w = (s.size * vbW) / 2.06
  const role = s.label ? ` role="img" aria-label="${s.label}"` : ' aria-hidden="true"'
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.03 -1.03 ${f(vbW)} 2.06" width="${f(w)}" height="${s.size}"${role}>` +
    `<g stroke="${s.ring}">${ring}</g>` +
    `<g fill="${s.ring}">${cells.join('')}</g>` +
    `<circle cx="0" cy="0" r="${lay.dot_r}" fill="${s.accent}"/>` +
    waveSvg +
    `</svg>`
  )
}

/** Payload bytes for an identity chip: the leading bytes of the id when it
 * is hex (an account or relay id), else the id's text. */
export function chipBytes(id: string): Uint8Array {
  if (/^[0-9a-fA-F]{2,}$/.test(id) && id.length % 2 === 0) {
    const n = Math.min(36, id.length / 2)
    return Uint8Array.from({ length: n }, (_, i) => parseInt(id.slice(i * 2, i * 2 + 2), 16))
  }
  return enc.encode(id).slice(0, 36)
}

export const addressCode = (address: string, s: SealStyle) => stillcodeSvg(KIND_ADDRESS, enc.encode(address), s)
/** Pairing links are too long for a code; the compact form is `host|code`. */
export function pairCode(host: string, code: string, s: SealStyle) {
  const cb = codeBytes(code)
  const hb = enc.encode(host)
  if (cb && cb.length === 20 && hb.length <= 16) {
    const packed = new Uint8Array(20 + hb.length)
    packed.set(cb)
    packed.set(hb, 20)
    return stillcodeSvg(KIND_PAIR_PACKED, packed, s)
  }
  return stillcodeSvg(KIND_PAIR, enc.encode(`${host}|${code}`), s)
}

/** The Stillcode twin of a QR text: `stillpost://<address>`, a pairing link,
 * or a verify code. Throws when the text is not one of those or will not fit
 * (the caller then shows the QR only). */
export async function codeForText(text: string, s: SealStyle): Promise<string> {
  const pair = /^stillpost:\/\/pair\?host=([^&]*)&code=([^&\s]+)$/.exec(text)
  if (pair) return pairCode(decodeURIComponent(pair[1]), decodeURIComponent(pair[2]), s)
  if (text.startsWith(VERIFY_PREFIX)) {
    const digits = text.slice(VERIFY_PREFIX.length)
    if (!/^\d{60}$/.test(digits)) throw new Error('A verify code is 60 digits.')
    const h = BigInt(digits).toString(16).padStart(50, '0')
    return stillcodeSvg(KIND_VERIFY, Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16)), s)
  }
  if (text.startsWith('stillpost://')) return addressCode(text.slice('stillpost://'.length), s)
  throw new Error('Not a Stillpost link.')
}

const dec = new TextDecoder()

/** Reads a Stillcode from RGBA pixels. Returns the same text a QR would have
 * carried (`stillpost://<address>` or the pairing link), or null. */
export async function readStillcode(rgba: Uint8ClampedArray, w: number, h: number): Promise<string | null> {
  return readLuma(bestChannel(rgba), w, h)
}

/** RGBA to one greyscale plane, choosing whichever of R, G, B or brightness
 * has the most contrast: ink and paper that differ in colour but not in
 * brightness (red on green) vanish in a plain luma conversion. */
export function bestChannel(rgba: Uint8ClampedArray): Uint8Array {
  const n = rgba.length >> 2
  const sum = [0, 0, 0, 0]
  const sq = [0, 0, 0, 0]
  let cnt = 0
  for (let i = 0; i < n; i += 7) {
    const j = i * 4
    const v = [rgba[j], rgba[j + 1], rgba[j + 2], (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8]
    for (let c = 0; c < 4; c++) {
      sum[c] += v[c]
      sq[c] += v[c] * v[c]
    }
    cnt++
  }
  let best = 3
  let bestVar = -1
  for (let c = 3; c >= 0; c--) {
    const m = sum[c] / cnt
    const v = sq[c] / cnt - m * m
    // prefer brightness unless a channel is clearly better
    if (v > bestVar * (c === 3 ? 1 : 1.5) || bestVar < 0) {
      if (c === 3 || v > bestVar * 1.5) {
        best = c
        bestVar = v
      }
    }
  }
  const out = new Uint8Array(n)
  if (best === 3) for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8
  else for (let i = 0, j = best; i < n; i++, j += 4) out[i] = rgba[j]
  return out
}

function lumaB64(luma: Uint8Array): string {
  let bin = ''
  const CH = 0x8000
  for (let i = 0; i < luma.length; i += CH) bin += String.fromCharCode(...luma.subarray(i, i + CH))
  return btoa(bin)
}

/** Where a code's ring is in a greyscale frame (pixels), found without
 * reading the cells, so a scanner can aim at a code it cannot read yet. */
export async function locateLuma(luma: Uint8Array, w: number, h: number): Promise<{ cx: number; cy: number; r: number; conf: number } | null> {
  return core<{ cx: number; cy: number; r: number; conf: number } | null>('stillcode_locate', { w, h, luma: lumaB64(luma) })
}

/** Reads a Stillcode from a greyscale frame (w*h bytes). */
export async function readLuma(luma: Uint8Array, w: number, h: number): Promise<string | null> {
  const hit = await core<{ kind: number; data: string } | null>('stillcode_decode', { w, h, luma: lumaB64(luma) })
  if (!hit) return null
  const bytes = Uint8Array.from(hit.data.match(/../g) ?? [], (x) => parseInt(x, 16))
  if (hit.kind === KIND_VERIFY) return bytes.length === 25 ? `${VERIFY_PREFIX}${BigInt('0x' + hit.data).toString().padStart(60, '0')}` : null
  if (hit.kind === KIND_PAIR_PACKED) {
    if (bytes.length < 21) return null
    const host = dec.decode(bytes.slice(20))
    return `stillpost://pair?host=${encodeURIComponent(host)}&code=${codeText(bytes.slice(0, 20))}`
  }
  const text = dec.decode(bytes)
  if (hit.kind === KIND_ADDRESS) return `stillpost://${text}`
  if (hit.kind === KIND_PAIR) {
    const [host, code] = text.split('|')
    return host && code ? `stillpost://pair?host=${encodeURIComponent(host)}&code=${encodeURIComponent(code)}` : null
  }
  return null
}
