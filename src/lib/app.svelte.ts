// Application state and actions. Svelte 5 runes; persisted through the
// encrypted vault after every mutation.
import { core, fromHex, now, Op, toHex } from './core'
import { createPasskey } from './passkey'
import { control, fetchDescriptor, normalizeUrl, RelayError } from './relay'
import type { AvatarRef, Contact, Conversation, Identity, Message, Prekey, ProfileView, Relay, RelayInfo, Vault } from './types'
import { emptyVault } from './types'
import { eraseVault, loadVault, saveVault } from './vault'

const PREKEY_TARGET = 100 // §13.1 target pool
const PREKEY_LOW_WATER = 20
const PREKEY_TTL = 14 * 86400
const MESSAGE_TTL = 7 * 86400
const SYNC_INTERVAL_MS = 4000

export const app = $state({
  ready: false,
  vault: emptyVault() as Vault,
  selectedRelay: null as string | null,
  selectedConversation: null as string | null,
  loadError: null as string | null,
})

const persist = () => saveVault(app.vault)

export async function boot() {
  try {
    app.vault = await loadVault()
  } catch (e) {
    app.loadError = `Local data couldn't be decrypted on this device (${String(e)}).`
  }
  app.selectedRelay = app.vault.relays.find((r) => r.account)?.id ?? app.vault.relays[0]?.id ?? null
  app.ready = true
  startSync()
}

export const relayById = (id: string | null) => app.vault.relays.find((r) => r.id === id)
export const addressOf = (relay: Relay) => (relay.account ? `${relay.account.username}@${relay.host}` : '')

/** Short, human-scannable form of an address. Chosen handles are shown
 * whole; only 39-character private random aliases are abbreviated. */
export function shortAddress(address: string): string {
  const [user, host] = address.split('@')
  if (!user || !/^[a-z2-7]{39}$/.test(user)) return address
  return `${user.slice(0, 6)}…${user.slice(-4)}@${host}`
}

/** The verified profile a contact published on a relay, if any. */
export function profileOf(c: Contact | undefined, relayId?: string | null): ProfileView | undefined {
  if (!c?.profiles) return undefined
  return relayId ? c.profiles[relayId] : Object.values(c.profiles)[0]
}

/** Address of a contact on a relay. */
export function contactAddress(c: Contact, relayId: string): string {
  const relay = relayById(relayId)
  return relay && c.addresses[relayId] ? `${c.addresses[relayId]}@${relay.host}` : ''
}

/** Local nickname, else the published name (§31.7: nickname overrides),
 * else the address. */
export function contactName(c: Contact, relayId?: string): string {
  if (c.nickname) return c.nickname
  const published = profileOf(c, relayId)?.text.name
  if (published) return published
  const user = relayId ? c.addresses[relayId] : Object.values(c.addresses)[0]
  const relay = relayById(relayId ?? Object.keys(c.addresses)[0] ?? null)
  return user && relay ? shortAddress(`${user}@${relay.host}`) : c.accountId.slice(0, 12)
}

// ---------------------------------------------------------------------------
// Relays and accounts
// ---------------------------------------------------------------------------

/** Step 1 of adding a relay: fetch and verify its descriptor. Nothing is
 * stored until the user explicitly trusts the shown fingerprint (§7.4). */
export async function inspectRelay(input: string): Promise<{ url: string; info: RelayInfo; host: string }> {
  const url = normalizeUrl(input)
  const info = await fetchDescriptor(url)
  const host = new URL(info.base_url).host
  const pinned = app.vault.relays.find((r) => r.host === host)
  if (pinned && pinned.id !== info.server_id) {
    throw new RelayError('UNTRUSTED_SERVER', `${host} now presents a different identity than the one you trusted. Don't continue unless the relay operator confirms a key change.`)
  }
  if (pinned) throw new RelayError('DUPLICATE', `You already added ${host}.`)
  return { url, info, host }
}

export async function trustRelay(r: { url: string; info: RelayInfo; host: string }) {
  app.vault.relays.push({ id: r.info.server_id, url: r.url, host: r.host, info: r.info, trustedAt: now(), rejected: 0 })
  app.selectedRelay = r.info.server_id
  await persist()
}

