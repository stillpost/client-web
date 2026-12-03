// Encrypted local persistence (product plan §8.1: no private keys in
// localStorage or JavaScript-readable storage; encrypt local state).
//
// The vault is one JSON document sealed with AES-256-GCM under a
// non-extractable WebCrypto key. The key object is stored in IndexedDB as
// a CryptoKey: page script can use it but can never read its bytes.
//
// Limits, stated plainly: this protects against script-level reads of the
// stored data and casual disk inspection. It is not hardware-backed in
// every browser, and someone with full access to the browser profile and
// the browser itself can still use the key. A wrapping key derived from a
// hardware-backed credential is the planned upgrade where browsers support
// it.
import { emptyVault, type Vault } from './types'

const DB = 'stillpost'
const STORE = 'kv'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function get<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
  })
}

function put(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

let dbp: Promise<IDBDatabase> | null = null
let keyp: Promise<CryptoKey> | null = null

async function wrapKey(): Promise<CryptoKey> {
  const db = await (dbp ??= open())
  const existing = await get<CryptoKey>(db, 'wrapkey')
  if (existing) return existing
  const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await put(db, 'wrapkey', k)
  return k
}

export async function loadVault(): Promise<Vault> {
  const db = await (dbp ??= open())
  const key = await (keyp ??= wrapKey())
  const sealed = await get<{ iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }>(db, 'vault')
  if (!sealed) return emptyVault()
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv }, key, sealed.ct)
  return JSON.parse(new TextDecoder().decode(pt)) as Vault
}

let pending: Vault | null = null
let writing: Promise<void> | null = null

/** Persists the vault. Writes are serialized; the latest state always wins. */
export function saveVault(v: Vault): Promise<void> {
  pending = JSON.parse(JSON.stringify(v)) as Vault
  writing ??= (async () => {
    while (pending) {
      const snapshot = pending
      pending = null
      const db = await (dbp ??= open())
      const key = await (keyp ??= wrapKey())
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(snapshot)))
      await put(db, 'vault', { iv, ct })
    }
    writing = null
  })()
  return writing
}

/** Deletes everything stored by this client on this device. */
export async function eraseVault(): Promise<void> {
  const db = await (dbp ??= open())
  db.close()
  dbp = null
  keyp = null
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

// ---------------------------------------------------------------------------
// Encrypted blob store (attachments, §14): one record per 1 MiB chunk,
// sealed under the same non-extractable key. The record name is the AES-GCM
// associated data, so stored chunks cannot be swapped between files or
// positions without detection.
// ---------------------------------------------------------------------------

const blobKey = (fileId: string, index: number) => `blob:${fileId}:${index.toString().padStart(6, '0')}`

export async function putChunk(fileId: string, index: number, bytes: Uint8Array): Promise<void> {
  await putChunks(fileId, index, [bytes])
}

/** Writes several chunks in ONE transaction. A 5 GB file is 5,000 chunks;
 * one transaction each makes the browser's write buffer balloon and the
 * page jank. Encryption runs first (it must: a transaction auto-closes if
 * its requests are queued from async work), then a single relaxed-durability
 * transaction writes every sealed record. */
export async function putChunks(fileId: string, start: number, chunks: Uint8Array[]): Promise<void> {
  const db = await (dbp ??= open())
  const key = await (keyp ??= wrapKey())
  const records = await Promise.all(chunks.map(async (bytes, i) => {
    const name = blobKey(fileId, start + i)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, key, bytes as Uint8Array<ArrayBuffer>)
    return { name, value: { iv, ct } }
  }))
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite', { durability: 'relaxed' })
    for (const r of records) tx.objectStore(STORE).put(r.value, r.name)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function getChunk(fileId: string, index: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const db = await (dbp ??= open())
  const key = await (keyp ??= wrapKey())
  const name = blobKey(fileId, index)
  const sealed = await get<{ iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }>(db, name)
  if (!sealed) return null
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: new TextEncoder().encode(name) }, key, sealed.ct)
  return new Uint8Array(pt)
}

/** Reassembles a stored file as a Blob of its decrypted chunks. */
export async function getFile(fileId: string, chunks: number, type: string): Promise<Blob | null> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (let i = 0; i < chunks; i++) {
    const c = await getChunk(fileId, i)
    if (!c) return null
    parts.push(c)
  }
  return new Blob(parts, { type })
}

export async function deleteFile(fileId: string): Promise<void> {
  const db = await (dbp ??= open())
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(IDBKeyRange.bound(`blob:${fileId}:`, `blob:${fileId}:￿`))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}
