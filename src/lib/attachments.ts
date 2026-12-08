// Attachments (specification §14). Files are hashed, described, and stored
// encrypted on this device first, then sealed chunk by chunk with the file
// key and uploaded as opaque ciphertext. Downloads verify every chunk and
// the whole-file SHA-384 before anything is shown.
import { core, coreBin, now, sha384Blob } from './core'
import { compressAuto, compressWith, decompress, type CompFormat } from './compress'
import { apiVersion, control, RelayError } from './relay'
import type { AttachmentRef, Identity, Relay } from './types'
import { deleteFile, getChunk, getFile, putChunks } from './vault'

const CHUNK = 1 << 20
const TRANSFER_TTL = 7 * 86400
const THUMB_MAX = 46 * 1024

export type Kind = 'image' | 'video' | 'audio' | 'voice' | 'file'

export function kindOf(type: string, voice = false): Kind {
  if (voice) return 'voice'
  if (/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  return 'file'
}

interface Presentation {
  thumb?: string // hex
  thumb_type?: string
  width?: number
  height?: number
  duration_ms?: number
}

async function canvasThumb(src: CanvasImageSource, w: number, h: number): Promise<Presentation> {
  const scale = Math.min(1, 320 / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * scale))
  c.height = Math.max(1, Math.round(h * scale))
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height)
  for (const q of [0.7, 0.5, 0.35]) {
    for (const type of ['image/webp', 'image/jpeg']) {
      const b = await new Promise<Blob | null>((r) => c.toBlob(r, type, q))
      if (b && b.type === type && b.size <= THUMB_MAX) {
        const bytes = new Uint8Array(await b.arrayBuffer())
        let hex = ''
        for (const x of bytes) hex += x.toString(16).padStart(2, '0')
        return { thumb: hex, thumb_type: type, width: w, height: h }
      }
    }
  }
  return { width: w, height: h }
}

/** Reads dimensions, duration and a small preview frame, locally. */
export async function describe(file: Blob, kind: Kind): Promise<Presentation> {
  try {
    if (kind === 'image') {
      const bmp = await createImageBitmap(file)
      const p = await canvasThumb(bmp, bmp.width, bmp.height)
      bmp.close()
      return p
    }
    if (kind === 'video' || kind === 'audio' || kind === 'voice') {
      const url = URL.createObjectURL(file)
      const el = document.createElement(kind === 'video' ? 'video' : 'audio')
      el.preload = 'auto'
      el.muted = true
      el.src = url
      await new Promise<void>((res, rej) => {
        el.onloadedmetadata = () => res()
        el.onerror = () => rej(new Error('unreadable media'))
        setTimeout(() => res(), 4000)
      })
      // MediaRecorder output reports Infinity until seeked to the end.
      if (!Number.isFinite(el.duration)) {
        el.currentTime = 1e9
        await new Promise((r) => { el.ontimeupdate = r; setTimeout(r, 1500) })
      }
      const duration_ms = Number.isFinite(el.duration) ? Math.round(el.duration * 1000) : undefined
      let p: Presentation = { duration_ms }
      if (el instanceof HTMLVideoElement && el.videoWidth) {
        el.currentTime = Math.min(0.5, (el.duration || 1) / 10)
        await new Promise((r) => { el.onseeked = r; setTimeout(r, 2000) })
        p = { ...(await canvasThumb(el, el.videoWidth, el.videoHeight)), duration_ms }
      }
      URL.revokeObjectURL(url)
      return p
    }
  } catch {
    /* previews are optional; the file still goes */
  }
  return {}
}

export interface Prepared {
  manifest: Record<string, any> // core manifest + presentation
  kind: Kind
}

/** The global compression preference ("Compress files before sending").
 * Read at attach time - localStorage is not reactive, and a stale read
 * here once made the toggle look ignored. */
function compressPref(): boolean {
  return typeof localStorage !== 'undefined' && localStorage.getItem('sp-compress') === 'on'
}

/** The chosen compression format: 'auto' picks the smallest of the
 * candidates; anything else is used as named. */
function compFormat(): 'auto' | CompFormat {
  const v = typeof localStorage !== 'undefined' ? localStorage.getItem('sp-comp-format') : null
  return v === 'gzip' || v === 'deflate' || v === 'deflate-raw' ? v : 'auto'
}