export async function removeRelay(id: string) {
  app.vault.relays = app.vault.relays.filter((r) => r.id !== id)
  for (const [cid, c] of Object.entries(app.vault.conversations)) if (c.relayId === id) delete app.vault.conversations[cid]
  if (app.selectedRelay === id) app.selectedRelay = app.vault.relays[0]?.id ?? null
  await persist()
}

async function identity(): Promise<Identity> {
  if (!app.vault.identity) {
    app.vault.identity = await core<Identity>('new_identity')
    await persist()
  }
  return app.vault.identity
}

async function makePrekeys(id: Identity, n: number): Promise<{ keep: Prekey[]; records: string[] }> {
  const keep: Prekey[] = []
  const records: string[] = []
  for (let i = 0; i < n; i++) {
    const p = await core<{ seed: string; ski: string; expires_at: number; record: string }>('new_prekey', { identity: id, now: now(), ttl: PREKEY_TTL })
    keep.push({ seed: p.seed, ski: p.ski, expires_at: p.expires_at })
    records.push(p.record)
  }
  return { keep, records }
}

/** Creates this identity's account on a relay: passkey + device keys. */
/** Chosen-handle form (specification §4.5). Returns a reason, or null. */
export function handleProblem(raw: string): string | null {
  const h = raw.trim().toLowerCase()
  if (h.length < 3) return 'At least 3 characters.'
  if (h.length > 32) return 'At most 32 characters.'
  if (!/^[a-z0-9._-]+$/.test(h)) return 'Use letters, numbers, dots, dashes and underscores.'
  if (!/^[a-z0-9]/.test(h) || !/[a-z0-9]$/.test(h)) return 'Start and end with a letter or number.'
  return null
}

/** Asks the relay whether a handle is free. Creates nothing and reserves
 * nothing; registration re-checks atomically. */
export async function checkHandle(relayId: string, handle: string): Promise<'free' | 'taken'> {
  const relay = relayById(relayId)
  if (!relay) throw new Error('Unknown relay.')
  try {
    await control(await identity(), relay.info, relay.url, Op.authChallenge, { unregistered: true, handle: handle.trim().toLowerCase() })
    return 'free'
  } catch (e) {
    if (e instanceof RelayError && e.status === 'USERNAME_UNAVAILABLE') return 'taken'
    throw e
  }
}

/** Registers this device on a relay. `handle` null = private random alias. */
export async function createAccount(relayId: string, handle: string | null = null) {
  const relay = relayById(relayId)
  if (!relay) throw new Error('Unknown relay.')
  const id = await identity()
  const wanted = handle?.trim().toLowerCase() || ''
  // Naming the handle here makes a taken one fail before the passkey prompt.
  const ch = await control<{ challenge: string; rp_id: string; timeout: number }>(id, relay.info, relay.url, Op.authChallenge, { unregistered: true, handle: wanted })
  const pk = await createPasskey({ challenge: ch.challenge, rpId: ch.rp_id, label: wanted ? `${wanted}@${relay.host}` : `Stillpost · ${relay.host}`, timeout: ch.timeout })
  const { manifest } = await core<{ manifest: string }>('manifest', { identity: id, now: now() })
  const prekeys = await makePrekeys(id, PREKEY_TARGET)
  const reg = await control<{ username: string; account_id: string }>(id, relay.info, relay.url, Op.register, {
    username: wanted,
    manifest,
    attestation: pk.attestation,
    client_data: pk.clientData,
    prekeys: prekeys.records,
  })
  if (reg.account_id !== id.account_id) throw new Error('The relay registered a different account than this device holds. Aborted.')
  relay.account = { username: reg.username, credentialId: pk.credentialId, prekeys: prekeys.keep, createdAt: now() }
  await persist()
  void syncRelay(relay)
}

// ---------------------------------------------------------------------------
// Contacts and conversations
// ---------------------------------------------------------------------------

interface Bundle {
  account_id: string
  root_spki: string
  manifest: string
  server_id: string
  profile: string | null
  devices: { device_id: string; signing_spki: string; encryption_spki: string; prekey_id: string | null; prekey_spki: string | null }[]
}

