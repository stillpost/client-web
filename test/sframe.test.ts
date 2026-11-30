// RFC 9605 Appendix C test vectors for suite 0x0005 (AES_256_GCM_SHA512_128),
// plus header-encoding and fail-closed checks. Run: node test/sframe.test.ts
import assert from 'node:assert/strict'
import { decodeHeader, decrypt, deriveKey, encodeHeader, encrypt } from '../src/lib/sframe.ts'

const h = (s: string) => Uint8Array.from(s.replace(/\s+/g, '').match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')

// C.3, cipher_suite 0x0005.
const kid = 0x123n
const ctr = 0x4567n
const k = await deriveKey(kid, h('000102030405060708090a0b0c0d0e0f'))
assert.equal(hex(k.rawKey), 'd3e27b0d4a5ae9e55df01a70e6d4d28d969b246e2936f4b7a5d9b494da6b9633', 'sframe_key')
assert.equal(hex(k.salt), '84991c167b8cd23c93708ec7', 'sframe_salt')
const metadata = h('4945544620534672616d65205747')
const pt = h('64726166742d696574662d736672616d652d656e63')
const ct = await encrypt(k, ctr, pt, metadata)
assert.equal(hex(ct), '990123456794f509d36e9beacb0e261d99c7d1e972f1fed787d4049f17ca21353c1cc24d56ceabced279', 'ciphertext')
const keys = new Map([[kid, k]])
assert.deepEqual((await decrypt(keys, ct, metadata)).plaintext, pt)

// Header forms (§4.3).
for (const [kd, c, want] of [
  [0n, 0n, '00'], [7n, 7n, '77'], [0n, 8n, '0808'], [8n, 0n, '8008'],
  [0x123n, 0x4567n, '9901234567'], [0xffffffffffffffffn, 0n, 'f0ffffffffffffffff'],
] as const) {
  const enc = encodeHeader(kd, c)
  assert.equal(hex(enc), want, `header kid=${kd} ctr=${c}`)
  const d = decodeHeader(enc)
  assert.equal(d.kid, kd)
  assert.equal(d.ctr, c)
  assert.equal(d.len, enc.length)
}

// Fail closed: tampered body, tampered header, wrong metadata, unknown KID.
const flip = (b: Uint8Array, i: number) => { const c = b.slice(); c[i] ^= 1; return c }
await assert.rejects(decrypt(keys, flip(ct, ct.length - 1), metadata))
await assert.rejects(decrypt(keys, flip(ct, 4), metadata))
await assert.rejects(decrypt(keys, ct, new Uint8Array(0)))
await assert.rejects(decrypt(new Map(), ct, metadata))
console.log('sframe: RFC 9605 vectors (suite 0x0005) and fail-closed checks pass')