/** Hashes the file, builds its manifest, and stores it locally (encrypted
 * under the vault key) so uploads can resume after a reload. Generic files
 * are compressed before hashing when the preference asks and the stream
 * gains anything: the manifest then describes the compressed bytes (digest,
 * size, chunks) while name and media type still describe the original,
 * and label 18 names the format for the receiver. Media kinds are never
 * compressed - players stream them by range of the original bytes. */
export async function prepare(file: File | Blob, name: string, type: string, voice = false, onProgress?: (f: number) => void): Promise<Prepared> {
  const kind = kindOf(type, voice)
  let stored = file
  let comp: string | undefined
  if (kind === 'file' && compressPref()) {
    onProgress?.(0.05)
    const format = compFormat()
    const picked = format === 'auto' ? await compressAuto(file) : await compressWith(file, format).then((b) => (b ? { blob: b, format } : null))
    if (picked) {
      stored = picked.blob
      comp = picked.format
    }
  }
  const digest = await sha384Blob(stored, (d) => onProgress?.(0.1 + 0.2 * (d / Math.max(1, stored.size))))
  const base = await core<Record<string, any>>('attachment_new', { size: stored.size, digest, name, media_type: type, expires_at: now() + TRANSFER_TTL })
  const pres = await describe(file, kind)
  const manifest: Record<string, any> = { ...base, ...pres, kind }
  if (comp) manifest.comp = comp
  const count = manifest.chunk_count as number
  // Batched writes: 16 chunks (16 MiB) per IndexedDB transaction keeps the
  // browser's write buffer small on multi-gigabyte files.
  const BATCH = 16
  for (let i = 0; i < count; i += BATCH) {
    const n = Math.min(BATCH, count - i)
    const chunks: Uint8Array[] = []
    for (let j = 0; j < n; j++) chunks.push(new Uint8Array(await stored.slice((i + j) * CHUNK, (i + j + 1) * CHUNK).arrayBuffer()))
    await putChunks(manifest.file_id, i, chunks)
    onProgress?.(0.3 + 0.2 * ((i + n) / count))
  }
  return { manifest, kind }
}

/** Seals and uploads every chunk not yet on this relay. Resumable: the
 * relay accepts repeated chunks without overwriting (§14.5). An optional
 * retention request (seconds) travels in label 4 for durable collections. */
export async function upload(id: Identity, relay: Relay, att: AttachmentRef, onProgress: (f: number) => void, ttlSeconds?: number): Promise<void> {
  const m = att.manifest
  const count = m.chunk_count as number
  att.uploaded ??= {}
  let loc = att.locations.find((l) => l.server_id === relay.id)
  if (!loc) {
    loc = { server_id: relay.id, transfer_id: await core<string>('random_id', { len: 16 }) }
    att.locations.push(loc)
  }
  let done = att.uploaded[relay.id] ?? 0
  for (let i = done; i < count; i++) {
    const plain = await getChunk(m.file_id, i)
    if (!plain) throw new RelayError('MISSING', 'The original file is no longer on this device.')
    const sealed = await coreBin('seal_chunk', { manifest: m, index: i }, plain)
    const req = await coreBin<{ request_id: string }>('transfer_put', ttlSeconds ? { identity: id, relay: relay.info, transfer_id: loc.transfer_id, index: i, count, now: now(), ttl: ttlSeconds } : { identity: id, relay: relay.info, transfer_id: loc.transfer_id, index: i, count, now: now() }, sealed.bytes)
    await postRaw(relay, req.bytes, async (blob) => {
      const out = await core<{ status: number; status_name: string }>('control_response', {
        identity: id, relay: relay.info, op: 12, request_id: req.json.request_id, blob,
      })
      if (out.status !== 0) throw new RelayError(out.status_name, out.status_name === 'TRANSFER_QUOTA' ? 'You have too much waiting in uploads on this relay. Try again later.' : `The relay refused the upload (${out.status_name}).`)
    })
    done = i + 1
    att.uploaded[relay.id] = done
    onProgress(done / count)
  }
}