/** Looks an address up on the given relay and verifies the whole chain
 * locally. Returns only devices whose keys the account root vouches for. */
async function lookup(relay: Relay, address: string): Promise<Bundle> {
  const id = await identity()
  const b = await control<Bundle>(id, relay.info, relay.url, Op.lookup, { address })
  if (b.server_id !== relay.id) throw new RelayError('UNTRUSTED_SERVER', 'The relay answered for a different relay identity.')
  if ((await core<string>('account_id', { root_spki: b.root_spki })) !== b.account_id) {
    throw new RelayError('UNTRUSTED_CONTACT', 'The directory returned keys that do not match the account.')
  }
  const verified: Bundle['devices'] = []
  for (const d of b.devices) {
    try {
      const facts = await core<{ device_id: string }>('verify_contact', { root_spki: b.root_spki, manifest: b.manifest, signing_spki: d.signing_spki, now: now() })
      if (facts.device_id === d.device_id) verified.push(d)
    } catch {
      /* device not vouched for by the root: never encrypt to it */
    }
  }
  if (verified.length === 0) throw new RelayError('UNTRUSTED_CONTACT', 'None of this account’s devices could be verified.')
  return { ...b, devices: verified }
}

function upsertContact(relay: Relay, accountId: string, rootSpki: string, username: string): Contact {
  // An address we already knew now pointing at a different account is a
  // directory change the user must see (§6.3).
  for (const other of Object.values(app.vault.contacts)) {
    if (other.accountId !== accountId && other.addresses[relay.id] === username) {
      delete other.addresses[relay.id]
      other.identityWarning = `${username}@${relay.host} now belongs to a different account.`
    }
  }
  let c = app.vault.contacts[accountId]
  if (!c) {
    c = { accountId, rootSpki, addresses: {} }
    app.vault.contacts[accountId] = c
  }
  if (c.addresses[relay.id] && c.addresses[relay.id] !== username) {
    c.identityWarning = `This contact’s address on ${relay.host} changed.`
  }
  c.addresses[relay.id] = username
  return app.vault.contacts[accountId]
}

// ---------------------------------------------------------------------------
// Profiles (§31)
// ---------------------------------------------------------------------------

interface VerifiedProfile {
  sequence: number
  issued_at: number
  records: Record<string, any>
}

/** Verifies a profile record against the contact's root key and keeps it
 * only if its sequence is the highest seen (rollback, §31.7). */
async function ingestProfile(relay: Relay, c: Contact, record?: string | null) {
  if (!record) return
  let p: VerifiedProfile
  try {
    p = await core<VerifiedProfile>('verify_profile', { root_spki: c.rootSpki, record })
  } catch {
    return // unverifiable profiles are ignored, never shown
  }
  c.profiles ??= {}
  const prev = c.profiles[relay.id]
  if (prev && prev.sequence >= p.sequence) return
  const { avatar, ...text } = p.records as Record<string, string> & { avatar?: AvatarRef }
  const view: ProfileView = { sequence: p.sequence, issuedAt: p.issued_at, text, avatar }
  if (avatar && prev?.avatar?.digest === avatar.digest) view.avatarUrl = prev.avatarUrl
  c.profiles[relay.id] = view
  if (avatar && !view.avatarUrl) void loadAvatar(relay, c.accountId, avatar)
}

const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
}

/** Fetches an avatar by digest and shows it only if the bytes match the
 * signed commitment (§31.7). */
async function loadAvatar(relay: Relay, accountId: string, ref: AvatarRef) {
  try {
    const { avatar } = await control<{ avatar: string }>(await identity(), relay.info, relay.url, Op.profileAvatar, { account_id: accountId, digest: ref.digest })
    const bytes = fromHex(avatar)
    if (bytes.length !== ref.length || !MAGIC[ref.media_type]?.(bytes)) return
    if ((await core<string>('sha384', { data: avatar })) !== ref.digest) return
    const view = app.vault.contacts[accountId]?.profiles?.[relay.id]
    if (view?.avatar?.digest !== ref.digest) return // superseded meanwhile
    view.avatarUrl = `data:${ref.media_type};base64,${base64(bytes)}`
    await persist()
  } catch {
    /* no avatar shown; the postmark stands in */
  }
}

