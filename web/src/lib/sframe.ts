// SFrame (RFC 9605) with cipher suite AES_256_GCM_SHA512_128 (0x0005), the
// SPT/1 media profile (specification §16.3). Pure WebCrypto: runs in the
// encoded-transform worker and in Node for the RFC test vectors.

export const SUITE = 0x0005
const NK = 32
const NN = 12
const NT = 16
const enc = new TextEncoder()

/** Compact header: config byte |X|K(3)|Y|C(3)| then KID, then CTR (§4.3). */
export function encodeHeader(kid: bigint, ctr: bigint): Uint8Array {
  const kb = minimal(kid)
  const cb = minimal(ctr)
  const x = kid >= 8n
  const y = ctr >= 8n
  const config = ((x ? 0x80 : 0) | ((x ? kb.length - 1 : Number(kid)) << 4) | (y ? 0x08 : 0) | (y ? cb.length - 1 : Number(ctr))) & 0xff
  const out = new Uint8Array(1 + (x ? kb.length : 0) + (y ? cb.length : 0))
  out[0] = config
  let o = 1
  if (x) (out.set(kb, o), (o += kb.length))
  if (y) out.set(cb, o)
  return out
}

export function decodeHeader(b: Uint8Array): { kid: bigint; ctr: bigint; len: number } {
  if (b.length < 1) throw new Error('sframe: empty')
  const c = b[0]
  const x = (c & 0x80) !== 0
  const k = (c >> 4) & 0x07
  const y = (c & 0x08) !== 0
  const n = c & 0x07
  let o = 1
  let kid = BigInt(k)
  if (x) {
    if (b.length < o + k + 1) throw new Error('sframe: short header')
    kid = readBE(b.subarray(o, o + k + 1))
    o += k + 1
  }
  let ctr = BigInt(n)
  if (y) {
    if (b.length < o + n + 1) throw new Error('sframe: short header')
    ctr = readBE(b.subarray(o, o + n + 1))
    o += n + 1
  }
  return { kid, ctr, len: o }
}

function minimal(v: bigint): Uint8Array {
  if (v < 0n || v >= 1n << 64n) throw new Error('sframe: value out of range')
  const bytes: number[] = []
  do {
    bytes.unshift(Number(v & 0xffn))
    v >>= 8n
  } while (v > 0n)
  return new Uint8Array(bytes)
}

function readBE(b: Uint8Array): bigint {
  let v = 0n
  for (const x of b) v = (v << 8n) | BigInt(x)
  return v
}

function be64(v: bigint): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, v)
  return out
}

const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0))
  let o = 0
  for (const x of p) (out.set(x, o), (o += x.length))
  return out
}

export interface SFrameKey {
  kid: bigint
  key: CryptoKey
  salt: Uint8Array
}

/** Key schedule (§4.4.2): extract with an empty salt, expand with labels
 * naming the KID and suite, SHA-512 for this suite. */
export async function deriveKey(kid: bigint, baseKey: Uint8Array): Promise<SFrameKey & { rawKey: Uint8Array }> {
  const ikm = await crypto.subtle.importKey('raw', baseKey as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
  const suite = new Uint8Array([SUITE >> 8, SUITE & 0xff])
  const label = (what: string) => cat(enc.encode(`SFrame 1.0 Secret ${what} `), be64(kid), suite) as Uint8Array<ArrayBuffer>
  const hkdf = (info: Uint8Array<ArrayBuffer>, n: number) =>
    crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(0), info }, ikm, n * 8).then((b) => new Uint8Array(b))
  const rawKey = await hkdf(label('key'), NK)
  const salt = await hkdf(label('salt'), NN)
  const key = await crypto.subtle.importKey('raw', rawKey as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return { kid, key, salt, rawKey }
}

function nonce(salt: Uint8Array, ctr: bigint): Uint8Array<ArrayBuffer> {
  const n = new Uint8Array(NN)
  n.set(be64(ctr), NN - 8)
  for (let i = 0; i < NN; i++) n[i] ^= salt[i]
  return n
}

/** Encrypts one frame: header ‖ AEAD(key, salt ⊕ ctr, header ‖ metadata, pt). */
export async function encrypt(k: SFrameKey, ctr: bigint, plaintext: Uint8Array, metadata = new Uint8Array(0)): Promise<Uint8Array> {
  const header = encodeHeader(k.kid, ctr)
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce(k.salt, ctr), additionalData: cat(header, metadata) as Uint8Array<ArrayBuffer>, tagLength: NT * 8 },
    k.key,
    plaintext as Uint8Array<ArrayBuffer>,
  )
  return cat(header, new Uint8Array(ct))
}

/** Decrypts one frame with the key for its KID; throws on any failure. */
export async function decrypt(keys: Map<bigint, SFrameKey>, frame: Uint8Array, metadata = new Uint8Array(0)): Promise<{ kid: bigint; ctr: bigint; plaintext: Uint8Array }> {
  const { kid, ctr, len } = decodeHeader(frame)
  const k = keys.get(kid)
  if (!k) throw new Error('sframe: unknown KID')
  if (frame.length < len + NT) throw new Error('sframe: short frame')
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce(k.salt, ctr), additionalData: cat(frame.subarray(0, len), metadata) as Uint8Array<ArrayBuffer>, tagLength: NT * 8 },
    k.key,
    frame.subarray(len) as Uint8Array<ArrayBuffer>,
  )
  return { kid, ctr, plaintext: new Uint8Array(pt) }
}

/** SPT/1 media base key for one sender (§16.4): HKDF-SHA-256 over the call
 * secret, labelled with the sender's KID. Each side encrypts only under its
 * own KID and decrypts only the other's. */
export async function mediaBaseKey(callSecret: Uint8Array, kid: number): Promise<Uint8Array> {
  const ikm = await crypto.subtle.importKey('raw', callSecret as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
  const info = cat(enc.encode('Stillpost SPT/1 call media key '), new Uint8Array([kid])) as Uint8Array<ArrayBuffer>
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, ikm, 256))
}
