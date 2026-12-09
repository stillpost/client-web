// SPT-012 (SPECIFICATION-1.1 §4): the encrypted backup container.
//
// One byte envelope (`SPBC` + header + AEAD ciphertext) serves user backup
// export, device-to-device restore, and cross-version migration. The
// container carries DATA, never identity keys: the recovery phrase is the
// root seed's carrier, and per-device key material (device keypairs, prekeys,
// group chains) is regenerated, never transferred. Exported files use the
// passphrase profile (Argon2id-hardened, honestly a "backup passphrase",
// never a "recovery phrase"); the Note-to-Self copy (Slice 3) uses the
// seed profile and is unlocked by the phrase itself.
//
// This replaces the 1.0-era PBKDF2 export format, whose web and macOS
// variants could not read each other (audit finding #17).
import { core } from './core'
import { CURRENT_STATE_VERSION, emptyVault, type Contact, type Group, type Vault } from './types'

export interface ContainerPayload {
  state_version: number
  account: { account_id: string; root_spki: string; manifest_epoch?: number }
  contacts: Record<string, any>[]
  settings: Record<string, string | number>
  conversations_meta: Record<string, any>[]
  groups: Record<string, any>[]
}

const hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** The container payload for this vault (§4.5). Relay-scoped usernames are
 * stored by host so a restore on any relay set can find them. */
export function buildPayload(vault: Vault): ContainerPayload {
  const id = vault.identity
  if (!id) throw new Error('Create your account before exporting a backup.')
  const hostOf = new Map(vault.relays.map((r) => [r.id, r.host]))
  const contacts = Object.values(vault.contacts).map((c) => ({
    account_id: c.accountId,
    root_spki: c.rootSpki,
    addresses: Object.fromEntries(
      Object.entries(c.addresses ?? {}).map(([relayId, user]) => [hostOf.get(relayId) ?? relayId, user]),
    ),
    ...(c.nickname ? { nickname: c.nickname } : {}),
    ...(c.verifiedAt ? { verified: 1 } : {}),
    ...(c.blockedAt ? { blocked: 1 } : {}),
  }))
  const conversations_meta = Object.values(vault.conversations).map((c) => ({
    address: c.contactId && !c.groupId ? contactAddress(vault, c.contactId, c.relayId) : c.id,
    kind: c.groupId ? 2 : 1,
    ...(c.pinned ? { pinned: 1 } : {}),
  }))
  const groups = Object.values(vault.groups)
    .filter((g) => !g.removed)
    .map((g: Group) => ({
      group_id: g.state.group_id,
      name: g.state.name,
      created_at: g.state.created_at,
      members: g.state.members.map((m) => ({ account_id: m.account_id, host: m.host, username: m.username, role: m.role })),
    }))
  return {
    state_version: CURRENT_STATE_VERSION,
    account: { account_id: id.account_id, root_spki: id.root_spki },
    contacts,
    settings: {},
    conversations_meta,
    groups,
  }
}

function contactAddress(vault: Vault, contactId: string, relayId: string): string {
  const c = vault.contacts[contactId]
  const host = vault.relays.find((r) => r.id === relayId)?.host
  const user = c?.addresses?.[relayId]
  return user && host ? `${user}@${host}` : contactId
}

/** Seals the vault snapshot into a container; returns the download blob. */
export async function exportContainer(vault: Vault, passphrase: string): Promise<Blob> {
  if (!passphrase) throw new Error('Choose a passphrase first.')
  const payload = buildPayload(vault)
  const now = Math.floor(Date.now() / 1000)
  const out = await core<{ container: string }>('backup_write', { profile: 2, passphrase, payload, now })
  return new Blob([hexToBytes(out.container) as BlobPart], { type: 'application/octet-stream' })
}

/** The recovery phrase for this account, derived from the root seed the
 * vault already holds. The phrase is shown once and never stored. */
export async function recoveryPhrase(vault: Vault): Promise<string> {
  if (!vault.identity) throw new Error('Create your account first.')
  const out = await core<{ phrase: string }>('backup_phrase_from_seed', { seed: vault.identity.root_seed })
  return out.phrase
}

export type RestoreMode = 'replace' | 'merge'

/** Opens a container file (passphrase profile) and returns its payload. */
export async function openContainerFile(file: File, passphrase: string): Promise<{ payload: ContainerPayload; created: number }> {
  if (!passphrase) throw new Error('Enter the backup passphrase.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const out = await core<{ payload: ContainerPayload; meta: { profile: number; created: number } }>('backup_open', {
    container: bytesToHex(bytes),
    passphrase,
  })
  if (out.meta.profile !== 2) throw new Error('That container is a sync copy: unlock it with your recovery phrase.')
  return { payload: out.payload, created: out.meta.created }
}

/** Applies a container payload to a vault (§4.6). `replace` starts from an
 * empty vault; `merge` keeps this device's data and unions the container's
 * contacts into it. Relay-scoped usernames arrive by host and are re-keyed
 * by relay id where the host is known.
 *
 * Group metadata is NOT materialised as groups: chain keys do not survive
 * restore (§4.6) and the group-device re-entry flow is a declared open
 * item, so a stub group here would render broken. Callers surface the
 * group count from `groupCount` and the groups re-appear as their members
 * re-add this device. */
export function applyPayload(target: Vault, payload: ContainerPayload, mode: RestoreMode): Vault {
  const hostToRelay = new Map(target.relays.map((r) => [r.host, r.id]))
  const contacts: Record<string, Contact> = mode === 'replace' ? {} : { ...target.contacts }
  for (const c of payload.contacts ?? []) {
    const id = c.account_id
    if (!id) continue
    const addresses: Record<string, string> = {}
    for (const [host, user] of Object.entries(c.addresses ?? {})) {
      addresses[hostToRelay.get(host) ?? host] = user as string
    }
    const existing = contacts[id]
    contacts[id] = {
      accountId: id,
      rootSpki: c.root_spki ?? existing?.rootSpki ?? '',
      nickname: (c.nickname as string) ?? existing?.nickname,
      verifiedAt: c.verified ? (existing?.verifiedAt ?? Math.floor(Date.now() / 1000)) : existing?.verifiedAt,
      blockedAt: c.blocked ? (existing?.blockedAt ?? Math.floor(Date.now() / 1000)) : existing?.blockedAt,
      self: existing?.self,
      addresses: { ...existing?.addresses, ...addresses },
    }
  }
  const vault: Vault = mode === 'replace' ? { ...emptyVault(), state_version: CURRENT_STATE_VERSION } : { ...target }
  vault.contacts = contacts
  return vault
}

/** How many groups the container knows about, for the restore summary. */
export function groupCount(payload: ContainerPayload): number {
  return (payload.groups ?? []).length
}