function base64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

/** A verified contact whose published or chosen name looks the same as
 * this contact's (§31.7 impersonation warning). */
export function lookalikeOf(c: Contact, relayId: string): Contact | undefined {
  if (c.verifiedAt) return undefined
  const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s._\-·]/g, '')
  const mine = profileOf(c, relayId)?.text.name
  if (!mine) return undefined
  const f = fold(mine)
  return Object.values(app.vault.contacts).find(
    (o) => o.accountId !== c.accountId && o.verifiedAt && [o.nickname, ...Object.values(o.profiles ?? {}).map((p) => p.text.name)].some((n) => n && fold(n) === f),
  )
}

export class ProfileError extends Error {
  constructor(
    message: string,
    public keys: string[],
  ) {
    super(message)
  }
}

const reasonText: Record<string, string> = {
  invalid: 'Some fields aren’t in a form the relay accepts.',
  unsupported: 'This relay doesn’t store some of these fields.',
  too_large: 'The profile is larger than this relay allows.',
  avatar: 'The relay couldn’t confirm the picture. Choose it again.',
  stale: 'A newer profile is already published. Try again.',
  signature: 'The relay couldn’t verify the profile signature.',
  account: 'The profile was signed for a different account.',
}

/** Signs and publishes this account's profile on one relay (§31.6).
 * `avatar`: new image bytes, 'keep' the published one, or null for none. */
export async function publishProfile(relayId: string, text: Record<string, string>, avatar: { bytes: Uint8Array; type: string } | 'keep' | null) {
  const relay = relayById(relayId)
  if (!relay?.account) throw new Error('No account on this relay.')
  const id = await identity()
  const prev = relay.account.profile
  const records: Record<string, unknown> = { ...text }
  let ref: AvatarRef | undefined
  let upload: string | undefined
  let avatarUrl: string | undefined
  if (avatar === 'keep' && prev?.avatar) {
    ref = prev.avatar
    avatarUrl = prev.avatarUrl
  } else if (avatar && avatar !== 'keep') {
    upload = toHex(avatar.bytes)
    ref = { media_type: avatar.type, digest: await core<string>('sha384', { data: upload }), length: avatar.bytes.length }
    avatarUrl = `data:${avatar.type};base64,${base64(avatar.bytes)}`
  }
  if (ref) records.avatar = ref
  // Sequence: strictly increasing, and time-based so a restored device
  // doesn't collide with what it published before.
  const sequence = Math.max((prev?.sequence ?? 0) + 1, now())
  let signed: { record: string; records: Record<string, string> }
  try {
    signed = await core('sign_profile', { identity: id, records, sequence, now: now() })
  } catch (e) {
    const keys = /invalid keys: (.*)$/.exec(String(e))?.[1]?.split(',') ?? []
    throw new ProfileError('Some fields aren’t valid.', keys)
  }
  try {
    await control(id, relay.info, relay.url, Op.profilePublish, { record: signed.record, avatar: upload })
  } catch (e) {
    if (e instanceof RelayError && e.status === 'PROFILE_REJECTED') {
      throw new ProfileError(reasonText[e.detail?.reason] ?? e.message, e.detail?.keys ?? [])
    }
    throw e
  }
  const { avatar: _a, ...clean } = signed.records as Record<string, string> & { avatar?: unknown }
  relay.account.profile = { record: signed.record, sequence, issuedAt: now(), text: clean, avatar: ref, avatarUrl }
  await persist()
}

function conversationFor(relayId: string, contactId: string): Conversation {
  const key = `${relayId}:${contactId}`
  app.vault.conversations[key] ??= { id: key, relayId, contactId, messages: [], unread: 0, updatedAt: now() }
  return app.vault.conversations[key]
}