async function postRaw(relay: Relay, body: Uint8Array, handle: (hexBlob: string) => Promise<void>) {
  let res: Response
  try {
    res = await fetch(`${relay.url}/v${apiVersion(relay.info)}/control`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: body as Uint8Array<ArrayBuffer> })
  } catch {
    throw new RelayError('UNREACHABLE', `Couldn't reach ${relay.host}.`)
  }
  if (!res.ok) throw new RelayError('TRANSPORT', `The relay rejected the upload (HTTP ${res.status}).`)
  const buf = new Uint8Array(await res.arrayBuffer())
  const HEX = '0123456789abcdef'
  const parts = new Array<string>(buf.length)
  for (let i = 0; i < buf.length; i++) parts[i] = HEX[buf[i] >> 4] + HEX[buf[i] & 15]
  await handle(parts.join(''))
}

/** Authenticated plaintext of one chunk: local store first, else fetched from
 * the relay, verified against the manifest (§14.6), and stored. */
export async function fetchChunk(id: Identity, relays: Relay[], att: AttachmentRef, i: number): Promise<Uint8Array> {
  const m = att.manifest
  const have = await getChunk(m.file_id, i)
  if (have) return have // already verified and stored (resume, replay)
  const loc = att.locations.find((l) => relays.some((r) => r.id === l.server_id && r.account))
  if (!loc) throw new RelayError('UNREACHABLE', 'This file is stored on a relay where you have no account.')
  const relay = relays.find((r) => r.id === loc.server_id)!
  const req = await core<{ blob: string; request_id: string }>('control_request', {
    identity: id, relay: relay.info, op: 13, body: { transfer_id: loc.transfer_id, index: i }, now: now(),
  })
  let res: Response
  try {
    res = await fetch(`${relay.url}/v${apiVersion(relay.info)}/control`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: hexBytes(req.blob) })
  } catch {
    throw new RelayError('UNREACHABLE', `Couldn't reach ${relay.host}.`)
  }
  if (!res.ok) throw new RelayError('TRANSPORT', `The relay rejected the download (HTTP ${res.status}).`)
  const out = await coreBin<{ status: number; status_name: string }>('transfer_get_open', {
    identity: id, relay: relay.info, request_id: req.request_id, manifest: m, index: i,
  }, new Uint8Array(await res.arrayBuffer()))
  if (out.json.status !== 0) {
    throw new RelayError(out.json.status_name, out.json.status_name === 'TRANSFER_NOT_FOUND' ? 'This file has expired on the relay (files are kept seven days).' : out.json.status_name === 'TRANSFER_INCOMPLETE' ? 'The sender is still uploading this file.' : `Download failed (${out.json.status_name}).`)
  }
  await putChunks(m.file_id, i, [out.bytes])
  return out.bytes
}

/** Downloads, verifies, and stores a received file; returns it as a Blob.
 * A gzipped attachment (manifest label 18) is integrity-checked as its
 * stored bytes, then decompressed before it reaches anything that reads
 * it - the name and media type always describe the original. */
export async function download(id: Identity, relays: Relay[], att: AttachmentRef, onProgress: (f: number) => void): Promise<Blob> {
  const m = att.manifest
  const count = m.chunk_count as number
  for (let i = 0; i < count; i++) {
    await fetchChunk(id, relays, att, i)
    onProgress((i + 1) / count)
  }
  const blob = await getFile(m.file_id, count, typeof m.comp === 'string' && m.comp ? 'application/octet-stream' : m.media_type || 'application/octet-stream')
  if (!blob) throw new Error('The downloaded file could not be read back.')
  // Whole-file digest (§14.6): any mismatch rejects the file.
  if ((await sha384Blob(blob)) !== m.digest) throw new RelayError('INTEGRITY', 'The file failed its integrity check and was discarded.')
  if (m.comp === 'gzip' || m.comp === 'deflate' || m.comp === 'deflate-raw') {
    try {
      return await decompress(blob, m.comp)
    } catch {
      throw new RelayError('INTEGRITY', 'The compressed file could not be unpacked.')
    }
  }
  return blob
}

function hexBytes(h: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(h.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16)
  return out
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1 << 20) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  if (n < 1 << 30) return `${(n / (1 << 20)).toFixed(n < 10 << 20 ? 1 : 0)} MB`
  return `${(n / (1 << 30)).toFixed(1)} GB`
}

export function formatDuration(ms?: number): string {
  if (!ms) return ''
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`
}

export function thumbUrl(m: Record<string, any>): string | undefined {
  return m.thumb ? `data:${m.thumb_type || 'image/jpeg'};base64,${btoa(String.fromCharCode(...hexBytes(m.thumb)))}` : undefined
}
