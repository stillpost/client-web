// Encrypted backup (product plan §8.2): the vault — identity keys, relays,
// contacts, conversations, letter history — sealed under a key derived from
// a user-chosen passphrase. The device's own wrapkey is deliberately not
// part of the backup: it is non-extractable and device-bound, so a backup
// must be independent of the machine that made it.
//
// Format: JSON { v: 1, kdf: { salt, iterations }, iv, ct } where ct is
// base64 of the AES-256-GCM ciphertext of the vault JSON. Attachment bytes
// are not included: they live on the relay under a retention window, and a
// multi-gigabyte blob store would make exports impractical; letters keep
// their text, and attachments still on the relay re-download after a
// restore.
import { type Vault } from './types'

const ITERATIONS = 600_000
const HEADER = 'stillpost-backup'

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as Uint8Array<ArrayBuffer>, iterations: ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** Seals the vault into a downloadable backup blob. Throws if the
 * passphrase is empty; strength is the user's to choose. */
export async function exportBackup(vault: Vault, passphrase: string): Promise<Blob> {
  if (!passphrase) throw new Error('Choose a passphrase first.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(passphrase, salt)
  const pt = new TextEncoder().encode(JSON.stringify(vault))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt))
  const doc = {
    app: HEADER,
    v: 1,
    made_at: Math.floor(Date.now() / 1000),
    kdf: { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: b64(salt) },
    iv: b64(iv),
    ct: b64(ct),
  }
  return new Blob([JSON.stringify(doc)], { type: 'application/json' })
}

/** Opens a backup file and returns the vault inside, or throws with a
 * message meant for humans: wrong passphrase, not a backup, corrupt. */
export async function importBackup(file: File, passphrase: string): Promise<Vault> {
  let doc: Record<string, any>
  try {
    doc = JSON.parse(await file.text())
  } catch {
    throw new Error('That file is not a Stillpost backup.')
  }
  if (doc?.app !== HEADER || doc?.v !== 1 || !doc?.ct || !doc?.iv || !doc?.kdf?.salt) {
    throw new Error('That file is not a Stillpost backup.')
  }
  const key = await deriveKey(passphrase, unb64(doc.kdf.salt) as Uint8Array<ArrayBuffer>)
  let pt: ArrayBuffer
  try {
    pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(doc.iv) as Uint8Array<ArrayBuffer> }, key, unb64(doc.ct) as Uint8Array<ArrayBuffer>)
  } catch {
    throw new Error('Wrong passphrase, or the backup is damaged.')
  }
  const vault = JSON.parse(new TextDecoder().decode(pt)) as Vault
  if (!vault || !Array.isArray(vault.relays)) throw new Error('That backup does not contain a valid vault.')
  return vault
}