/** Parses "user@host" into the relay the user holds an account on. */
export function relayForAddress(address: string): Relay {
  const at = address.lastIndexOf('@')
  if (at <= 0) throw new RelayError('BAD_ADDRESS', 'Addresses look like name@relay.host.')
  const host = address.slice(at + 1).toLowerCase()
  const relay = app.vault.relays.find((r) => r.host.toLowerCase() === host)
  if (!relay) throw new RelayError('SERVER_MISMATCH', `You don't have an account on ${host}. Add that relay first; you can only write to people on relays where you hold an account.`)
  if (!relay.account) throw new RelayError('SERVER_MISMATCH', `Create your account on ${host} first.`)
  return relay
}

export async function startConversation(address: string): Promise<string> {
  const clean = address.trim()
  const relay = relayForAddress(clean)
  const user = clean.slice(0, clean.lastIndexOf('@'))
  if (user === relay.account!.username) throw new RelayError('SELF', 'That’s your own address.')
  const b = await lookup(relay, clean)
  if (b.account_id === app.vault.identity?.account_id) throw new RelayError('SELF', 'That’s your own account.')
  const contact = upsertContact(relay, b.account_id, b.root_spki, user)
  await ingestProfile(relay, contact, b.profile)
  const conv = conversationFor(relay.id, b.account_id)
  app.selectedRelay = relay.id
  app.selectedConversation = conv.id
  await persist()
  return conv.id
}

export async function setNickname(contactId: string, nickname: string) {
  const c = app.vault.contacts[contactId]
  if (!c) return
  c.nickname = nickname.trim() || undefined
  await persist()
}

export async function markVerified(contactId: string) {
  const c = app.vault.contacts[contactId]
  if (!c) return
  c.verifiedAt = now()
  c.identityWarning = undefined
  await persist()
}

export async function unverify(contactId: string) {
  const c = app.vault.contacts[contactId]
  if (!c) return
  c.verifiedAt = undefined
  await persist()
}

export async function safetyCode(contactId: string): Promise<string> {
  return core<string>('safety_code', { a: app.vault.identity!.account_id, b: contactId })
}

