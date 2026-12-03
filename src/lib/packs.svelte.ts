// Sticker and emoji packs. A pack is a named set of small images; each item
// is a full attachment manifest, so the ordinary attachment machinery moves
// the bytes: hashed, encrypted locally, uploaded as opaque ciphertext, and
// fetched back by digest with the key from the manifest. Own packs keep
// their plaintext chunks in the local store; imported packs hold only the
// manifests and fetch on demand.
//
// Packs travel as peer content type 11: {0: name, 1: items}, item
// {0: name, 1: role (0 sticker, 1 emoji), 2: manifest as JSON text}. The
// relay sees an opaque letter, as always. Stickers themselves ride ordinary
// attachment letters with `sticker: true` inside the manifest — old clients
// render them as plain image attachments (§30.3).
import { core } from './core'
import { app } from './app.svelte'
import * as att from './attachments'
import { getFile } from './vault'
import type { AttachmentRef, Identity, Relay } from './types'
import type { Pack, PackItem } from './types'

const PACK_TTL = 365 * 86400 // seconds; the relay caps at -transfer-max-ttl
const EMOJI_MAX = 64 * 1024
const STICKER_MAX = 512 * 1024

export const packs = () => app.vault.packs

/** Uploads every item of a pack to one relay that isn't there yet. */
export async function uploadPack(id: Identity, relay: Relay, pack: Pack): Promise<void> {
  for (const item of pack.items) {
    const a: AttachmentRef = { manifest: item.manifest, locations: item.locations, kind: 'image', status: 'ready' }
    await att.upload(id, relay, a, () => {}, PACK_TTL)
    item.locations = a.locations
  }
}

/** Pack letter body: {0: name, 1: [{0: name, 1: role, 2: manifest JSON,
 * 3: locations}]}. Locations tell the importer which relays hold the
 * ciphertext, exactly as attachment letters do (§14.7). */
export async function encodePackBody(pack: Pack): Promise<string> {
  const value = {
    name: pack.name,
    items: pack.items.map((item) => ({
      name: item.name,
      role: item.role === 'emoji' ? 1 : 0,
      manifest: JSON.stringify(item.manifest),
      locations: item.locations.map((l) => ({ server_id: l.server_id, transfer_id: l.transfer_id })),
    })),
  }
  return core<string>('cbor_encode', { value })
}

export interface DecodedPack {
  name: string
  items: { name: string; role: 'sticker' | 'emoji'; manifest: Record<string, any>; locations: { server_id: string; transfer_id: string }[] }[]
}

export async function decodePackBody(hex: string): Promise<DecodedPack | null> {
  try {
    const v = await core<Record<string, any>>('cbor_decode', { hex })
    if (typeof v.name !== 'string' || !Array.isArray(v.items)) return null
    const items: DecodedPack['items'] = []
    for (const it of v.items) {
      if (typeof it.name !== 'string' || typeof it.manifest !== 'string') continue
      let manifest: Record<string, any>
      try {
        manifest = JSON.parse(it.manifest)
      } catch {
        continue
      }
      if (!manifest?.file_id || !manifest?.chunk_count) continue
      const locations = (Array.isArray(it.locations) ? it.locations : [])
        .filter((l: any) => typeof l?.server_id === 'string' && typeof l?.transfer_id === 'string')
        .map((l: any) => ({ server_id: l.server_id, transfer_id: l.transfer_id }))
      items.push({ name: String(it.name).slice(0, 32), role: it.role === 1 ? 'emoji' : 'sticker', manifest, locations })
    }
    if (!items.length || items.length > 128) return null
    return { name: String(v.name).slice(0, 48), items }
  } catch {
    return null
  }
}

/** Creates a pack from image files. Emoji are small; stickers may be
 * larger. Returns null when nothing usable was given. */
export async function createPack(name: string, files: File[], role: 'sticker' | 'emoji'): Promise<Pack | null> {
  const max = role === 'emoji' ? EMOJI_MAX : STICKER_MAX
  const pack: Pack = { id: `pack-${crypto.randomUUID()}`, name: name.trim() || 'Pack', own: true, items: [] }
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    if (file.size > max) continue
    const base = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 24) || 'item'
    const p = await att.prepare(file, base, file.type, false)
    if (role === 'sticker') p.manifest.sticker = true
    pack.items.push({ name: base, role, manifest: p.manifest, locations: [] })
  }
  if (!pack.items.length) return null
  app.vault.packs.push(pack)
  return pack
}

export function deletePack(packId: string) {
  const i = app.vault.packs.findIndex((p) => p.id === packId)
  if (i >= 0) app.vault.packs.splice(i, 1)
}

/** Imports a received pack, merging items into an existing pack of the
 * same name by digest. Returns the pack. */
export function importPack(decoded: DecodedPack): Pack {
  let pack = app.vault.packs.find((p) => p.name === decoded.name)
  if (!pack) {
    pack = { id: `pack-${crypto.randomUUID()}`, name: decoded.name, own: false, items: [] }
    app.vault.packs.push(pack)
  }
  for (const it of decoded.items) {
    if (pack.items.some((x) => x.manifest.digest === it.manifest.digest)) continue
    pack.items.push({ name: it.name, role: it.role, manifest: it.manifest, locations: it.locations })
  }
  return pack
}

/** Plaintext of a pack item: local store for own packs, else fetched and
 * verified from the relay. */
export async function itemBytes(id: Identity, relays: Relay[], item: PackItem): Promise<Blob> {
  const a: AttachmentRef = { manifest: item.manifest, locations: item.locations, kind: 'image', status: 'ready' }
  const stored = await getFile(item.manifest.file_id, item.manifest.chunk_count, item.manifest.media_type || 'image/png')
  if (stored) return stored
  return att.download(id, relays, a, () => {})
}

// Inline emoji rendering: shortcodes in text (`:name:`) resolve against
// imported and own packs. Decrypted images are cached as object URLs for
// the session; `rev` bumps so templates re-render when one lands.
const emojiUrls = new Map<string, string>()
export const emojiState = $state<{ rev: number }>({ rev: 0 })

function findEmoji(name: string): PackItem | undefined {
  for (const p of app.vault.packs) {
    const hit = p.items.find((i) => i.role === 'emoji' && i.name === name)
    if (hit) return hit
  }
  return undefined
}

/** Object URL for a pack item's plaintext, or undefined while loading.
 * One shared cache keyed by digest; emoji lookups and picker thumbnails
 * both come through here. */
export function itemUrl(item: PackItem): string | undefined {
  const key = item.manifest.digest as string
  const hit = emojiUrls.get(key)
  if (hit) return hit
  void (async () => {
    try {
      const id = await import('./app.svelte').then((m) => m.identity())
      const relays = app.vault.relays.filter((r) => r.account)
      const blob = await itemBytes(id, relays, item)
      const url = URL.createObjectURL(blob)
      emojiUrls.set(key, url)
      emojiState.rev++
    } catch {
      /* stays a literal shortcode */
    }
  })()
  return undefined
}

/** Object URL for an emoji shortcode, or undefined while loading. */
export function emojiUrl(name: string): string | undefined {
  const item = findEmoji(name)
  if (!item) return undefined
  return itemUrl(item)
}

// Wire the markdown renderer's emoji resolver to the installed packs. Lives
// here rather than in markdown.ts so the renderer stays free of app state.
import { setEmojiSource } from './markdown'
setEmojiSource(emojiUrl, () => emojiState.rev)
