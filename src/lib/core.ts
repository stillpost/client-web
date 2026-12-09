// Bridge to the Rust protocol core (WASM). Every cryptographic and wire
// decision happens inside the core; this file only moves JSON across.
import init, { call as rawCall, call_bin as rawCallBin, FileHasher } from '../wasm/stillpost_core.js'

let ready: Promise<unknown> | null = null

export async function core<T = any>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  ready ??= init()
  await ready
  return JSON.parse(rawCall(method, JSON.stringify(args))) as T
}

/** Bulk-data call: JSON args plus bytes in, JSON plus bytes out. */
export async function coreBin<T = any>(method: string, args: Record<string, unknown>, data: Uint8Array): Promise<{ json: T; bytes: Uint8Array<ArrayBuffer> }> {
  ready ??= init()
  await ready
  const out = rawCallBin(method, JSON.stringify(args), data)
  const n = new DataView(out.buffer, out.byteOffset, 4).getUint32(0)
  const json = JSON.parse(new TextDecoder().decode(out.subarray(4, 4 + n))) as T
  return { json, bytes: out.slice(4 + n) }
}

/** Streaming SHA-384 (hex) over a Blob, in 1 MiB slices. */
export async function sha384Blob(b: Blob, onProgress?: (done: number) => void): Promise<string> {
  ready ??= init()
  await ready
  const h = new FileHasher()
  for (let off = 0; off < b.size; off += 1 << 20) {
    h.update(new Uint8Array(await b.slice(off, off + (1 << 20)).arrayBuffer()))
    onProgress?.(Math.min(off + (1 << 20), b.size))
  }
  return h.finish()
}

export const now = (): number => Math.floor(Date.now() / 1000)

// Control operation codes (SPT/1 control registry). Codes are never
// reused: 8 was the retired passkey assertion operation (§8).
export const Op = {
  register: 1,
  lookup: 2,
  prekeyUpload: 3,
  send: 4,
  fetch: 5,
  ack: 6,
  handleCheck: 7,
  profilePublish: 9,
  profileAvatar: 10,
  subscribe: 11,
  transferPut: 12,
  transferGet: 13,
  iceServers: 14,
  pushRegister: 15,
  pairingOpen: 16,
  pairingRead: 17,
  pairingWrite: 18,
  deviceAdd: 19,
  pairingRespond: 20,
  accountDelete: 21,
  /** SPT/1.1 §5.1: publish the complete root-signed manifest set. */
  manifestUpdate: 22,
  /** SPT/1.1 §8: Note-to-Self sync slot (the backup container). */
  syncPut: 23,
  syncGet: 24,
  quotaGet: 25,
} as const

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))
const UNHEX = new Uint8Array(128)
for (let i = 0; i < 16; i++) {
  UNHEX['0123456789abcdef'.charCodeAt(i)] = i
  UNHEX['0123456789ABCDEF'.charCodeAt(i)] = i
}

export function toHex(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b)
  const parts = new Array<string>(u.length)
  for (let i = 0; i < u.length; i++) parts[i] = HEX[u[i]]
  return parts.join('')
}

export function fromHex(h: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(h.length >> 1)
  for (let i = 0, j = 0; i < out.length; i++, j += 2) out[i] = (UNHEX[h.charCodeAt(j)] << 4) | UNHEX[h.charCodeAt(j + 1)]
  return out
}
