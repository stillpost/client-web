// Bridge to the Rust protocol core (WASM). Every cryptographic and wire
// decision happens inside the core; this file only moves JSON across.
import init, { call as rawCall } from '../wasm/stillpost_core.js'

let ready: Promise<unknown> | null = null

export async function core<T = any>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  ready ??= init()
  await ready
  return JSON.parse(rawCall(method, JSON.stringify(args))) as T
}

export const now = (): number => Math.floor(Date.now() / 1000)

// Control operation codes (SPT/1 control registry).
export const Op = {
  register: 1,
  lookup: 2,
  prekeyUpload: 3,
  send: 4,
  fetch: 5,
  ack: 6,
  authChallenge: 7,
  authAssert: 8,
  profilePublish: 9,
  profileAvatar: 10,
  subscribe: 11,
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