export function markRead(convId: string) {
  const c = app.vault.conversations[convId]
  if (c && c.unread) {
    c.unread = 0
    void persist()
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export async function send(convId: string, text: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  if (!conv || !relay?.account || !contact) return
  const body = text.trim()
  if (!body) return
  const msg: Message = { id: `local-${crypto.randomUUID()}`, from: 'me', text: body, at: now(), state: 'sending' }
  conv.messages.push(msg)
  conv.updatedAt = msg.at
  const m = conv.messages[conv.messages.length - 1]
  await persist()
  await deliver(relay, contact, m)
}

export async function retry(convId: string, messageId: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  const m = conv?.messages.find((x) => x.id === messageId)
  if (!relay || !contact || !m) return
  m.state = 'sending'
  m.detail = undefined
  await deliver(relay, contact, m)
}

async function deliver(relay: Relay, contact: Contact, m: Message) {
  try {
    const id = await identity()
    const username = contact.addresses[relay.id]
    // Each send reserves fresh one-time prekeys (§12.2, §13.1).
    const b = await lookup(relay, `${username}@${relay.host}`)
    if (b.account_id !== contact.accountId) {
      contact.identityWarning = `${username}@${relay.host} now belongs to a different account.`
      throw new RelayError('UNTRUSTED_CONTACT', 'This address now belongs to a different account. Nothing was sent.')
    }
    void ingestProfile(relay, contact, b.profile)
    const ready = b.devices.filter((d) => d.prekey_spki)
    if (ready.length === 0) throw new RelayError('PREKEYS_EXHAUSTED', 'The recipient has no fresh keys right now. Nothing was sent; try again after they come online.')
    const envelopes: string[] = []
    let firstId = ''
    for (const d of ready) {
      const sealed = await core<{ envelope: string; message_id: string }>('seal_text', {
        identity: id,
        to: { account_id: b.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id },
        text: m.text,
        now: now(),
        ttl: MESSAGE_TTL,
      })
      envelopes.push(sealed.envelope)
      firstId ||= sealed.message_id
    }
    const res = await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes })
    const failed = res.results.filter((r) => r.status_name !== 'OK')
    if (failed.length === res.results.length) throw new RelayError(failed[0].status_name, `The relay refused the letter (${failed[0].status_name}).`)
    m.id = firstId
    m.state = 'sent'
  } catch (e) {
    const status = e instanceof RelayError ? e.status : 'ERROR'
    m.state = status === 'PREKEYS_EXHAUSTED' ? 'waiting' : 'failed'
    m.detail = e instanceof Error ? e.message : String(e)
  }
  await persist()
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

let syncTimer: ReturnType<typeof setInterval> | null = null
const syncing = new Set<string>()

function startSync() {
  if (syncTimer) return
  const tick = () => {
    for (const r of app.vault.relays) if (r.account) void syncRelay(r)
  }
  tick()
  syncTimer = setInterval(tick, SYNC_INTERVAL_MS)
}

interface FetchItem {
  envelope: string
  sender_username: string
  sender_root_spki: string
  sender_manifest: string
  sender_signing_spki: string
  sender_profile: string | null
}

export async function syncRelay(relay: Relay) {
  if (!relay.account || syncing.has(relay.id)) return
  syncing.add(relay.id)
  try {
    const id = await identity()
    const { items } = await control<{ items: FetchItem[] }>(id, relay.info, relay.url, Op.fetch, { max: 50 })
    const acks: string[] = []
    let changed = false
    for (const item of items) {
      try {
        const msg = await core<{
          message_id: string
          sender_account_id: string
          sender_username: string
          text: string | null
          created_at: number
          prekey_ski: string
        }>('open_peer', { identity: id, item, prekeys: relay.account.prekeys, now: now() })
        // One-time prekey consumed: delete the private half (§13.2).
        relay.account.prekeys = relay.account.prekeys.filter((p) => p.ski !== msg.prekey_ski)
        const contact = upsertContact(relay, msg.sender_account_id, item.sender_root_spki, item.sender_username)
        await ingestProfile(relay, contact, item.sender_profile)
        const conv = conversationFor(relay.id, contact.accountId)
        if (!conv.messages.some((m) => m.id === msg.message_id)) {
          conv.messages.push({ id: msg.message_id, from: 'them', text: msg.text ?? '', at: msg.created_at, state: 'received' })
          conv.messages.sort((a, b) => a.at - b.at)
          conv.updatedAt = Math.max(conv.updatedAt, msg.created_at)
          if (app.selectedConversation !== conv.id || document.hidden) conv.unread++
        }
        acks.push(msg.message_id)
      } catch {
        // Failed verification: discard and count. The relay holds nothing
        // we can trust, and retaining it would only replay the failure.
        relay.rejected++
        try {
          const parsed = await rejectedId(item.envelope)
          if (parsed) acks.push(parsed)
        } catch {
          /* unparseable: it will expire on the relay */
        }
      }
      changed = true
    }
    // Persist before acknowledging: the relay deletes on ack (§15.4).
    if (changed) await persist()
    if (acks.length) await control(id, relay.info, relay.url, Op.ack, { message_ids: acks })
    await replenish(relay, id)
    relay.lastSync = now()
    relay.syncError = undefined
  } catch (e) {
    relay.syncError = e instanceof Error ? e.message : String(e)
  } finally {
    syncing.delete(relay.id)
  }
}

async function rejectedId(envelopeHex: string): Promise<string | null> {
  return core<string>('envelope_id', { envelope: envelopeHex })
}

async function replenish(relay: Relay, id: Identity) {
  const acct = relay.account!
  acct.prekeys = acct.prekeys.filter((p) => p.expires_at > now())
  if (acct.prekeys.length >= PREKEY_LOW_WATER) return
  const { keep, records } = await makePrekeys(id, PREKEY_TARGET - acct.prekeys.length)
  // Save private halves before publishing public ones.
  acct.prekeys.push(...keep)
  await persist()
  await control(id, relay.info, relay.url, Op.prekeyUpload, { records })
}

// ---------------------------------------------------------------------------

export async function eraseEverything() {
  if (syncTimer) clearInterval(syncTimer)
  syncTimer = null
  await eraseVault()
  location.reload()
}
