// Application state and actions. Svelte 5 runes; persisted through the
// encrypted vault after every mutation.
import { core, fromHex, now, Op, toHex } from './core'
import { apiVersion, control, fetchDescriptor, normalizeUrl, RelayError } from './relay'
import { discover, type Discovery } from './discovery'
import { applyPayload, buildPayload, type ContainerPayload } from './backup'
import type { AttachmentRef, AvatarRef, Contact, Conversation, DeviceKeys, Group, GroupMember, GroupState, Identity, Message, Prekey, ProfileView, ReceivingChain, Relay, RelayInfo, SendingChain, Vault } from './types'
import { emptyVault, CURRENT_STATE_VERSION } from './types'
import { deleteFile, eraseVault, getFile, loadVault, saveVault } from './vault'
import { canStream, streamUrl } from './stream'
import * as att from './attachments'
  // (attachments upload is also statically bound below)
import { decodePackBody, encodePackBody, importPack, itemBytes, uploadPack } from './packs.svelte'

const PREKEY_TARGET = 100 // §13.1 target pool
const PREKEY_LOW_WATER = 20
const PREKEY_TTL = 14 * 86400
// §7.1/§7.4: the flagged last-resort prekey's validity. The device rotates
// it at half-life so a fresh one is always in place before the old lapses.
const LAST_RESORT_TTL = 24 * 3600
// Manifest validity for sets this client signs (§6.4 caps it at 30 days; it
// is refreshed at half-life, §6.3).
const MANIFEST_VALIDITY = 30 * 86400
const MESSAGE_TTL = 7 * 86400
const SYNC_INTERVAL_MS = 5000

export const app = $state({
  ready: false,
  vault: emptyVault() as Vault,
  selectedRelay: null as string | null,
  selectedConversation: null as string | null,
  loadError: null as string | null,
  /** Live delivery state per relay id. */
  streams: {} as Record<string, 'live' | 'connecting' | 'offline'>,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
})

const persist = () => saveVault(app.vault)

export async function boot() {
  try {
    app.vault = await loadVault()
    // SPT/1.1 §3: the state ladder. Vaults written before the field existed
    // read as state_version 0 and migrate silently; anything newer than this
    // build refuses to open instead of being silently downgraded.
    const sv = app.vault.state_version ?? 0
    if (sv > CURRENT_STATE_VERSION) {
      app.loadError =
        `This device's Stillpost data was written by a newer version of the app (state ${sv}; this build supports ${CURRENT_STATE_VERSION}). Update the app to open it — the data is untouched.`
      app.ready = true
      return
    }
    // Vaults written before a field existed keep loading: back-fill the
    // defaults here so a refresh after an update never renders an older
    // vault into code that expects the new shape.
    app.vault.groups ??= {}
    app.vault.orphanChains ??= []
    app.vault.heldTexts ??= []
    app.vault.packs ??= []
    if (sv < CURRENT_STATE_VERSION) {
      app.vault.state_version = CURRENT_STATE_VERSION
      persist()
    }
    // A self contact is its own root of trust: verified by definition, on
    // every device, however the contact came to exist.
    for (const c of Object.values(app.vault.contacts)) if (c.self) c.verifiedAt ??= now()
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

/** What to call a conversation whose contact record is missing (it shouldn't
 * happen for new calls; older call records may point at one): never a bare
 * "Unknown", which would make two different strangers look the same. */
export function strangerName(accountId: string): string {
  return `Unknown account ${accountId.slice(0, 8)}`
}

/** Local nickname, else the published name (§31.7: nickname overrides),
 * else the address. Your own note-to-self conversation is just "You". */
export function contactName(c: Contact, relayId?: string): string {
  if (c.self) return 'You'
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
export async function inspectRelay(input: string): Promise<{ url: string; info: RelayInfo; host: string; label?: string }> {
  // SPT/1.1 §13: DNS discovery may redirect an identity host to an
  // endpoint, or name the address domain behind an endpoint URL. Every
  // claimed fact is re-verified below against the descriptor.
  let d: Discovery = { url: normalizeUrl(input), host: '' }
  try {
    d = await discover(input)
  } catch (e) {
    // DISCOVERY_MISMATCH propagates; anything else is the 1.0 fallback.
    if (e instanceof RelayError) throw e
  }
  const url = d.url
  const info = await fetchDescriptor(url)
  // §13.2: the descriptor must carry the root the record named, and its
  // base_url must be the identity host.
  if (d.root && info.server_id !== d.root) {
    throw new RelayError('UNTRUSTED_SERVER', `The relay at ${new URL(url).host} is not the one the address names. Don't continue unless the relay operator confirms a key change.`)
  }
  // The base_url check applies only when a record drove the decision;
  // the 1.0 fallback keeps the descriptor's own host.
  if (d.root && new URL(info.base_url).host !== d.host) {
    throw new RelayError('UNTRUSTED_SERVER', `The relay's identity document claims a different address domain than its discovery record.`)
  }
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

/** Deletes the account on this relay and then the relay locally. The
 * relay erases the directory entry, devices, prekeys, queued letters,
 * push endpoints, profile, pairing beacons, and owned attachment
 * transfers; the username becomes free. Letters already delivered to
 * other devices stay there - deletion reaches no further than the
 * relay's copy. */
export async function deleteAccount(id: string) {
  const relay = relayById(id)
  if (!relay?.account) return
  const me = await identity()
  await control(me, relay.info, relay.url, Op.accountDelete, {})
  await removeRelay(id)
}

export async function removeRelay(id: string) {
  disconnectStream(id)
  app.vault.relays = app.vault.relays.filter((r) => r.id !== id)
  for (const [cid, c] of Object.entries(app.vault.conversations)) if (c.relayId === id) delete app.vault.conversations[cid]
  if (app.selectedRelay === id) app.selectedRelay = app.vault.relays[0]?.id ?? null
  await persist()
}

/** The account's identity, or throws — for modules that need it rarely. */
export async function identity(): Promise<Identity> {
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

/** One flagged last-resort prekey record (§7.1): a separate keypair with
 * the label 6 flag set, valid one rotation window. */
async function makeFlagged(id: Identity): Promise<{ prekey: Prekey; record: string }> {
  const p = await core<{ seed: string; ski: string; expires_at: number; record: string }>('new_prekey', {
    identity: id,
    now: now(),
    ttl: LAST_RESORT_TTL,
    last_resort: true,
  })
  return { prekey: { seed: p.seed, ski: p.ski, expires_at: p.expires_at, last_resort: true }, record: p.record }
}

/** Adds the flagged last-resort record to a registration's prekeys — only
 * for relays advertising DEVICE_REVOCATION (code 2), which also carries §7
 * (§2.3). Against any other relay the flag would be silently read as an
 * ordinary one-time prekey. */
async function addFlagged(prekeys: Awaited<ReturnType<typeof makePrekeys>>, id: Identity, info: RelayInfo): Promise<void> {
  if (!(info.capabilities ?? []).includes(2)) return
  const flagged = await makeFlagged(id)
  prekeys.keep.push(flagged.prekey)
  prekeys.records.push(flagged.record)
}

/** SPT/1.1 §7.1/§7.4: every device publishes one flagged last-resort
 * prekey alongside its one-time pool and rotates it at half-life. The
 * rotated-out key's private half is retained for MESSAGE_TTL (the letters'
 * retention window) so letters sealed just before rotation still open
 * (§7.4); the relay replaces its copy the moment the new record lands. */
async function ensureLastResort(relay: Relay, id: Identity) {
  const acct = relay.account!
  acct.retired = (acct.retired ?? []).filter((r) => now() - (r.dropped_at ?? 0) < MESSAGE_TTL)
  const flagged = acct.prekeys.find((p) => p.last_resort)
  if (flagged && flagged.expires_at > now() + LAST_RESORT_TTL / 2) return
  const made = await makeFlagged(id)
  // Publish first: committing a key the relay never saw would leave the
  // device believing it is last-resort-reachable when it is not.
  await control(id, relay.info, relay.url, Op.prekeyUpload, { records: [made.record] })
  if (flagged) {
    acct.retired.push({ ...flagged, dropped_at: now() })
    acct.prekeys = acct.prekeys.filter((p) => p.ski !== flagged.ski)
  }
  acct.prekeys.push(made.prekey)
  await persist()
}

/** Creates this identity's account on a relay: device keys only. The
 * account is the keys (§5); the relay never sees them, and no separate
 * authentication credential exists (§8). */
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
    await control(await identity(), relay.info, relay.url, Op.handleCheck, { unregistered: true, handle: handle.trim().toLowerCase() })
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
  // Naming the handle at register makes a taken one fail atomically, so no
  // separate probe round is needed here; the form has already probed.
  const { manifest } = await core<{ manifest: string }>('manifest', { identity: id, now: now() })
  const prekeys = await makePrekeys(id, PREKEY_TARGET)
  // §7.1: a fresh device is last-resort-reachable from its first publish,
  // on relays that advertise it (capability 2, §2.3).
  await addFlagged(prekeys, id, relay.info)
  const reg = await control<{ username: string; account_id: string }>(id, relay.info, relay.url, Op.register, {
    username: wanted,
    manifest,
    prekeys: prekeys.records,
  })
  if (reg.account_id !== id.account_id) throw new Error('The relay registered a different account than this device holds. Aborted.')
  relay.account = { username: reg.username, prekeys: prekeys.keep, createdAt: now(), manifest }
  await persist()
  void syncRelay(relay)
}

// ---------------------------------------------------------------------------
// Device pairing (§17.1): one key-holding device provisions another over the
// relay. The relay sees only H(secret) and sealed blobs; the account root
// travels end-to-end, never to the server.
// ---------------------------------------------------------------------------

export interface PairingStart {
  secret: string
  code: string
  beacon_key: string
}

export interface PairingReadResult {
  beacon: string | null
  request: string | null
  response: string | null
}

/** Existing device: mint the secret shown as a QR and a typed code. */
export async function pairingStart(): Promise<PairingStart> {
  return core<PairingStart>('pairing_new')
}

/** Recovers secret + beacon key from a typed or scanned code — how the
 * account holder adopts a code that the NEW device generated. */
export async function pairingKey(code: string): Promise<PairingStart> {
  return core<PairingStart>('pairing_key', { code })
}

/** Epoch of this account's current root manifest on the relay. */
async function accountEpoch(relay: Relay, id: Identity): Promise<number> {
  const b = await control<{ manifest: string }>(id, relay.info, relay.url, Op.lookup, { address: addressOf(relay) })
  const info = await core<{ epoch: number }>('manifest_info', { manifest: b.manifest })
  return info.epoch
}

/** Existing device: seal the beacon (account facts for the new device) and
 * publish it under the hashed secret. */
export async function pairingOpen(relayId: string, secret: string, beaconKey: string): Promise<{ epoch: number }> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new Error('This relay has no account on it.')
  const id = await identity()
  const epoch = await accountEpoch(relay, id)
  const { beacon } = await core<{ beacon: string }>('pairing_beacon_new', { identity: id, username: relay.account.username, secret, now: now() })
  await control(id, relay.info, relay.url, Op.pairingOpen, { beacon_key: beaconKey, beacon })
  return { epoch }
}

/** Existing device: one poll of the beacon. */
export async function pairingPoll(relayId: string, beaconKey: string): Promise<PairingReadResult> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new Error('This relay has no account on it.')
  return control<PairingReadResult>(await identity(), relay.info, relay.url, Op.pairingRead, { beacon_key: beaconKey })
}

export interface PairingRequestInfo {
  signing_spki: string
  encryption_spki: string
  device_id: string
  created_at: number
}

/** Existing device: verify and describe the requesting device. */
export async function pairingRequestInfo(request: string, code: string): Promise<PairingRequestInfo> {
  return core<PairingRequestInfo>('pairing_request_read', { request, code })
}

/** Existing device: seal the account root to the approved device and answer. */
export async function pairingApprove(relayId: string, beaconKey: string, request: string, code: string): Promise<PairingRequestInfo> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new Error('This relay has no account on it.')
  const id = await identity()
  const info = await pairingRequestInfo(request, code)
  const epoch = await accountEpoch(relay, id)
  const { response } = await core<{ response: string }>('pairing_response_new', {
    identity: id,
    username: relay.account.username,
    epoch,
    encryption_spki: info.encryption_spki,
    now: now(),
  })
  await control(id, relay.info, relay.url, Op.pairingRespond, { beacon_key: beaconKey, response })
  return info
}

export interface PairingProbe {
  url: string
  info: RelayInfo
  host: string
  secret: string
  code: string
  beaconKey: string
  device: DeviceKeys
  account: {
    account_id: string
    username: string
    signing_spki: string
    encryption_spki: string
    device_id: string
    created_at: number
  }
}

/** Reads `#pair=<host>&code=<CODE>` out of the URL — the link a scanned or
 * opened pairing QR carries. Null when this isn't a pairing link. */
export function parsePairingHash(): { host: string; code: string } | null {
  if (!location.hash.startsWith('#pair=')) return null
  const q = new URLSearchParams(location.hash.slice(1))
  const host = (q.get('pair') ?? '').trim()
  const code = (q.get('code') ?? '').trim()
  return host && code ? { host, code } : null
}

/** Removes the pairing hash from the address bar once it has been used. */
export function clearPairingHash() {
  history.replaceState(null, '', location.pathname + location.search)
}

/** Reads `#to=<address>` out of the URL — an address link. Null when
 * this isn't one. */
export function parseToHash(): string | null {
  if (!location.hash.startsWith('#to=')) return null
  const a = decodeURIComponent(location.hash.slice(4)).trim()
  return a.includes('@') ? a : null
}

export function clearToHash() {
  history.replaceState(null, '', location.pathname + location.search)
}

/** An address link waiting to land in the start field. */
export const deepLink = $state({ to: null as string | null })

/** New device, before approval: recover the secret, verify the relay and the
 * beacon, and hold fresh device keys in memory. Nothing is persisted. */
export async function pairingProbe(hostInput: string, code: string): Promise<PairingProbe> {
  const key = await core<PairingStart>('pairing_key', { code })
  const url = normalizeUrl(hostInput)
  const info = await fetchDescriptor(url)
  const host = new URL(info.base_url).host
  const device = await core<DeviceKeys>('pairing_identity_new')
  let read: PairingReadResult
  try {
    read = await control<PairingReadResult>(device, info, url, Op.pairingRead, { unregistered: true, beacon_key: key.beacon_key })
  } catch (e) {
    if (e instanceof RelayError && e.status === 'PAIRING_NOT_FOUND') {
      throw new RelayError('PAIRING_NOT_FOUND', `That code isn't live on ${host}. Check the relay address and ask the other device for a fresh code.`)
    }
    throw e
  }
  if (!read.beacon) throw new RelayError('PAIRING_NOT_FOUND', `That code isn't live on ${host}. It may have expired; ask for a fresh one.`)
  const account = await core<PairingProbe['account']>('pairing_beacon_read', { beacon: read.beacon, code })
  return { url, info, host, secret: key.secret, code: key.code, beaconKey: key.beacon_key, device, account }
}

/** New device, after approval: publish the request, wait for the sealed
 * account root, register this device, and persist the relay. */
export async function pairingComplete(p: PairingProbe, onStep?: (text: string) => void): Promise<Relay> {
  if (app.vault.identity) throw new Error('This browser already holds an account. Erase it first if you mean to replace it.')

  onStep?.('Asking the other device…')
  const { request } = await core<{ request: string }>('pairing_request_new', { identity: p.device, code: p.code, now: now() })
  await control(p.device, p.info, p.url, Op.pairingWrite, { beacon_key: p.beaconKey, request })

  onStep?.('Waiting for the other device to approve…')
  let response: string | null = null
  for (let i = 0; i < 150 && !response; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    const read = await control<PairingReadResult>(p.device, p.info, p.url, Op.pairingRead, { unregistered: true, beacon_key: p.beaconKey })
    response = read.response
  }
  if (!response) throw new RelayError('PAIRING_NOT_FOUND', 'The other device didn’t approve in time. Ask for a fresh code and start again.')

  onStep?.('Opening the sealed account…')
  const prov = await core<{ root_seed: string; account_id: string; username: string; epoch: number }>('pairing_response_read', {
    identity: p.device,
    response,
    signing_spki: p.account.signing_spki,
    account_id: p.account.account_id,
  })
  if (prov.account_id !== p.account.account_id) throw new Error('The account in the sealed response does not match the one shown. Nothing was changed.')
  const id = await core<Identity>('device_identity_seeded', {
    root_seed: prov.root_seed,
    sign_seed: p.device.sign_seed,
    enc_seed: p.device.enc_seed,
    device_id: p.device.device_id,
  })
  app.vault.identity = id
  await persist()

  onStep?.('Registering this device…')
  const prekeys = await makePrekeys(id, PREKEY_TARGET)
  // §7.1: a fresh device is last-resort-reachable from its first publish,
  // on relays that advertise it (capability 2, §2.3).
  await addFlagged(prekeys, id, p.info)
  const addDevice = async (epoch: number) => {
    const { manifest } = await core<{ manifest: string }>('manifest_at', { identity: id, epoch, now: now() })
    await control(id, p.info, p.url, Op.deviceAdd, { manifest, prekeys: prekeys.records })
  }
  try {
    await addDevice(prov.epoch + 1)
  } catch (e) {
    // Another device may have added itself first, moving the epoch.
    if (!(e instanceof RelayError && e.status === 'AUTHORIZATION_FAILED')) throw e
    const b = await control<{ manifest: string }>(id, p.info, p.url, Op.lookup, { address: `${prov.username}@${p.host}` })
    const info = await core<{ epoch: number }>('manifest_info', { manifest: b.manifest })
    await addDevice(info.epoch + 1)
  }

  const relay: Relay = {
    id: p.info.server_id,
    url: p.url,
    host: p.host,
    info: p.info,
    trustedAt: now(),
    rejected: 0,
    account: { username: prov.username, prekeys: prekeys.keep, createdAt: now(), manifest: '' },
  }
  app.vault.relays.push(relay)
  app.selectedRelay = relay.id
  await persist()
  onStep?.('Done')
  void syncRelay(relay)
  return relay
}

// ---------------------------------------------------------------------------
// Web-push wake-ups (§20): the relay pings the browser when mail is
// waiting. Pushes carry no content — the worker shows at most "new mail"
// and the page fetches and decrypts as usual, so the push provider learns
// nothing but the fact of a wake-up.
// ---------------------------------------------------------------------------

export type PushState = 'unsupported' | 'denied' | 'off' | 'on'

function pushSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function pushState(relayId: string): Promise<PushState> {
  const relay = relayById(relayId)
  if (!relay?.account || !pushSupported() || !relay.info.vapid_public_key) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  if (relay.pushOff) return 'off'
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = reg ? await reg.pushManager.getSubscription() : null
  return sub ? 'on' : 'off'
}

function vapidKeyBytes(b64url: string): BufferSource {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4)
  const raw = atob(b64)
  const out = new ArrayBuffer(raw.length)
  const view = new Uint8Array(out)
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i)
  return view
}

/** Asks the browser for a push subscription and hands it to the relay. The
 * subscription belongs to this browser, so every relay the user holds an
 * account on can share it. */
export async function pushEnable(relayId: string) {
  const relay = relayById(relayId)
  if (!relay?.account) throw new Error('No account on this relay.')
  if (!pushSupported() || !relay.info.vapid_public_key) throw new Error('This browser does not support push notifications.')
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications stay off unless you allow them.')
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(relay.info.vapid_public_key) }))
  await control(await identity(), relay.info, relay.url, Op.pushRegister, { subscription: JSON.stringify(sub) })
  relay.pushOff = false
  pushEnsured.add(relay.id)
  await persist()
}

const pushEnsured = new Set<string>()

function sameKey(a: ArrayBuffer | null, b: BufferSource): boolean {
  if (!a) return false
  const x = new Uint8Array(a)
  const y = b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array((b as ArrayBufferView).buffer)
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/** Keeps an enabled push subscription working without the user: once per
 * session and relay it re-registers the browser's subscription with the
 * relay (an account re-created on the relay, or a relay whose push key
 * changed, silently loses it otherwise), and re-subscribes when the relay's
 * VAPID key no longer matches the one the subscription was made with. Never
 * prompts, and never touches a relay the user switched off. */
async function ensurePush(relay: Relay, id: Identity): Promise<void> {
  if (pushEnsured.has(relay.id) || relay.pushOff || !relay.account) return
  if (!pushSupported() || !relay.info.vapid_public_key || Notification.permission !== 'granted') return
  const reg = await navigator.serviceWorker.getRegistration()
  let sub = reg ? await reg.pushManager.getSubscription() : null
  if (!reg || !sub) return // never enabled here: stays off until the user turns it on
  const key = vapidKeyBytes(relay.info.vapid_public_key)
  if (!sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe()
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  }
  await control(id, relay.info, relay.url, Op.pushRegister, { subscription: JSON.stringify(sub) })
  pushEnsured.add(relay.id)
}

/** A letter arrived while the page is hidden: raise a content-free system
 * notification straight from the page. The relay's push wake-up (§20) shows
 * the same tag when it fires, so the two collapse into one. */
function notifyArrival(name: string): void {
  if (!document.hidden || !pushSupported() || Notification.permission !== 'granted') return
  void navigator.serviceWorker.ready
    .then((reg) =>
      reg.showNotification(name || 'Stillpost', {
        body: 'New letter',
        tag: 'stillpost-mail',
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: { url: '/' },
      }),
    )
    .catch(() => {})
}

/** Stops this relay from pinging this device. The browser subscription
 * itself stays: other relays may still share it. */
export async function pushDisable(relayId: string) {
  const relay = relayById(relayId)
  if (!relay?.account) return
  await control(await identity(), relay.info, relay.url, Op.pushRegister, {})
  relay.pushOff = true
  await persist()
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
  devices: { device_id: string; signing_spki: string; encryption_spki: string; prekey_id: string | null; prekey_spki: string | null; manifest?: string | null; last_resort?: boolean }[]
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
      // Each device is vouched for by its own root-signed manifest (§5.7).
      // The account-level manifest moves forward every time a device is
      // added, so verifying against it would silently drop every other
      // device the moment a second one pairs.
      const facts = await core<{ device_id: string }>('verify_contact', { root_spki: b.root_spki, manifest: d.manifest ?? b.manifest, signing_spki: d.signing_spki, now: now() })
      if (facts.device_id === d.device_id) verified.push(d)
    } catch {
    }
  }
  if (verified.length === 0) throw new RelayError('UNTRUSTED_CONTACT', 'None of this account’s devices could be verified.')
  return { ...b, devices: verified }
}

/** Read-only reachability diagnostics for one address on one relay (§
 * the Mac probe, browser edition): what the directory advertises, which
 * devices survive manifest verification, whether THIS browser's core can
 * parse and seal to each device's prekey, and this device's own pool
 * level. Nothing is submitted; no account state changes. */
export async function runDiagnostics(relayId: string, address: string): Promise<string> {
  const relay = relayById(relayId)
  if (!relay?.account) return 'No account on that relay.'
  const id = await identity()
  const lines: string[] = []
  const user = address.trim().toLowerCase().split('@')[0] || relay.account.username
  let raw: Bundle | null = null
  try {
    raw = await control<Bundle>(id, relay.info, relay.url, Op.lookup, { address: `${user}@${relay.host}` })
  } catch (e) {
    return `lookup failed: ${e}`
  }
  lines.push(`account ${String(raw.account_id).slice(0, 12)}…, ${raw.devices.length} device(s) in the directory`)
  for (const d of raw.devices) {
    const did = String(d.device_id).slice(0, 8)
    const mine = d.device_id === id.device_id ? ' (this device)' : ''
    if (!d.prekey_spki) {
      lines.push(`  ${did}… no prekey advertised${mine}`)
      continue
    }
    let trust = 'verifies'
    try {
      const facts = await core<{ device_id: string }>('verify_contact', { root_spki: raw.root_spki, manifest: d.manifest ?? raw.manifest, signing_spki: d.signing_spki, now: now() })
      if (facts.device_id !== d.device_id) trust = 'MANIFEST NAMES ANOTHER DEVICE'
    } catch (e) {
      trust = `MANIFEST FAILS (${e})`
    }
    let parse = 'parses'
    try {
      await core('fingerprint', { spki: d.prekey_spki })
    } catch (e) {
      parse = `UNPARSEABLE (${e})`
    }
    let seal = 'seals'
    try {
      await core('seal_text', {
        identity: id,
        to: { account_id: raw.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id, last_resort: !!d.last_resort },
        text: 'diagnostics',
        now: now(),
        ttl: 60,
        message_id: await core<string>('new_message_id', {}),
      })
    } catch (e) {
      seal = `SEAL FAILED (${e})`
    }
    lines.push(`  ${did}… ${trust}, prekey ${parse}, ${seal}${mine}`)
  }
  try {
    const res = await control<{ prekeys_left?: number }>(id, relay.info, relay.url, Op.fetch, { max: 1 })
    lines.push(`this device prekeys_left: ${res.prekeys_left ?? 'not reported'}`)
  } catch (e) {
    lines.push(`fetch failed: ${e}`)
  }
  return lines.join('\n')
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
  } catch (e) {
    return // unverifiable profiles are ignored, never shown
  }
  c.profiles ??= {}
  const prev = c.profiles[relay.id]
  if (prev && prev.sequence >= p.sequence) return
  const { avatar, ...text } = p.records as Record<string, string> & { avatar?: AvatarRef }
  const view: ProfileView = { sequence: p.sequence, issuedAt: p.issued_at, text, avatar }
  if (avatar && prev?.avatar?.digest === avatar.digest) view.avatarUrl = prev.avatarUrl
  c.profiles[relay.id] = view
  // The preferred relay (§15.1), when the signed profile carries one.
  const primary = (p.records as Record<string, string>)['relay.primary']
  if (typeof primary === 'string') {
    // §9: split on the first @; a malformed value is ignored — the
    // designation is advisory (§9.2), never an error.
    const at = primary.indexOf('@')
    if (at === 97 && /^[0-9a-fA-F]{96}$/.test(primary.slice(0, at)) && primary.length > 97) {
      c.primaryRelay = { serverId: primary.slice(0, at).toLowerCase(), host: primary.slice(at + 1) }
    }
  }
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
  // The preferred relay uses the signed profile (§15.1) — published on
  // this account's primary relay only, so a mirror never claims to be
  // what it is not. Advisory: readers may still reach us on any relay
  // they share with us.
  if (app.vault.relays[0]?.id === relay.id && relay.account) {
    records['relay.primary'] = `${relay.id}@${relay.host}`
  }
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
  const me = app.vault.identity!
  if (user.toLowerCase() === relay.account!.username.toLowerCase() || clean.toLowerCase() === `${relay.account!.username.toLowerCase()}@${relay.host.toLowerCase()}`) {
    // Note-to-self: your own account, sealed with your own keys. Nothing to
    // verify — the contact is you, so it is verified by definition.
    const contact = upsertContact(relay, me.account_id, me.root_spki, relay.account!.username)
    contact.self = true
    contact.verifiedAt ??= now()
    const conv = conversationFor(relay.id, me.account_id)
    app.selectedRelay = relay.id
    app.selectedConversation = conv.id
    await persist()
    return conv.id
  }
  const b = await lookup(relay, clean)
  if (b.account_id === me.account_id) {
    // The directory says this address is you even though the username
    // differs — still you.
    const contact = upsertContact(relay, me.account_id, me.root_spki, user)
    contact.self = true
    contact.verifiedAt ??= now()
    const conv = conversationFor(relay.id, me.account_id)
    app.selectedRelay = relay.id
    app.selectedConversation = conv.id
    await persist()
    return conv.id
  }
  const contact = upsertContact(relay, b.account_id, b.root_spki, user)
  await ingestProfile(relay, contact, b.profile)
  const conv = conversationFor(relay.id, b.account_id)
  app.selectedRelay = relay.id
  app.selectedConversation = conv.id
  await persist()
  return conv.id
}

/** Removes one conversation locally. The contact and any letters still on
 * the relay stay; this only clears this device's view. */
export async function deleteConversation(convId: string) {
  const conv = app.vault.conversations[convId]
  if (!conv) return
  delete app.vault.conversations[convId]
  if (app.selectedConversation === convId) app.selectedConversation = null
  await persist()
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
  const tail = c?.messages[c.messages.length - 1]
  const advanced = !!(c && tail && tail.at > (c.readUntil ?? 0))
  if (c && tail) c.readUntil = Math.max(c.readUntil ?? 0, tail.at)
  if (c && (c.unread || advanced)) {
    c.unread = 0
    void persist()
    const relay = relayById(c.relayId)
    const last = c.messages[c.messages.length - 1]
    if (relay?.account && last) void mirror(relay, { kind: 'read', conv: c.contactId, at: last.at })
  }
  if (c) {
    // A note to self is read the moment it is on screen: the author is the
    // reader. No wire receipt exists for that - mark it locally, and the
    // mirror above carries the read state to the account's other devices.
    const contact = app.vault.contacts[c.contactId]
    if (contact?.self && c.messages.some((m) => m.from === 'me' && !m.readAt && m.state === 'sent')) {
      const at = now()
      for (const m of c.messages) if (m.from === 'me' && !m.readAt && m.state === 'sent') m.readAt = at
      void persist()
    }
    void sendReadReceipt(c)
  }
}

/** The highest message id this device has shown the user for a
 * conversation, per peer — so a receipt is sent once, not per open. */
const readReceipts = new Map<string, string>()
const readReceiptInFlight = new Set<string>()

/** Tells the peer, with a signed letter they can verify, how far this
 * device has read. One-to-one only: group receipts need per-sender
 * tracking and wait for a reviewed design. */
async function sendReadReceipt(c: Conversation) {
  const relay = relayById(c.relayId)
  const contact = app.vault.contacts[c.contactId]
  if (!relay?.account || !contact || contact.self || c.messages.length === 0) return
  const last = c.messages[c.messages.length - 1]
  if (last.from !== 'them' && last.from !== 'event') return
  const prior = readReceipts.get(c.id)
  if (prior === last.id) return
  if (readReceiptInFlight.has(c.id)) return
  readReceiptInFlight.add(c.id)
  try {
    // Deterministic CBOR: {0: bstr(n) up-to message id}.
    const idBytes = fromHex(last.id)
    const raw = new Uint8Array(4 + idBytes.length)
    raw[0] = 0xa1 // map(1)
    raw[1] = 0x00 // key 0
    raw[2] = 0x58 // bstr, one-byte length
    raw[3] = idBytes.length
    raw.set(idBytes, 4)
    await signalTo(relay, contact, CT_READ, toHex(raw), MESSAGE_TTL)
    readReceipts.set(c.id, last.id)
  } catch {
    // Receipts are advisory: a failed one is retried on the next open.
  } finally {
    readReceiptInFlight.delete(c.id)
  }
}

/** Sends an ephemeral one-to-one signal — typing notice or read receipt —
 * sealed to every active device of the contact. Never stored, never
 * mirrored, never retried: the next event supersedes it. */
/** True when the core can parse this prekey's SPKI. A prekey that fails
 * to parse cannot receive anything, and sealing to it fails the whole
 * letter ("der: truncated header") — skip such devices everywhere. */
async function prekeyParseable(spki: string | null | undefined): Promise<boolean> {
  if (!spki) return false
  try {
    await core('fingerprint', { spki })
    return true
  } catch {
    return false
  }
}

async function signalTo(relay: Relay, contact: Contact, contentType: number, bodyHex: string, ttl: number) {
  await revisionTo(relay, contact, contentType, bodyHex, ttl, false)
}

/** Seals a revision letter (edit, retract — and the ephemeral signals,
 * which are just revisions with no memory) to the contact's devices and,
 * for durable revisions, to this account's other devices so every screen
 * converges. Revisions are idempotent by target, so a redelivered copy
 * applies to nothing. */
async function revisionTo(relay: Relay, contact: Contact, contentType: number, bodyHex: string, ttl: number, includeSiblings: boolean) {
  const id = await identity()
  const username = contact.addresses[relay.id]
  const b = await lookup(relay, `${username}@${relay.host}`)
  if (b.account_id !== contact.accountId) return
  const convId = await core<string>('conversation_id', { a: myAccount(), b: contact.accountId })
  const targets: { account_id: string; device_id: string; prekey_spki: string; server_id: string }[] = []
  for (const d of b.devices) {
    if (await prekeyParseable(d.prekey_spki) && d.prekey_spki) {
      targets.push({ account_id: b.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id })
    }
  }
  if (includeSiblings) {
    for (const d of await siblings(relay, id)) {
      if (await prekeyParseable(d.prekey_spki) && d.prekey_spki) targets.push({ account_id: id.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id })
    }
  }
  const envelopes: string[] = []
  for (const to of targets) {
    const sealed = await core<{ envelope: string }>('seal_extension', {
      identity: id,
      to,
      content_type: contentType,
      conversation_id: convId,
      body: bodyHex,
      now: now(),
      ttl,
    })
    envelopes.push(sealed.envelope)
  }
  if (!envelopes.length) return
  const res = await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes })
  if (import.meta.env.DEV && res.results.some((r) => r.status_name !== 'OK')) {
    console.error('[stillpost] signal refused:', res.results.map((r) => r.status_name).join(','))
  }
}

/** Edits a sent letter: new text to everyone it reached, author-only by
 * construction — the receiver checks the editor against the letter. */
export async function sendEdit(convId: string, messageId: string, text: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  const target = conv?.messages.find((m) => m.id === messageId)
  if (!conv || !relay?.account || !contact || !target || target.from !== 'me' || target.retracted) return
  const body = text.trim()
  if (!body) return
  // Deterministic CBOR: {0: bstr(16) id, 1: text}.
  const idBytes = fromHex(messageId)
  const tBytes = new TextEncoder().encode(body)
  const th = cborHeader(3, tBytes.length)
  const raw = new Uint8Array(4 + idBytes.length + 1 + th.length + tBytes.length)
  let o = 0
  raw[o++] = 0xa2; raw[o++] = 0x00; raw[o++] = 0x58; raw[o++] = idBytes.length
  raw.set(idBytes, o); o += idBytes.length
  raw[o++] = 0x01
  raw.set(th, o); o += th.length
  raw.set(tBytes, o)
  target.text = body
  target.editedAt = now()
  await persist()
  try {
    await revisionTo(relay, contact, CT_EDIT, toHex(raw), MESSAGE_TTL, true)
  } catch {
    // Advisory: the next edit or a fresh device sync converges the text.
  }
}

/** Withdraws a sent letter everywhere it was delivered. */
/** Removes a letter from this device only: nothing is sent, nobody else
 * is affected, and any attachment bytes stored here go with it. A reply
 * quoting it degrades to "No longer on this device". */
export async function deleteMessageLocally(convId: string, messageId: string) {
  const conv = app.vault.conversations[convId]
  const i = conv?.messages.findIndex((m) => m.id === messageId)
  if (!conv || i === undefined || i < 0) return
  const [m] = conv.messages.splice(i, 1)
  if (m.attachment) void deleteFile(m.attachment.manifest.file_id)
  await persist()
}

export async function sendRetract(convId: string, messageId: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  const target = conv?.messages.find((m) => m.id === messageId)
  if (!conv || !relay?.account || !contact || !target || target.from !== 'me' || target.retracted) return
  const idBytes = fromHex(messageId)
  const raw = new Uint8Array(4 + idBytes.length)
  raw[0] = 0xa1; raw[1] = 0x00; raw[2] = 0x58; raw[3] = idBytes.length
  raw.set(idBytes, 4)
  target.retracted = true
  target.text = ''
  await persist()
  // A withdrawn attachment is dead weight on this device too.
  if (target.attachment) void deleteFile(target.attachment.manifest.file_id)
  try {
    await revisionTo(relay, contact, CT_RETRACT, toHex(raw), MESSAGE_TTL, true)
  } catch {
    // Advisory: receivers that missed it keep the letter until it expires.
  }
}

/** Applies a peer's (or this account's other device's) edit or retraction
 * to a letter this device holds. The editor must be the letter's author:
 * my letters may only be revised by my own account, theirs by theirs. */
function applyRevision(relay: Relay, senderAccountId: string, msg: Opened) {
  if (!msg.body || msg.body.length < 8) return
  try {
    const raw = fromHex(msg.body)
    if (raw[0] !== 0xa1 && raw[0] !== 0xa2) return
    const readBstr = (o: number): { id: string; next: number } | null => {
      if (raw[o] !== 0x58) return null
      const n = raw[o + 1]
      if (o + 2 + n > raw.length) return null
      return { id: toHex(raw.slice(o + 2, o + 2 + n)), next: o + 2 + n }
    }
    if (raw[1] !== 0x00) return // key 0: target id
    const first = readBstr(2)
    if (!first) return
    // The revision body names no conversation, and a copy sealed to this
    // account's other devices arrives with our own account as the sender,
    // so look for the target by its globally unique id.
    let target: Message | undefined
    for (const conv of Object.values(app.vault.conversations)) {
      const t = conv.messages.find((m) => m.id === first.id)
      if (t) { target = t; break }
    }
    if (!target) return
    const mine = senderAccountId === myAccount()
    if ((target.from === 'me') !== mine) return // not the author
    if (msg.content_type === CT_RETRACT) {
      target.retracted = true
      target.text = ''
    } else {
      if (raw[first.next] !== 0x01) return // key 1: text (major 3)
      const tb = readText(raw, first.next + 1)
      if (!tb) return
      target.text = tb
      target.editedAt = now()
    }
    void persist()
  } catch {
    // Malformed revisions are ignored.
  }
}

/** One deterministic CBOR item header: <24 inline, 24 one-byte length,
 * 25 two-byte — the forms every client's parser reads. */
function cborHeader(major: number, length: number): number[] {
  const m = major << 5
  if (length < 24) return [m | length]
  if (length <= 0xff) return [m | 24, length]
  return [m | 25, length >> 8, length & 0xff]
}

function readText(raw: Uint8Array, o: number): string | null {
  const major = raw[o] >> 5
  if (major !== 3) return null
  const info = raw[o] & 0x1f
  let len = -1
  let start = o + 1
  if (info < 24) len = info
  else if (info === 24 && raw[o + 1] < 24) { len = raw[o + 1]; start = o + 2 }
  else if (info === 25) { len = (raw[o + 1] << 8) | raw[o + 2]; start = o + 3 }
  else if (info === 26) { len = raw[o + 1] * 0x1000000 + (raw[o + 2] << 16) + (raw[o + 3] << 8) + raw[o + 4]; start = o + 5 }
  if (len < 0 || start + len > raw.length) return null
  return new TextDecoder().decode(raw.slice(start, start + len))
}

/** Copies a letter into another conversation and sends it fresh. */
export async function forwardMessage(fromConvId: string, messageId: string, toConvId: string) {
  const from = app.vault.conversations[fromConvId]
  const m = from?.messages.find((x) => x.id === messageId)
  const to = app.vault.conversations[toConvId]
  if (!m || !to || toConvId === fromConvId || m.retracted) return
  const copy: Message = {
    id: `local-${crypto.randomUUID()}`,
    from: 'me',
    sender: myAccount(),
    text: m.text,
    at: now(),
    state: 'sending',
    attachment: m.attachment ? { ...m.attachment, status: 'uploading', progress: 0, uploaded: {} } : undefined,
  }
  to.messages.push(copy)
  to.updatedAt = copy.at
  await persist()
  if (to.groupId) await sendGroup(toConvId, copy.text, copy)
  else {
    const relay = relayById(to.relayId)
    const contact = app.vault.contacts[to.contactId]
    if (relay && contact) await deliver(relay, contact, copy)
  }
}

const REACTION_PICKS = ['👍', '❤️', '😂', '😮', '😢']
export const reactionPicks = REACTION_PICKS

/** Shares a sticker/emoji pack with a 1:1 peer as one content-type-11
 * letter, and records the share in the conversation. The pack's images
 * must already sit on the conversation's relay (uploadPack does that). */
export async function sharePackTo(convId: string, packId: string) {
  const conv = app.vault.conversations[convId]
  const pack = app.vault.packs.find((p) => p.id === packId)
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  if (!conv || !pack || !relay?.account || !contact || conv.groupId) return
  // packs.svelte is statically imported everywhere else; use the static
  // bindings instead of a pointless dynamic import.
  try {
    await uploadPack(await identity(), relay, pack)
  } catch {
    /* sharing still tries: items already up may suffice */
  }
  const body = await encodePackBody(pack)
  await revisionTo(relay, contact, CT_PACK, body, MESSAGE_TTL, true)
  conv.messages.push({
    id: `local-${crypto.randomUUID()}`,
    from: 'me',
    sender: myAccount(),
    text: '',
    at: now(),
    state: 'sent',
    packShare: { name: pack.name, count: pack.items.length },
  })
  conv.updatedAt = now()
  await persist()
}

/** Applies a received pack: imports it and records the share. */
async function applyPack(relay: Relay, senderAccountId: string, msg: Opened) {

  const decoded = msg.body ? await decodePackBody(msg.body) : null
  if (!decoded) return
  const pack = importPack(decoded)
  const contact = app.vault.contacts[senderAccountId]
  const conv = contact ? conversationFor(relay.id, contact.accountId) : null
  if (conv && !conv.messages.some((m) => m.id === msg.message_id)) {
    conv.messages.push({
      id: msg.message_id,
      from: senderAccountId === myAccount() ? 'me' : 'them',
      sender: senderAccountId,
      text: '',
      at: msg.created_at,
      state: 'sent',
      packShare: { name: pack.name, count: pack.items.length },
    })
    conv.messages.sort((a, b) => a.at - b.at)
    conv.updatedAt = Math.max(conv.updatedAt, msg.created_at)
  }
  await persist()
}

/** Sends a sticker from a pack: an ordinary attachment letter whose
 * manifest carries `sticker: true`, so old clients show a plain image. */
export async function sendSticker(convId: string, packId: string, itemName: string) {
  const conv = app.vault.conversations[convId]
  const pack = app.vault.packs.find((p) => p.id === packId)
  const item = pack?.items.find((i) => i.name === itemName)
  if (!conv || !item) return
  const id = await identity()

  // Make sure the ciphertext sits on every relay this conversation uses.
  const targetRelays = conv.groupId
    ? Object.values(app.vault.groups[conv.groupId]?.state.members ?? {}).map((mem) => mem.server_id).filter((sid, i, a) => a.indexOf(sid) === i)
    : [conv.relayId]
  for (const sid of targetRelays) {
    const relay = app.vault.relays.find((r) => r.id === sid && r.account)
    if (!relay || item.locations.some((l) => l.server_id === sid)) continue
    try {
      const blob = await itemBytes(id, app.vault.relays.filter((r) => r.account), item)
      const a: AttachmentRef = { manifest: item.manifest, locations: item.locations, kind: 'image', status: 'ready' }
      // attachments is statically imported by half the app; use the binding.
      const upload = att.upload
      await upload(id, relay, a, () => {}, 365 * 86400)
      item.locations = a.locations
    } catch {
      /* the send below reports what actually failed */
    }
  }
  const m: Message = {
    id: `local-${crypto.randomUUID()}`,
    from: 'me',
    sender: myAccount(),
    text: '',
    at: now(),
    state: 'sending',
    attachment: { manifest: item.manifest, locations: [...item.locations], kind: 'image', status: 'ready' },
  }
  conv.messages.push(m)
  conv.updatedAt = m.at
  await persist()
  if (conv.groupId) await sendGroup(convId, '', m)
  else {
    const relay = relayById(conv.relayId)
    const contact = app.vault.contacts[conv.contactId]
    if (relay && contact) await deliver(relay, contact, m)
  }
}

/** Toggles this account's reaction on a letter and tells everyone the
 * letter reached. Anyone may react; a removal only removes one's own. */
export async function toggleReaction(convId: string, messageId: string, emoji: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  const target = conv?.messages.find((m) => m.id === messageId)
  if (!conv || !relay?.account || !contact || !target || target.retracted) return
  const me = myAccount()
  const had = target.reactions?.[emoji]?.includes(me) ?? false
  const op = had ? 2 : 1
  applyReactionLocal(target, emoji, me, op)
  await persist()
  // Deterministic CBOR: {0: bstr(16) id, 1: text emoji, 2: uint op}.
  const idBytes = fromHex(messageId)
  const eBytes = new TextEncoder().encode(emoji)
  const eh = cborHeader(3, eBytes.length)
  const raw = new Uint8Array(4 + idBytes.length + 1 + eh.length + eBytes.length + 2)
  let o = 0
  raw[o++] = 0xa2; raw[o++] = 0x00; raw[o++] = 0x58; raw[o++] = idBytes.length
  raw.set(idBytes, o); o += idBytes.length
  raw[o++] = 0x01
  raw.set(eh, o); o += eh.length
  raw.set(eBytes, o); o += eBytes.length
  raw[o++] = 0x02
  raw[o++] = op
  try {
    await revisionTo(relay, contact, CT_REACTION, toHex(raw), MESSAGE_TTL, true)
  } catch {
    // Advisory: the reaction lives on this device; the next toggle re-syncs.
  }
}

function applyReactionLocal(target: Message, emoji: string, accountId: string, op: number) {
  target.reactions ??= {}
  const list = target.reactions[emoji] ?? []
  const without = list.filter((a) => a !== accountId)
  target.reactions[emoji] = op === 1 ? [...without, accountId] : without
  if (target.reactions[emoji].length === 0) delete target.reactions[emoji]
}

/** Applies a peer's reaction. The removal path is self-authorising: it
 * only ever removes entries that name the sender. */
function applyReaction(senderAccountId: string, msg: Opened) {
  if (!msg.body || msg.body.length < 8) return
  try {
    const raw = fromHex(msg.body)
    if (raw[0] !== 0xa2 || raw[1] !== 0x00) return
    if (raw[2] !== 0x58) return
    const n = raw[3]
    if (4 + n > raw.length) return
    const targetId = toHex(raw.slice(4, 4 + n))
    let o = 4 + n
    if (raw[o] !== 0x01) return // key 1: emoji
    o++
    const emoji = readText(raw, o)
    if (!emoji) return
    const info = raw[o] & 0x1f
    const hLen = info < 24 ? 1 : info === 24 ? 2 : info === 25 ? 3 : 5
    const cLen = info < 24 ? info : raw[o + 1]
    o += hLen + cLen
    if (raw[o] !== 0x02) return // key 2: op
    const op = raw[o + 1]
    if (op !== 1 && op !== 2) return
    let target: Message | undefined
    for (const conv of Object.values(app.vault.conversations)) {
      const t = conv.messages.find((m) => m.id === targetId)
      if (t) { target = t; break }
    }
    if (!target || target.retracted) return
    applyReactionLocal(target, emoji, senderAccountId, op)
    void persist()
  } catch {
    // Malformed reactions are ignored.
  }
}

const lastTypingSent = new Map<string, number>()

/** Called from the composer as the user types. Rate-limited: one notice
 * every few seconds while the keystrokes keep coming. */
export function sendTyping(convId: string) {
  const c = app.vault.conversations[convId]
  const relay = relayById(c?.relayId)
  const contact = c ? app.vault.contacts[c.contactId] : undefined
  if (!relay?.account || !contact || contact.self) return
  const t = now()
  if (t - (lastTypingSent.get(convId) ?? 0) < 2.5) return // seconds, not ms
  lastTypingSent.set(convId, t)
  // Deterministic CBOR: the empty map.
  void signalTo(relay, contact, CT_TYPING, 'a0', 30).catch((e) => console.error('[stillpost] typing notice failed', e))
}

export function isTyping(contactId: string): boolean {
  return (app.vault.contacts[contactId]?.typingUntil ?? 0) > now()
}

function noteTyping(contactId: string) {
  const c = app.vault.contacts[contactId]
  if (c) c.typingUntil = now() + 6
}

/** Applies a peer's read receipt: every letter of mine up to and
 * including the acknowledged id counts as read. Advisory — an unknown id
 * is ignored, never an error. */
function applyReadReceipt(relay: Relay, contact: Contact, msg: Opened) {
  if (!msg.body || msg.body.length < 8) return
  try {
    // {0: bstr(n) up-to id}: 0xa1 0x00 0x58 <n> <n octets>.
    const raw = fromHex(msg.body)
    if (raw[0] !== 0xa1 || raw[1] !== 0x00 || raw[2] !== 0x58 || raw.length < 5) return
    const n = raw[3]
    if (n === 0 || 4 + n > raw.length) return
    const upTo = toHex(raw.slice(4, 4 + n))
    const conv = app.vault.conversations[`${relay.id}:${contact.accountId}`]
    if (!conv) return
    const idx = conv.messages.findIndex((m) => m.id === upTo)
    if (idx < 0) return
    const at = now()
    let changed = false
    for (let i = 0; i <= idx; i++) {
      const m = conv.messages[i]
      if (m.from === 'me' && !m.readAt) {
        m.readAt = at
        changed = true
      }
    }
    if (changed) void persist()
  } catch {
    // Malformed receipts are ignored.
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export async function send(convId: string, text: string, replyTo?: string) {
  const conv = app.vault.conversations[convId]
  const relay = relayById(conv?.relayId ?? null)
  const contact = conv && app.vault.contacts[conv.contactId]
  if (!conv || !relay?.account || !contact) return
  const body = text.trim()
  if (!body) return
  const msg: Message = { id: `local-${crypto.randomUUID()}`, from: 'me', text: body, at: now(), state: 'sending', replyTo }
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

/** §2.2 descriptor refresh: the descriptor is a living document. Re-fetch
 * each trusted relay's descriptor at most every six hours. A changed
 * server id is a broken pin — the relay is refused outright (the pane's
 * own promise: "if it ever presents a different key, Stillpost refuses
 * the address"); a match adopts the advisory fields (capabilities,
 * profile policy, VAPID key) so panes and capability checks reflect
 * reality. */
export async function refreshDescriptor(relay: Relay, force = false) {
  const last = relay.descriptorCheckedAt ?? 0
  // A stored descriptor with no capabilities field predates the SPT/1.1
  // capability framework (§2), so its timestamp cannot be trusted: earlier
  // builds never fetched a new one and still moved the clock. Heal it now
  // instead of leaving the Relay pane without the SPT/1.1 badge group.
  const stale = relay.info.capabilities === undefined
  if (!force && !stale && now() - last < 6 * 3600) return
  try {
    const found = await fetchDescriptor(relay.url)
    if (found.server_id !== relay.id) {
      relay.brokenPin = `This relay presented a different identity than the one you trusted. Stillpost refuses the address until you remove and re-add it.`
      return
    }
    relay.info = found
    relay.descriptorCheckedAt = now()
    // Persist so the six-hour cadence survives a reload and the relay pane
    // keeps the advertised capabilities (the SPT/1.1 badge group).
    await persist()
  } catch {
    /* unreachable this once; the next cadence retries */
  }
}

async function deliver(relay: Relay, contact: Contact, m: Message) {
  if (relay.brokenPin) throw new Error(relay.brokenPin)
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
    // The sender's own device already holds the letter; sealing to it would
    // only burn a prekey and queue a duplicate. A note-to-self on a single
    // device therefore has nobody left to seal to — that is success, not
    // failure: the letter lives here, and the mirror below syncs it out.
    // But other devices WITHOUT fresh prekeys are not that case: they
    // replenish prekeys the moment they sync, so keep the letter retrying
    // instead of silently "succeeding" and dropping it on the floor.
    const selfSend = b.account_id === id.account_id
    const others = b.devices.filter((d) => d.device_id !== id.device_id)
    // A prekey the core cannot parse cannot receive anything; sealing to
    // it would fail the whole letter (the "der: truncated header"
    // devices left behind by re-join churn). Skip them like empty ones.
    const parseable = await Promise.all(
      others.map(async (d) => {
        if (!d.prekey_spki) return false
        try {
          await core('fingerprint', { spki: d.prekey_spki })
          return true
        } catch {
          return false
        }
      }),
    )
    const ready = others.filter((_, i) => parseable[i])
    if (ready.length === 0 && !(selfSend && others.length === 0)) {
      throw new RelayError(
        'PREKEYS_EXHAUSTED',
        selfSend
          ? "Your other device hasn't synced recently enough to hold fresh keys. Open Stillpost on it; this letter delivers then."
          : 'The recipient has no fresh keys right now. Nothing was sent; try again after they come online.',
      )
    }
    if (m.attachment) await uploadFor(id, relay, m.attachment)
    // One letter, one ID: every per-device seal reuses it, so all copies —
    // direct and mirrored — dedupe against each other.
    if (m.id.startsWith('local-')) m.id = await core<string>('new_message_id', {})
    const envelopes: string[] = []
    for (const d of ready) {
      const to = { account_id: b.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id, last_resort: !!d.last_resort }
      const sealed = m.attachment
        ? await core<{ envelope: string; message_id: string }>('seal_attachment', {
            identity: id,
            to,
            manifest: m.attachment.manifest,
            locations: m.attachment.locations.filter((l) => l.server_id === relay.id),
            caption: m.text,
            now: now(),
            ttl: MESSAGE_TTL,
            message_id: m.id,
          })
        : await core<{ envelope: string; message_id: string }>('seal_text', {
        identity: id,
        to,
        text: m.text,
        reply_to: m.replyTo,
        now: now(),
        ttl: MESSAGE_TTL,
        message_id: m.id,
      })
      envelopes.push(sealed.envelope)
    }
    const res = envelopes.length
      ? await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes })
      : { results: [] }
    // SPT/1.1 §7.3: disclose the degraded channel when this letter went to
    // a device through its flagged last-resort prekey.
    if (ready.some((d) => d.last_resort)) m.degraded = true
    const failed = res.results.filter((r) => r.status_name !== 'OK')
    if (res.results.length && failed.length === res.results.length) throw new RelayError(failed[0].status_name, `The relay refused the letter (${failed[0].status_name}).`)
    m.state = 'sent'
    m.detail = undefined
    m.nextTry = undefined
    // The author is the first reader: a note to self shows its double tick
    // immediately, on this device and (via the mirror) on the others.
    if (selfSend) m.readAt = now()
    if (m.attachment) m.attachment.status = 'sent'
    mirrorMessage(relay, contact.accountId, m, { root: contact.rootSpki, username })
  } catch (e) {
    scheduleRetry(m, e)
    // A prekey shortage is also a mirror: our own directory entry may be
    // the stale one. Check it now instead of waiting for the next tick.
    if (e instanceof RelayError && e.status === 'PREKEYS_EXHAUSTED') {
      try { void reconcilePrekeys(relay, await identity(), true) } catch { /* next sync retries */ }
    }
  }
  await persist()
}


// ---------------------------------------------------------------------------
// Groups (extension 1, specification §32.1)
// ---------------------------------------------------------------------------

const CT_GROUP_STATE = 64
const CT_SENDER_KEY = 65
/** Typing notice (§15.9 spirit): ephemeral, never stored, short-lived. */
const CT_TYPING = 6
/** Read receipt: the highest message id the sender has seen. */
const CT_READ = 7
/** Edit: {0: message id, 1: text}. Author only. */
const CT_EDIT = 8
/** Retract: {0: message id}. Author only. */
const CT_RETRACT = 9
/** Reaction: {0: message id, 1: emoji, 2: op (1 add, 2 remove)}. */
const CT_REACTION = 10
/** Pack share: {0: name, 1: items}. Adds a whole sticker/emoji collection. */
const CT_PACK = 11
const ROTATE_AFTER_MESSAGES = 1000
const ROTATE_AFTER_SEC = 7 * 86400
const HELD_TTL_SEC = 7 * 86400

export const groupConvId = (groupId: string) => `group:${groupId}`
const myAccount = () => app.vault.identity?.account_id ?? ''
export { myAccount }

export function isAdmin(g: Group, account = myAccount()): boolean {
  return g.state.members.some((m) => m.account_id === account && m.role === 1)
}

/** Display name for a group member: nickname, published name, or address. */
export function memberName(m: GroupMember | undefined, fallbackAccount?: string): string {
  if (!m) {
    // Former members keep their name on past letters.
    const c = fallbackAccount ? app.vault.contacts[fallbackAccount] : undefined
    if (c) return contactName(c)
    return fallbackAccount ? fallbackAccount.slice(0, 10) : 'Someone'
  }
  if (m.account_id === myAccount()) return 'You'
  const c = app.vault.contacts[m.account_id]
  if (c) return contactName(c, m.server_id)
  return shortAddress(`${m.username}@${m.host}`)
}

/** Members this device cannot reach: their relay holds no account of ours
 * (relay-local delivery, §19.2). */
export function unreachable(g: Group): GroupMember[] {
  return g.state.members.filter((m) => m.account_id !== myAccount() && !relayById(m.server_id)?.account)
}

function groupEvent(g: Group, text: string, at = now()) {
  const conv = app.vault.conversations[groupConvId(g.id)]
  if (!conv) return
  conv.messages.push({ id: `event-${crypto.randomUUID()}`, from: 'event', text, at, state: 'received' })
  conv.updatedAt = Math.max(conv.updatedAt, at)
}

/** Sends pairwise extension content (64/65) to every verified device of a
 * member, on the relay the member is addressed on. Returns false when the
 * member can't be reached from here. */
async function sendPairwise(g: Group, member: GroupMember, contentType: number, body: string): Promise<boolean> {
  const relay = relayById(member.server_id)
  if (!relay?.account) return false
  const id = await identity()
  const b = await lookup(relay, `${member.username}@${relay.host}`)
  if (b.account_id !== member.account_id) throw new RelayError('UNTRUSTED_CONTACT', `${member.username}@${relay.host} now belongs to a different account.`)
  const contact = upsertContact(relay, b.account_id, b.root_spki, member.username)
  void ingestProfile(relay, contact, b.profile)
  g.devices[member.account_id] = b.devices.map((d) => d.device_id)
  const envelopes: string[] = []
  for (const d of b.devices) {
    if (!(await prekeyParseable(d.prekey_spki)) || !d.prekey_spki) continue
    const sealed = await core<{ envelope: string }>('seal_extension', {
      identity: id,
      to: { account_id: b.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id, last_resort: !!d.last_resort },
      content_type: contentType,
      conversation_id: g.id,
      body,
      now: now(),
      ttl: MESSAGE_TTL,
    })
    envelopes.push(sealed.envelope)
  }
  if (envelopes.length === 0) return false
  const res = await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes })
  return res.results.some((r) => r.status_name === 'OK')
}

async function others(g: Group, fn: (m: GroupMember) => Promise<unknown>) {
  await Promise.allSettled(g.state.members.filter((m) => m.account_id !== myAccount()).map(fn))
}

/** Replaces this device's sending chain and hands it to every member. */
async function rotateChain(g: Group) {
  const chain = await core<SendingChain>('group_new_chain', { group_id: g.id, epoch: g.state.epoch })
  g.myChain = { ...chain, createdAt: now() }
  g.needsRotation = false
  await persist() // the key exists locally before anyone can use it
  const body = await core<string>('group_sender_key', { chain: g.myChain })
  await others(g, (m) => sendPairwise(g, m, CT_SENDER_KEY, body))
}

async function encodeState(st: Omit<GroupState, 'prev_hash'> & { prev_hash?: string | null }) {
  return core<{ payload: string; hash: string; state: GroupState }>('group_encode_state', { state: st })
}

/** Creates a group on a relay with the given member addresses. */
export async function createGroup(relayId: string, name: string, addresses: string[]): Promise<string> {
  const home = relayById(relayId)
  if (!home?.account) throw new Error('Create an account on this relay first.')
  const members: GroupMember[] = [{ account_id: myAccount(), server_id: home.id, host: home.host, username: home.account.username, role: 1 }]
  for (const raw of addresses) {
    const address = raw.includes('@') ? raw.trim() : `${raw.trim()}@${home.host}`
    const relay = relayForAddress(address)
    const user = address.slice(0, address.lastIndexOf('@'))
    const b = await lookup(relay, address)
    if (b.account_id === myAccount() || members.some((m) => m.account_id === b.account_id)) continue
    const c = upsertContact(relay, b.account_id, b.root_spki, user)
    await ingestProfile(relay, c, b.profile)
    members.push({ account_id: b.account_id, server_id: relay.id, host: relay.host, username: user, role: 0 })
  }
  if (members.length < 2) throw new Error('Add at least one other person.')
  const group_id = await core<string>('random_id', { len: 48 })
  const enc = await encodeState({ group_id, epoch: 0, name, members, created_at: now() })
  const g: Group = { id: group_id, relayId, state: enc.state, payload: enc.payload, hash: enc.hash, chains: {}, devices: {} }
  app.vault.groups[group_id] = g
  app.vault.conversations[groupConvId(group_id)] = { id: groupConvId(group_id), relayId, contactId: '', groupId: group_id, messages: [], unread: 0, updatedAt: now() }
  groupEvent(app.vault.groups[group_id], `You created “${enc.state.name}”.`)
  app.selectedRelay = relayId
  app.selectedConversation = groupConvId(group_id)
  await persist()
  const live = app.vault.groups[group_id]
  await others(live, (m) => sendPairwise(live, m, CT_GROUP_STATE, live.payload))
  await rotateChain(live)
  await persist()
  return groupConvId(group_id)
}

/** Admin: publishes the next state (§32.1.3) and applies it locally. */
async function commitState(g: Group, next: { name?: string; members?: GroupMember[] }) {
  if (!isAdmin(g)) throw new Error('Only group admins can change the group.')
  const before = g.state.members
  const enc = await encodeState({
    group_id: g.id,
    epoch: g.state.epoch + 1,
    prev_hash: g.hash,
    name: next.name ?? g.state.name,
    members: next.members ?? g.state.members,
    created_at: g.state.created_at,
  })
  g.parentPayload = g.payload
  g.payload = enc.payload
  g.hash = enc.hash
  g.state = enc.state
  const removed = before.filter((m) => !enc.state.members.some((n) => n.account_id === m.account_id))
  if (removed.length) {
    g.needsRotation = true
    for (const m of removed) for (const [cid, ch] of Object.entries(g.chains)) if (ch.owner_account === m.account_id) delete g.chains[cid]
  }
  await persist()
  // Everyone in the new state, and everyone removed, learns the change.
  await Promise.allSettled([...enc.state.members, ...removed].filter((m) => m.account_id !== myAccount()).map((m) => sendPairwise(g, m, CT_GROUP_STATE, enc.payload)))
  if (removed.length) await rotateChain(g)
  else if (g.myChain) {
    const body = await core<string>('group_sender_key', { chain: g.myChain })
    const added = enc.state.members.filter((m) => !before.some((b) => b.account_id === m.account_id))
    await Promise.allSettled(added.map((m) => sendPairwise(g, m, CT_SENDER_KEY, body)))
  }
  await persist()
}

export async function addToGroup(groupId: string, address: string) {
  const g = app.vault.groups[groupId]
  const home = relayById(g.relayId)!
  const full = address.includes('@') ? address.trim() : `${address.trim()}@${home.host}`
  const relay = relayForAddress(full)
  const user = full.slice(0, full.lastIndexOf('@'))
  const b = await lookup(relay, full)
  if (g.state.members.some((m) => m.account_id === b.account_id)) throw new Error('Already in the group.')
  const c = upsertContact(relay, b.account_id, b.root_spki, user)
  await ingestProfile(relay, c, b.profile)
  const member: GroupMember = { account_id: b.account_id, server_id: relay.id, host: relay.host, username: user, role: 0 }
  await commitState(g, { members: [...g.state.members, member] })
  groupEvent(g, `You added ${memberName(member)}.`)
  await persist()
}

export async function removeFromGroup(groupId: string, account: string) {
  const g = app.vault.groups[groupId]
  const m = g.state.members.find((x) => x.account_id === account)
  if (!m) return
  const name = memberName(m)
  await commitState(g, { members: g.state.members.filter((x) => x.account_id !== account) })
  groupEvent(g, `You removed ${name}. Everyone's keys were replaced, so they can't read anything new.`)
  await persist()
}

export async function setAdmin(groupId: string, account: string, admin: boolean) {
  const g = app.vault.groups[groupId]
  await commitState(g, { members: g.state.members.map((m) => (m.account_id === account ? { ...m, role: admin ? 1 : 0 } : m)) })
}

export async function renameGroup(groupId: string, name: string) {
  const g = app.vault.groups[groupId]
  if (name.trim() === g.state.name) return
  await commitState(g, { name: name.trim() })
  groupEvent(g, `You renamed the group “${g.state.name}”.`)
  await persist()
}

export async function deleteGroupLocally(groupId: string) {
  delete app.vault.groups[groupId]
  delete app.vault.conversations[groupConvId(groupId)]
  if (app.selectedConversation === groupConvId(groupId)) app.selectedConversation = null
  await persist()
}

/** Sends a group text: one encryption, one envelope per member device. */
export async function sendGroup(convId: string, text: string, existing?: Message) {
  const conv = app.vault.conversations[convId]
  const g = conv?.groupId ? app.vault.groups[conv.groupId] : undefined
  if (!conv || !g || g.removed) return
  const body = text.trim()
  if (!body && !existing?.attachment) return
  let m = existing
  if (!m) {
    conv.messages.push({ id: `local-${crypto.randomUUID()}`, from: 'me', sender: myAccount(), text: body, at: now(), state: 'sending' })
    conv.updatedAt = now()
    m = conv.messages[conv.messages.length - 1]
    await persist()
  }
  try {
    const id = await identity()
    const c = g.myChain
    if (!c || g.needsRotation || c.epoch > g.state.epoch || c.iteration >= ROTATE_AFTER_MESSAGES || now() - c.createdAt > ROTATE_AFTER_SEC) await rotateChain(g)
    // Recipient devices per member, grouped by the relay we reach them on.
    const byRelay = new Map<string, { account_id: string; device_id: string; server_id: string }[]>()
    const missed: string[] = []
    for (const mem of g.state.members) {
      if (mem.account_id === myAccount()) continue
      const relay = relayById(mem.server_id)
      if (!relay?.account) {
        missed.push(`${memberName(mem)} (add ${mem.host})`)
        continue
      }
      let devs = g.devices[mem.account_id]
      if (!devs?.length) {
        const b = await lookup(relay, `${mem.username}@${relay.host}`)
        devs = g.devices[mem.account_id] = b.devices.map((d) => d.device_id)
      }
      const list = byRelay.get(relay.id) ?? []
      for (const d of devs) list.push({ account_id: mem.account_id, device_id: d, server_id: relay.id })
      byRelay.set(relay.id, list)
    }
    const recipients = [...byRelay.values()].flat()
    if (recipients.length === 0) throw new RelayError('UNREACHABLE', missed.length ? `Nobody here is reachable: ${missed.join(', ')}.` : 'There is nobody else in this group.')
    if (m.attachment) for (const rid of byRelay.keys()) await uploadFor(id, relayById(rid)!, m.attachment)
    const sealed = await core<{ envelopes: { envelope: string; message_id: string; server_id: string }[]; chain: SendingChain }>('seal_group', {
      identity: id,
      chain: g.myChain,
      text: m.text,
      manifest: m.attachment?.manifest ?? null,
      locations: m.attachment?.locations.filter((l) => byRelay.has(l.server_id)) ?? [],
      recipients,
      now: now(),
      ttl: MESSAGE_TTL,
    })
    // Persist the advanced chain before anything leaves: no key is reused.
    g.myChain = { ...g.myChain!, ...sealed.chain }
    await persist()
    let ok = 0
    for (const [relayId] of byRelay) {
      const relay = relayById(relayId)!
      const envs = sealed.envelopes.filter((e) => e.server_id === relayId).map((e) => e.envelope)
      const res = await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes: envs })
      ok += res.results.filter((r) => r.status_name === 'OK').length
    }
    if (ok === 0) throw new RelayError('FAILED', 'No member’s relay accepted the letter.')
    m.id = sealed.envelopes[0].message_id
    m.state = 'sent'
    m.nextTry = undefined
    if (m.attachment) m.attachment.status = 'sent'
    m.detail = missed.length ? `Not delivered to ${missed.join(', ')}.` : undefined
  } catch (e) {
    scheduleRetry(m, e)
  }
  await persist()
}

export async function retryGroup(convId: string, messageId: string) {
  const m = app.vault.conversations[convId]?.messages.find((x) => x.id === messageId)
  if (!m) return
  m.state = 'sending'
  m.detail = undefined
  await sendGroup(convId, m.text, m)
}

interface Opened {
  message_id: string
  sender_account_id: string
  sender_device_id: string
  sender_username: string
  sender_root_spki: string
  conversation_id: string
  content_type: number
  text: string | null
  body: string | null
  attachment: Record<string, any> | null
  created_at: number
  prekey_ski: string
  /** SPT/1.1 §7.3: the sender disclosed sealing to a flagged last-resort
   * prekey, OR this device opened under its own flagged one — either way
   * the channel was degraded and the UI must show the notice. */
  last_resort?: boolean
  opened_last_resort?: boolean
  reply_to: string | null
}

/** Group state from a member (content type 64). */
async function receiveGroupState(relay: Relay, msg: Opened) {
  const existing = app.vault.groups[msg.conversation_id]
  const res = await core<{ accepted: boolean; reason: string; state: GroupState; hash: string; payload: string }>('group_accept_state', {
    current: existing?.payload ?? null,
    parent: existing?.parentPayload ?? null,
    payload: msg.body,
    sender: msg.sender_account_id,
    me: myAccount(),
  })
  if (!res.accepted) return
  const by = res.state.members.find((m) => m.account_id === msg.sender_account_id) ?? existing?.state.members.find((m) => m.account_id === msg.sender_account_id)
  if (!existing) {
    const g: Group = { id: res.state.group_id, relayId: relay.id, state: res.state, payload: res.payload, hash: res.hash, chains: {}, devices: {}, addedBy: msg.sender_account_id }
    for (const ch of app.vault.orphanChains.filter((c) => c.group_id === g.id)) g.chains[ch.chain_id] = ch
    app.vault.orphanChains = app.vault.orphanChains.filter((c) => c.group_id !== g.id)
    app.vault.groups[g.id] = g
    app.vault.conversations[groupConvId(g.id)] ??= { id: groupConvId(g.id), relayId: relay.id, contactId: '', groupId: g.id, messages: [], unread: 0, updatedAt: msg.created_at }
    const live = app.vault.groups[g.id]
    groupEvent(live, `${memberName(by)} added you to “${res.state.name}”. You can see everyone in the member list; verify the people you don't know yet.`, msg.created_at)
    app.vault.conversations[groupConvId(g.id)].unread++
    notifyArrival(res.state.name)
    await retryHeld()
    return
  }
  const before = existing.state
  if (res.reason !== 'fork_won') existing.parentPayload = existing.payload
  existing.state = res.state
  existing.payload = res.payload
  existing.hash = res.hash
  const added = res.state.members.filter((m) => !before.members.some((b) => b.account_id === m.account_id))
  const gone = before.members.filter((m) => !res.state.members.some((n) => n.account_id === m.account_id))
  const who = memberName(by)
  if (before.name !== res.state.name) groupEvent(existing, `${who} renamed the group “${res.state.name}”.`, msg.created_at)
  for (const m of added) groupEvent(existing, `${who} added ${memberName(m)}.`, msg.created_at)
  for (const m of gone) {
    if (m.account_id === myAccount()) {
      existing.removed = true
      existing.myChain = undefined
      groupEvent(existing, `${who} removed you from the group. You won't receive anything new.`, msg.created_at)
    } else {
      groupEvent(existing, `${who} removed ${memberName(m)}.`, msg.created_at)
      for (const [cid, ch] of Object.entries(existing.chains)) if (ch.owner_account === m.account_id) delete existing.chains[cid]
    }
  }
  if (existing.removed) return
  if (gone.length) existing.needsRotation = true
  // New members need this device's current chain.
  if (added.length && existing.myChain && !existing.needsRotation) {
    const body = await core<string>('group_sender_key', { chain: existing.myChain })
    void Promise.allSettled(added.filter((m) => m.account_id !== myAccount()).map((m) => sendPairwise(existing, m, CT_SENDER_KEY, body)))
  }
  if (existing.needsRotation) void rotateChain(existing)
}

/** Sender key from a member device (content type 65), bound to it. */
async function receiveSenderKey(msg: Opened) {
  const ch = await core<ReceivingChain>('group_parse_sender_key', { body: msg.body, owner_account: msg.sender_account_id, owner_device: msg.sender_device_id })
  if (ch.group_id !== msg.conversation_id) return
  ch.receivedAt = now()
  const g = app.vault.groups[ch.group_id]
  if (!g) {
    app.vault.orphanChains = [...app.vault.orphanChains.filter((c) => c.chain_id !== ch.chain_id), ch].slice(-200)
    return
  }
  if (!g.state.members.some((m) => m.account_id === ch.owner_account)) return
  g.chains[ch.chain_id] = ch
  // Keep only the newest few chains per device; old ones serve late texts.
  const mine = Object.values(g.chains).filter((c) => c.owner_device === ch.owner_device).sort((a, b) => (b.receivedAt ?? 0) - (a.receivedAt ?? 0))
  for (const old of mine.slice(3)) delete g.chains[old.chain_id]
  await retryHeld()
}

/** Group text (content type 66). Returns true if handled (opened or held). */
async function receiveGroupText(relay: Relay, item: FetchItem): Promise<boolean> {
  const chainId = await core<string>('group_chain_of', { envelope: item.envelope })
  const g = Object.values(app.vault.groups).find((x) => x.chains[chainId])
  if (!g) {
    if (!app.vault.heldTexts.some((h) => h.item.envelope === item.envelope)) app.vault.heldTexts.push({ chainId, relayId: relay.id, item, heldAt: now() })
    return true
  }
  if (g.removed) return false
  const out = await core<{ message_id: string; sender_account_id: string; text: string | null; attachment: Record<string, any> | null; created_at: number; chain: ReceivingChain }>('open_group', {
    identity: await identity(),
    item,
    chains: Object.values(g.chains),
    state: g.state,
    now: now(),
  })
  g.chains[chainId] = { ...g.chains[chainId], ...out.chain }
  const member = g.state.members.find((m) => m.account_id === out.sender_account_id)
  const mrelay = member && relayById(member.server_id)
  if (member && mrelay) {
    const c = upsertContact(mrelay, out.sender_account_id, item.sender_root_spki, member.username)
    await ingestProfile(mrelay, c, item.sender_profile)
  }
  const conv = app.vault.conversations[groupConvId(g.id)]
  if (conv && !conv.messages.some((m) => m.id === out.message_id)) {
    conv.messages.push({ id: out.message_id, from: out.sender_account_id === myAccount() ? 'me' : 'them', sender: out.sender_account_id, text: out.text ?? '', at: out.created_at, state: out.sender_account_id === myAccount() ? 'sent' : 'received', attachment: remoteAttachment(out.attachment) })
    autoFetch(conv.id, out.message_id)
    conv.messages.sort((a, b) => a.at - b.at)
    conv.updatedAt = Math.max(conv.updatedAt, out.created_at)
    delete conv.archivedAt
    if (app.selectedConversation !== conv.id || document.hidden) conv.unread++
    else conv.readUntil = Math.max(conv.readUntil ?? 0, out.created_at)
  }
  return true
}

let retrying = false
async function retryHeld() {
  if (retrying) return
  retrying = true
  try {
    const keep = []
    for (const h of app.vault.heldTexts) {
      if (now() - h.heldAt > HELD_TTL_SEC) continue
      const g = Object.values(app.vault.groups).find((x) => x.chains[h.chainId])
      const relay = relayById(h.relayId)
      if (!g || !relay) {
        keep.push(h)
        continue
      }
      try {
        await receiveGroupText(relay, h.item)
      } catch {
        /* failed verification: drop */
      }
    }
    app.vault.heldTexts = keep
  } finally {
    retrying = false
  }
}

// ---------------------------------------------------------------------------
// Attachments (§14)
// ---------------------------------------------------------------------------

const AUTO_FETCH_MAX = 8 << 20
const urls = new Map<string, string>()

function remoteAttachment(a: Record<string, any> | null): AttachmentRef | undefined {
  if (!a) return undefined
  const { locations, ...manifest } = a
  const kind = (['image', 'video', 'audio', 'voice', 'file'].includes(manifest.kind) ? manifest.kind : att.kindOf(manifest.media_type)) as AttachmentRef['kind']
  return { manifest, locations, kind, status: 'remote' }
}

async function uploadFor(id: Identity, relay: Relay, a: AttachmentRef) {
  if (a.uploaded?.[relay.id] === a.manifest.chunk_count) return
  // A location for this relay means the ciphertext is already sitting there
  // (we uploaded it earlier, or received it from someone who did) — re-uploading
  // would need the plaintext, which a forwarding device may never have had.
  if (a.locations.some((l) => l.server_id === relay.id)) return
  a.status = 'uploading'
  try {
    await att.upload(id, relay, a, (f) => (a.progress = f))
  } catch (e) {
    a.status = 'failed'
    a.error = e instanceof Error ? e.message : String(e)
    throw e
  } finally {
    await persist()
  }
}

/** Queues a file as a letter: stored locally first, then uploaded. */
export async function sendFile(convId: string, file: File | Blob, opts: { name?: string; caption?: string; voice?: boolean } = {}) {
  const conv = app.vault.conversations[convId]
  if (!conv) return
  const name = opts.name ?? (file instanceof File ? file.name : 'file')
  const type = file.type || 'application/octet-stream'
  conv.messages.push({
    id: `local-${crypto.randomUUID()}`,
    from: 'me',
    sender: myAccount(),
    text: opts.caption?.trim() ?? '',
    at: now(),
    state: 'sending',
    attachment: { manifest: { name, media_type: type, size: file.size }, locations: [], kind: att.kindOf(type, opts.voice), status: 'preparing', progress: 0 },
  })
  conv.updatedAt = now()
  const m = conv.messages[conv.messages.length - 1]
  try {
    const p = await att.prepare(file, name, type, opts.voice, (f) => (m.attachment!.progress = f * 0.4))
    m.attachment = { manifest: p.manifest, locations: [], kind: p.kind, status: 'uploading', progress: 0 }
    urls.set(p.manifest.file_id, URL.createObjectURL(file))
    await persist()
  } catch (e) {
    m.state = 'failed'
    m.attachment!.status = 'failed'
    m.detail = `Couldn't prepare this file: ${e instanceof Error ? e.message : String(e)}`
    await persist()
    return
  }
  if (conv.groupId) await sendGroup(convId, m.text, m)
  else {
    const relay = relayById(conv.relayId)
    const contact = app.vault.contacts[conv.contactId]
    if (relay && contact) await deliver(relay, contact, m)
  }
  // The ciphertext is on the relay and the letter is out: the sender's local
  // plaintext chunks are dead weight. A 5 GB upload would otherwise sit in
  // IndexedDB forever. Re-opening the letter re-downloads it, exactly like
  // on any other device. Failed sends keep their chunks for the retry.
  if (m.state === 'sent' && m.attachment) void deleteFile(m.attachment.manifest.file_id)
}

/** Object URL for a stored, verified file, or undefined. */
export async function attachmentUrl(a: AttachmentRef): Promise<string | undefined> {
  const fid = a.manifest.file_id
  if (!fid) return undefined
  if (urls.has(fid)) return urls.get(fid)
  if (a.status === 'remote' || a.status === 'downloading' || a.status === 'preparing') return undefined
  const blob = await getFile(fid, a.manifest.chunk_count, a.manifest.media_type || 'application/octet-stream')
  if (!blob) return undefined
  const url = URL.createObjectURL(blob)
  urls.set(fid, url)
  return url
}

/** A URL a <video> can stream from (§14.8): chunks are decrypted and
 * authenticated as the player asks for them, so playback starts at once and
 * a large file is never held in memory. Undefined when streaming is
 * unavailable, in which case the caller downloads the whole file. */
export async function attachmentStreamUrl(a: AttachmentRef): Promise<string | undefined> {
  const m = a.manifest
  // Our own files are fully stored before they upload; only preparing is incomplete.
  if (!m.file_id || !canStream() || a.status === 'preparing') return undefined
  const id = await identity()
  return streamUrl(m.file_id, {
    size: m.size,
    type: m.media_type || 'application/octet-stream',
    chunks: m.chunk_count,
    chunk: (i) => att.fetchChunk(id, app.vault.relays, a, i),
  })
}

export async function fetchAttachment(convId: string, messageId: string) {
  const m = app.vault.conversations[convId]?.messages.find((x) => x.id === messageId)
  const a = m?.attachment
  if (!a || a.status === 'downloading' || a.status === 'ready') return
  a.status = 'downloading'
  a.progress = 0
  a.error = undefined
  try {
    const blob = await att.download(await identity(), app.vault.relays, a, (f) => (a.progress = f))
    urls.set(a.manifest.file_id, URL.createObjectURL(blob))
    a.status = 'ready'
  } catch (e) {
    if (e instanceof RelayError && e.status === 'INTEGRITY') await deleteFile(a.manifest.file_id)
    a.status = 'failed'
    a.error = e instanceof Error ? e.message : String(e)
  }
  await persist()
}

/** Small images and voice notes download on arrival; everything else on
 * request (no surprise bandwidth or storage). */
function autoFetch(convId: string, messageId: string) {
  const a = app.vault.conversations[convId]?.messages.find((x) => x.id === messageId)?.attachment
  if (a && (a.kind === 'image' || a.kind === 'voice') && a.manifest.size <= AUTO_FETCH_MAX) void fetchAttachment(convId, messageId)
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

let syncTimer: ReturnType<typeof setInterval> | null = null
const syncing = new Set<string>()
// Relays that answered UNSUPPORTED_OPERATION to §12.2 QUOTA_GET, so the
// probe is not repeated.
const quotaUnsupported = new Set<string>()

function startSync() {
  if (syncTimer) return
  // Letters left mid-send when the page closed go back to the outbox.
  for (const c of Object.values(app.vault.conversations))
    for (const m of c.messages) if (m.from === 'me' && m.state === 'sending') (m.state = 'waiting'), (m.nextTry = now())
  const tick = () => {
    for (const r of app.vault.relays) {
      if (!r.account) continue
      connectStream(r)
      // The pool check uses the fetch, so it runs on the same cadence
      // whether or not the stream is live: the pool is inventory drained
      // by every lookup of this address (§13), and the refill check must
      // not depend on mail arriving.
      const stale = now() - (r.lastSync ?? 0) >= 5
      if (stale) void syncRelay(r)
    }
    void flushOutbox()
  }
  addEventListener('online', () => {
    app.online = true
    backoff.clear()
    tick()
    void flushOutbox(true)
  })
  addEventListener('offline', () => (app.online = false))
  // A push wake-up (§20) means mail is waiting: sync at once instead of
  // waiting for the next tick.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'stillpost-push') for (const r of app.vault.relays) if (r.account) void syncRelay(r)
    if (e.data?.type === 'stillpost-push-resub') {
      pushEnsured.clear()
      for (const r of app.vault.relays) if (r.account) void syncRelay(r)
    }
  })
  tick()
  syncTimer = setInterval(tick, SYNC_INTERVAL_MS)
}

export interface FetchItem {
  envelope: string
  sender_username: string
  sender_root_spki: string
  sender_manifest: string
  sender_signing_spki: string
  sender_profile: string | null
}

/** Serialises all receive work per relay: pushes and polls never process
 * the same envelope concurrently (one-time prekeys are consumed once). */
const lanes = new Map<string, Promise<unknown>>()
function inLane<T>(relayId: string, job: () => Promise<T>): Promise<T> {
  const prev = lanes.get(relayId) ?? Promise.resolve()
  const next = prev.then(job, job)
  lanes.set(relayId, next.catch(() => {}))
  return next
}

/** Verifies, stores, then acknowledges a batch of queued envelopes. */
/** Watches the relay's own prekey count. Every delivery consumes one
 * one-time prekey invisibly to this device; a client that only trusts its
 * local count never replenishes, drains to zero, and becomes unreachable.
 * Two conditions call for a fresh pool, and since uploads replace the
 * device's unreserved pool relay-side, a re-upload also clears orphans:
 * - low: the relay says fewer than the low-water mark remain.
 * - orphaned: the relay holds MORE unreserved prekeys than this device has
 *   private halves for. Those letters arrive undecryptable and are dropped
 *   silently - the exact signature of a pool whose halves were lost (a
 *   buggy purge, a restored vault). Replacing the pool heals it.
 * The count is never allowed to DELETE local halves: an in-flight count
 * can lag the device's own upload, and trimming on it would create the
 * very orphans this check repairs. */
function poolNeedsWork(left: number | undefined, relay: Relay): boolean {
  const acct = relay.account
  if (!acct || typeof left !== 'number') return false
  return left < PREKEY_LOW_WATER || left > acct.prekeys.length
}

async function handleItems(relay: Relay, id: Identity, items: FetchItem[]) {
  if (!relay.account || items.length === 0) return
  const acks: string[] = []
  for (const item of items) {
    try {
      const kind = await core<string>('envelope_class', { envelope: item.envelope })
      if (kind === 'call_signal') {
        // A blocked account must not ring this device either. The
        // envelope's sender fields are authenticated metadata, so the
        // check is on the same identity the letter path would see.
        const blocker = Object.values(app.vault.contacts).find((c) => c.blockedAt && c.rootSpki === item.sender_root_spki)
        if (blocker) {
          acks.push((await rejectedId(item.envelope)) as string)
          continue
        }
        await receiveCallSignal(relay, item)
        acks.push((await rejectedId(item.envelope)) as string)
        continue
      }
      if ((await core<string>('cms_kind', { envelope: item.envelope })) === 'kek') {
        // Group text under a sender chain (§32.1.5). Held texts are acked:
        // this device keeps them until the key arrives.
        if (await receiveGroupText(relay, item)) {
          acks.push((await rejectedId(item.envelope)) as string)
          continue
        }
        throw new Error('group text for a group this device left')
      }
      // §7.2: the open pool is the one-time keys plus the active flagged
      // key and any rotated-out flagged keys still inside their window.
      const retired = relay.account.retired?.filter((r) => r.last_resort) ?? []
      const msg = await core<Opened>('open_peer', { identity: id, item, prekeys: [...relay.account.prekeys, ...retired], now: now() })
      // One-time prekey consumed: delete the private half (§13.2). The
      // flagged prekey is reusable (§7.2) and is never consumed.
      if (!msg.opened_last_resort) relay.account.prekeys = relay.account.prekeys.filter((p) => p.ski !== msg.prekey_ski)
      if (msg.content_type === CT_DEVICE_MIRROR) {
        await applyMirror(relay, msg)
        acks.push(msg.message_id)
        continue
      }
      if (msg.sender_account_id === myAccount() && (msg.content_type === 1 || msg.content_type === 2)) {
        // A letter from your own account: a note-to-self arriving on this
        // device. Your own writing, never a contact's (§12.4).
        const selfContact = app.vault.contacts[myAccount()] ?? upsertContact(relay, myAccount(), app.vault.identity!.root_spki, relay.account!.username)
        selfContact.self = true
        // You hold your own keys: there is nothing to verify.
        selfContact.verifiedAt ??= now()
        const conv = conversationFor(relay.id, myAccount())
        if (!conv.messages.some((m) => m.id === msg.message_id)) {
          const stored: Message = {
            id: msg.message_id,
            from: 'me',
            text: msg.text ?? '',
            at: msg.created_at,
            state: 'sent',
            replyTo: msg.reply_to ?? undefined,
            degraded: (msg.last_resort || msg.opened_last_resort) || undefined,
            attachment: msg.content_type === 2 && msg.attachment ? remoteAttachment(msg.attachment) : undefined,
          }
          conv.messages.push(stored)
          conv.messages.sort((a, b) => a.at - b.at)
          if (stored.attachment) autoFetch(conv.id, stored.id)
          conv.updatedAt = Math.max(conv.updatedAt, stored.at)
          delete conv.archivedAt
        }
        acks.push(msg.message_id)
        continue
      }
      const contact = upsertContact(relay, msg.sender_account_id, item.sender_root_spki, item.sender_username)
      if (contact.blockedAt) {
        // Blocked: acknowledge so the relay's queue drains, but decrypt
        // nothing into view - no letters, no receipts, no typing, no
        // reactions. The sender sees normal delivery; silence is the block.
        acks.push(msg.message_id)
        continue
      }
      await ingestProfile(relay, contact, item.sender_profile)
      if (msg.content_type === CT_TYPING) {
        // Ephemeral by design: nothing stored, the timestamp ages out.
        noteTyping(contact.accountId)
        acks.push(msg.message_id)
        continue
      }
      if (msg.content_type === CT_READ) {
        applyReadReceipt(relay, contact, msg)
        acks.push(msg.message_id)
        continue
      }
      if (msg.content_type === CT_EDIT || msg.content_type === CT_RETRACT) {
        applyRevision(relay, msg.sender_account_id, msg)
        acks.push(msg.message_id)
        continue
      }
      if (msg.content_type === CT_REACTION) {
        applyReaction(msg.sender_account_id, msg)
        acks.push(msg.message_id)
        continue
      }
      if (msg.content_type === CT_PACK) {
        await applyPack(relay, msg.sender_account_id, msg)
        acks.push(msg.message_id)
        continue
      }
      if (msg.content_type === CT_GROUP_STATE || msg.content_type === CT_SENDER_KEY) {
        if (msg.content_type === CT_GROUP_STATE) await receiveGroupState(relay, msg)
        else await receiveSenderKey(msg)
        acks.push(msg.message_id)
        continue
      }
      const conv = conversationFor(relay.id, contact.accountId)
      if (!conv.messages.some((m) => m.id === msg.message_id)) {
        const stored = await incomingMessage(relay, msg)
        conv.messages.push(stored)
        conv.messages.sort((a, b) => a.at - b.at)
        autoFetch(conv.id, msg.message_id)
        conv.updatedAt = Math.max(conv.updatedAt, msg.created_at)
        delete conv.archivedAt
        if (stored.from === 'them' && (app.selectedConversation !== conv.id || document.hidden)) conv.unread++
        else if (stored.from === 'them') conv.readUntil = Math.max(conv.readUntil ?? 0, stored.at)
        if (stored.from === 'them') notifyArrival(contactName(contact, relay.id))
        mirrorMessage(relay, contact.accountId, stored, { root: item.sender_root_spki, username: item.sender_username })
      }
      acks.push(msg.message_id)
    } catch (e) {
      // Failed verification: discard and count. The relay holds nothing
      // we can trust, and retaining it would only replay the failure.
      relay.rejected++
      console.warn('[stillpost] discarded a letter:', String(e).slice(0, 200))
      try {
        const parsed = await rejectedId(item.envelope)
        if (parsed) acks.push(parsed)
      } catch {
        /* unparseable: it will expire on the relay */
      }
    }
  }
  // Persist before acknowledging: the relay deletes on ack (§15.4).
  await persist()
  if (acks.length) await control(id, relay.info, relay.url, Op.ack, { message_ids: acks.filter(Boolean) })
}

// ---------------------------------------------------------------------------
// Device mirror (§15.9): the account's devices keep each other current. The
// relay queue is per device, so every registered device already gets its own
// copy of every letter; what queues cannot do is carry history to a device
// that paired later, or mark a letter sent on one device as sent on the
// others. Mirrors cover both: state changes travel between sibling devices
// as ordinary sealed letters the relay can't read.
// ---------------------------------------------------------------------------

const CT_DEVICE_MIRROR = 5
const MIRROR_TTL = 7 * 86400
const MIRROR_BATCH = 40
const MIRROR_BACKFILL_CAP = 400
const NO_CONVERSATION = '00'.repeat(48) // no real conversation ID is ever zero

interface MirrorPayload {
  kind: 'msg' | 'batch' | 'read' | 'sync-req'
  conv?: string // contact account id the message belongs to
  root?: string // that contact's root SPKI, so an unknown contact can be created
  username?: string
  message?: Partial<Message>
  items?: { conv: string; root?: string; username?: string; message: Partial<Message> }[]
  at?: number // read watermark
  reads?: { conv: string; at: number }[] // read: a whole account's watermarks, sent with a backfill
  since?: number // sync-req: send everything after this
}

const backfillDone = new Set<string>()

/** This account's other devices on this relay, each with a fresh prekey. */
async function siblings(relay: Relay, id: Identity): Promise<Bundle['devices']> {
  // No caching: a cached one-time prekey may already have been consumed by
  // an earlier letter, and a letter sealed to a spent prekey can never be
  // opened. Every mirror reserves fresh keys.
  const b = await lookup(relay, addressOf(relay))
  return b.devices.filter((d) => d.device_id !== id.device_id && d.prekey_spki)
}

/** Shares a state change with the account's other devices. Best effort: a
 * missed mirror costs at most a stale view, never a letter. */
async function mirror(relay: Relay, payload: MirrorPayload) {
  try {
    const id = await identity()
    const devs = await siblings(relay, id)
    if (devs.length === 0) return
    const body = toHex(new TextEncoder().encode(JSON.stringify(payload)))
    const envelopes: string[] = []
    for (const d of devs) {
      const sealed = await core<{ envelope: string }>('seal_extension', {
        identity: id,
        to: { account_id: id.account_id, device_id: d.device_id, prekey_spki: d.prekey_spki, server_id: relay.id, last_resort: !!d.last_resort },
        content_type: CT_DEVICE_MIRROR,
        conversation_id: NO_CONVERSATION,
        body,
        now: now(),
        ttl: MIRROR_TTL,
      })
      envelopes.push(sealed.envelope)
    }
    await control(id, relay.info, relay.url, Op.send, { envelopes })
  } catch (e) {
  }
}

/** The part of a message a sibling needs: content and facts, not outbox
 * bookkeeping. Attachments travel by reference; the manifest carries the
 * file key, so the sibling can fetch and decrypt the bytes itself. */
function mirrorable(m: Message): Partial<Message> {
  return {
    id: m.id,
    from: m.from,
    sender: m.sender,
    text: m.text,
    at: m.at,
    state: 'received',
    replyTo: m.replyTo,
    attachment: m.attachment
      ? { manifest: m.attachment.manifest, locations: m.attachment.locations, kind: m.attachment.kind, status: 'remote' }
      : undefined,
  }
}

function mirrorMessage(relay: Relay, conv: string, m: Message, who?: { root: string; username: string }) {
  void mirror(relay, { kind: 'msg', conv, root: who?.root, username: who?.username, message: mirrorable(m) })
}

/** How far this device knows the account has read a conversation. Older
 * vaults have no watermark: derive it from the unread count. */
function readWatermark(c: Conversation): number {
  if (c.readUntil) return c.readUntil
  const last = c.messages[c.messages.length - 1]
  if (!last) return 0
  if (!c.unread) return last.at
  const them = c.messages.filter((m) => m.from === 'them')
  const firstUnread = them[Math.max(0, them.length - c.unread)]
  return firstUnread ? firstUnread.at - 1 : 0
}

/** A sibling read this conversation up to `at`: raise the watermark and
 * recount, so the result is right whichever of the letters and the
 * watermark arrives first. */
function applyReadMark(relay: Relay, contactId: string, at: number) {
  const conv = app.vault.conversations[`${relay.id}:${contactId}`]
  if (!conv || !at) return
  conv.readUntil = Math.max(conv.readUntil ?? 0, at)
  conv.unread = conv.messages.filter((m) => m.from === 'them' && m.at > conv.readUntil!).length
}

async function applyMirror(relay: Relay, msg: Opened) {
  let p: MirrorPayload
  try {
    p = JSON.parse(new TextDecoder().decode(fromHex(msg.body!))) as MirrorPayload
  } catch (e) {
    return
  }
  const applyOne = (item: { conv: string; root?: string; username?: string; message: Partial<Message> }) => {
    if (!item.conv || !item.message?.id || item.message.from === 'event') return
    if (!app.vault.contacts[item.conv]) {
      if (!item.root) return // cannot verify a contact we know nothing about
      upsertContact(relay, item.conv, item.root, item.username ?? '')
    }
    const conv = conversationFor(relay.id, item.conv)
    if (conv.messages.some((m) => m.id === item.message!.id)) return
    const m: Message = {
      id: item.message.id,
      from: item.message.from === 'me' ? 'me' : 'them',
      sender: item.message.sender,
      text: item.message.text ?? '',
      at: item.message.at ?? now(),
      state: 'received',
      attachment: item.message.attachment,
      replyTo: item.message.replyTo,
    }
    conv.messages.push(m)
    conv.messages.sort((a, b) => a.at - b.at)
    conv.updatedAt = Math.max(conv.updatedAt, m.at)
    if (m.attachment) autoFetch(conv.id, m.id)
    if (m.from === 'them' && m.at > (conv.readUntil ?? 0) && (app.selectedConversation !== conv.id || document.hidden)) {
      conv.unread++
      notifyArrival('')
    } else if (m.from === 'them') void sendReadReceipt(conv)
  }
  if (p.kind === 'msg' && p.message) {
    applyOne({ conv: p.conv!, root: p.root, username: p.username, message: p.message })
  } else if (p.kind === 'batch' && p.items) {
    for (const item of p.items) applyOne(item)
  } else if (p.kind === 'read') {
    if (p.conv) applyReadMark(relay, p.conv, p.at ?? 0)
    for (const r of p.reads ?? []) applyReadMark(relay, r.conv, r.at)
  } else if (p.kind === 'sync-req') {
    void serveSyncReq(relay, p.since ?? 0)
  }
  await persist()
}

/** Answers a sibling's sync request with this device's letters since the
 * given point, oldest first, in bounded batches. */
async function serveSyncReq(relay: Relay, since: number) {
  const items: MirrorPayload['items'] = []
  const reads: { conv: string; at: number }[] = []
  let full = false
  for (const conv of Object.values(app.vault.conversations)) {
    if (conv.relayId !== relay.id || !conv.contactId) continue
    const contact = app.vault.contacts[conv.contactId]
    // how far this account has read it, so the new device does not show
    // every backfilled letter as unread
    const at = readWatermark(conv)
    if (at > 0) reads.push({ conv: conv.contactId, at })
    if (full) continue
    for (const m of conv.messages) {
      if (m.at <= since || m.from === 'event' || m.id.startsWith('local-')) continue
      if (items.length >= MIRROR_BACKFILL_CAP) {
        full = true
        break
      }
      items.push({
        conv: conv.contactId,
        root: contact?.rootSpki,
        username: contact?.addresses[relay.id],
        message: mirrorable(m),
      })
    }
  }
  items.sort((a, b) => (a.message.at ?? 0) - (b.message.at ?? 0))
  for (let i = 0; i < items.length; i += MIRROR_BATCH) {
    await mirror(relay, { kind: 'batch', items: items.slice(i, i + MIRROR_BATCH) })
  }
  for (let i = 0; i < reads.length; i += 100) await mirror(relay, { kind: 'read', reads: reads.slice(i, i + 100) })
}

/** Asks the account's other devices for everything this one lacks (§15.9).
 * Runs once per relay per session, shortly after the first sync. */
const readsSent = new Map<string, string>()
let readSyncTimer: ReturnType<typeof setInterval> | undefined

/** Sends this device's read watermarks to the account's other devices.
 * Watermarks only move forward and a receiver keeps the larger, so this is
 * safe to repeat; it is skipped when nothing changed since the last send. */
async function broadcastReads(relay: Relay, force = false) {
  if (!relay.account) return
  const reads: { conv: string; at: number }[] = []
  for (const conv of Object.values(app.vault.conversations)) {
    if (conv.relayId !== relay.id || !conv.contactId) continue
    const at = readWatermark(conv)
    if (at > 0) reads.push({ conv: conv.contactId, at })
  }
  const key = JSON.stringify(reads)
  if (!reads.length || (!force && readsSent.get(relay.id) === key)) return
  readsSent.set(relay.id, key)
  for (let i = 0; i < reads.length; i += 100) await mirror(relay, { kind: 'read', reads: reads.slice(i, i + 100) })
}

function requestBackfill(relay: Relay) {
  // read state meets in the middle: say how far this device has read now,
  // and keep saying it while the app is open, so two devices that are online
  // together converge even when a live read event was missed (mirrors are never retried)
  void broadcastReads(relay, true)
  readSyncTimer ??= setInterval(() => {
    for (const r of app.vault.relays) void broadcastReads(r)
  }, 5 * 60_000)
  const since = relay.account?.mirrorSince ?? 0
  relay.account!.mirrorSince = now()
  void persist()
  void mirror(relay, { kind: 'sync-req', since })
}

// ---------------------------------------------------------------------------
// Profile upkeep (§31.7): profiles travel with letters and lookups, but a
// quiet contact would never be refreshed, and a device that paired later
// would never see the profile a sibling published. A slow sweep closes both.
// ---------------------------------------------------------------------------

const PROFILE_SWEEP = 120 // seconds between sweeps per relay
const profileSwept = new Map<string, number>()

async function refreshProfiles(relay: Relay) {
  const last = profileSwept.get(relay.id) ?? 0
  if (now() - last < PROFILE_SWEEP) return
  profileSwept.set(relay.id, now())
  try {
    const mine = await lookup(relay, addressOf(relay))
    await adoptOwnProfile(relay, mine.profile)
  } catch {
    /* the next sweep tries again */
  }
  for (const c of Object.values(app.vault.contacts)) {
    const address = c.addresses[relay.id]
    if (!address) continue
    try {
      const b = await lookup(relay, `${address}@${relay.host}`)
      await ingestProfile(relay, c, b.profile)
    } catch (e) {
      /* skip this contact until the next sweep */
    }
  }
  await persist()
}

/** Adopts the account's published profile if a sibling published a newer
 * one. Without this, two devices of one account publish colliding sequence
 * numbers and overwrite each other. */
async function adoptOwnProfile(relay: Relay, record?: string | null) {
  if (!record || !relay.account || !app.vault.identity) return
  let p: VerifiedProfile
  try {
    p = await core<VerifiedProfile>('verify_profile', { root_spki: app.vault.identity.root_spki, record })
  } catch {
    return
  }
  const prev = relay.account.profile
  if (prev && prev.sequence >= p.sequence) return
  const { avatar, ...text } = p.records as Record<string, string> & { avatar?: AvatarRef }
  const view: ProfileView & { record: string } = { sequence: p.sequence, issuedAt: p.issued_at, text, avatar, record }
  relay.account.profile = view
  if (avatar) {
    try {
      const { avatar: hex } = await control<{ avatar: string }>(await identity(), relay.info, relay.url, Op.profileAvatar, {
        account_id: app.vault.identity.account_id,
        digest: avatar.digest,
      })
      const bytes = fromHex(hex)
      if (bytes.length === avatar.length && MAGIC[avatar.media_type]?.(bytes) && (await core<string>('sha384', { data: hex })) === avatar.digest) {
        view.avatarUrl = `data:${avatar.media_type};base64,${base64(bytes)}`
      }
    } catch {
      /* the postmark stands in until the next sweep */
    }
  }
}

/** Call signalling (§16); implemented in calls.svelte.ts. */
let callHandler: ((relay: Relay, item: FetchItem) => Promise<void>) | null = null
export function onCallSignal(h: (relay: Relay, item: FetchItem) => Promise<void>) {
  callHandler = h
}
async function receiveCallSignal(relay: Relay, item: FetchItem) {
  if (!callHandler) throw new Error('calls unavailable')
  await callHandler(relay, item)
}

/** Builds the stored message for a received 1:1 letter (§12, §14). */
async function incomingMessage(_relay: Relay, msg: Opened): Promise<Message> {
  // A letter sealed by this account arrives on every device of the account.
  // On the sender's other devices it is an outgoing letter, not mail: note-
  // to-self relies on this, and so does the device mirror deduping against
  // the sealed copy by shared message id.
  const mine = msg.sender_account_id === myAccount()
  const from = mine ? 'me' as const : 'them' as const
  const state = mine ? 'sent' as const : 'received' as const
  // SPT/1.1 §7.3: degraded either way — the sender disclosed a flagged
  // seal, or this device opened under its own flagged prekey.
  const degraded = (msg.last_resort || msg.opened_last_resort) || undefined
  if (msg.content_type === 1) return { id: msg.message_id, from, text: msg.text ?? '', at: msg.created_at, state, replyTo: msg.reply_to ?? undefined, degraded }
  if (msg.content_type === 2 && msg.attachment) {
    return { id: msg.message_id, from, text: msg.text ?? '', at: msg.created_at, state, attachment: remoteAttachment(msg.attachment), replyTo: msg.reply_to ?? undefined, degraded }
  }
  // Unknown content types are shown as such, never guessed at (§30.3).
  return {
    id: msg.message_id,
    from: 'them',
    text: 'This letter uses a feature this version of Stillpost doesn’t support yet.',
    at: msg.created_at,
    state: 'received',
    detail: 'unsupported',
  }
}

/** One device of this account, as the directory currently sees it. */
export interface DeviceRow {
  device_id: string
  mine: boolean
  epoch: number
  status: number
  valid_until: number
  signing_fingerprint: string
  encryption_fingerprint: string
  created_at: number
}

/** The account's active devices from the directory — the source of truth
 * for building a manifest set (SPT/1.1 §5.1). Each row carries the facts
 * its manifest COSE states. */
export async function listDevices(relayId: string): Promise<DeviceRow[]> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new RelayError('NO_ACCOUNT', 'No account on that relay.')
  const id = await identity()
  const b = await control<Bundle>(id, relay.info, relay.url, Op.lookup, { address: addressOf(relay) })
  const rows: DeviceRow[] = []
  for (const d of b.devices) {
    if (!d.manifest) continue
    const mf = await core<DeviceRow & { device_id: string }>('manifest_info', { manifest: d.manifest })
    rows.push({
      device_id: mf.device_id,
      mine: mf.device_id === id.device_id,
      epoch: mf.epoch,
      status: mf.status,
      valid_until: mf.valid_until,
      signing_fingerprint: mf.signing_fingerprint,
      encryption_fingerprint: mf.encryption_fingerprint,
      created_at: mf.created_at,
    })
  }
  return rows
}

/** Builds and submits a MANIFEST_UPDATE for the given device statuses
 * (§5.1): every active device from the directory, re-signed at the next
 * epoch; `overrides` maps device ID to 0 active / 1 revoked / 2 expired,
 * and absent overrides keep each device's current status. Returns the
 * number of queued letters the relay discarded on revoked devices (§5.2). */
async function manifestUpdate(relay: Relay, id: Identity, overrides: Map<string, number>): Promise<number> {
  const b = await control<Bundle>(id, relay.info, relay.url, Op.lookup, { address: addressOf(relay) })
  const rows: DeviceRow[] = []
  let epoch = (await core<{ epoch: number }>('manifest_info', { manifest: b.manifest })).epoch
  for (const d of b.devices) {
    if (!d.manifest) continue
    const mf = await core<DeviceRow & { device_id: string }>('manifest_info', { manifest: d.manifest })
    epoch = Math.max(epoch, mf.epoch)
    rows.push({
      device_id: mf.device_id,
      mine: mf.device_id === id.device_id,
      epoch: mf.epoch,
      status: mf.status,
      valid_until: mf.valid_until,
      signing_fingerprint: mf.signing_fingerprint,
      encryption_fingerprint: mf.encryption_fingerprint,
      created_at: mf.created_at,
    })
  }
  const entries = rows.map((r) => ({
    device_id: r.device_id,
    status: overrides.get(r.device_id) ?? r.status,
    signing_fingerprint: r.signing_fingerprint,
    encryption_fingerprint: r.encryption_fingerprint,
    created_at: r.created_at,
  }))
  const set = await core<{ manifests: string[] }>('manifest_update', {
    identity: id,
    entries,
    epoch: epoch + 1,
    now: now(),
    validity: MANIFEST_VALIDITY,
  })
  const res = await control<{ dropped?: number }>(id, relay.info, relay.url, Op.manifestUpdate, { manifests: set.manifests })
  if (relay.account) {
    relay.account.manifest = set.manifests[0] ?? relay.account.manifest
    await persist()
  }
  return res.dropped ?? 0
}

/** Revokes one device of this account (§5). Returns the number of queued
 * letters the relay discarded — the user sees this number. */
export async function revokeDevice(relayId: string, deviceId: string): Promise<number> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new RelayError('NO_ACCOUNT', 'No account on that relay.')
  const id = await identity()
  if (deviceId === id.device_id) {
    throw new RelayError('AUTHORIZATION_FAILED', 'This device cannot revoke itself; do it from another device.')
  }
  return manifestUpdate(relay, id, new Map([[deviceId, 1]]))
}

/** Refreshes the account's manifests at a new epoch with a fresh validity
 * interval (§6.1). Returns true when the relay accepted the set. */
export async function refreshManifest(relayId: string): Promise<boolean> {
  const relay = relayById(relayId)
  if (!relay?.account) throw new RelayError('NO_ACCOUNT', 'No account on that relay.')
  const id = await identity()
  try {
    await manifestUpdate(relay, id, new Map())
    return true
  } catch {
    return false
  }
}

/** §6.2 cadence: refresh when less than half the validity window remains
 * or fewer than 24 h are left, checked on each successful sync. A lapsed
 * manifest still answers MANIFEST_UPDATE, so failure is not fatal. */
async function ensureFreshManifest(relay: Relay, id: Identity): Promise<void> {
  try {
    if (!relay.account?.manifest) return
    const mf = await core<{ valid_from: number; valid_until: number }>('manifest_info', { manifest: relay.account.manifest })
    const remaining = mf.valid_until - now()
    const window = mf.valid_until - mf.valid_from
    if (remaining > Math.max(24 * 3600, Math.floor(window / 2))) return
    await manifestUpdate(relay, id, new Map())
  } catch {
    /* the next sync retries */
  }
}

// ---------------------------------------------------------------------------
// account sync (SPT/1.1 §8): the backup container lives in the
// account's own slot on the relay, so a fresh install holding the recovery
// phrase can pull it back (§8.7).
// ---------------------------------------------------------------------------

/** True when this relay advertises ACCOUNT_SYNC (capability 1, §8.1). */
function hasSync(relay: Relay): boolean {
  return (relay.info.capabilities ?? []).includes(1)
}

const containerSyncedAt = new Map<string, number>()

/** §8.6: refresh the account's sync slot with a fresh container snapshot,
 * debounced to at most one write per 60 s and only when the relay
 * advertises the capability. Never fatal: a failed write just means the
 * cloud-side recovery point stays one step older. */
async function syncContainer(relay: Relay, id: Identity): Promise<void> {
  if (!hasSync(relay) || !relay.account) return
  const last = containerSyncedAt.get(relay.id) ?? 0
  if (now() - last < 60) return
  containerSyncedAt.set(relay.id, now())
  try {
    const payload = buildPayload($state.snapshot(app.vault))
    relay.account.syncGen = await putContainer(relay, id, (relay.account.syncGen ?? 0) + 1, payload)
    await persist()
  } catch {
    /* the next sync retries; recovery falls back to a manual import */
  }
}

/** One SYNC_PUT with the §8.4 rebase: on SYNC_CONFLICT, fetch the current
 * generation, write at the next free one, and retry once. */
async function putContainer(relay: Relay, id: Identity, gen: number, payload: ContainerPayload): Promise<number> {
  try {
    const { container } = await core<{ container: string }>('backup_write', {
      profile: 1, seed: id.root_seed, payload, now: now(), generation: gen,
    })
    const stored = await control<{ generation: number }>(id, relay.info, relay.url, Op.syncPut, {
      generation: gen, blob: container,
    })
    return stored.generation
  } catch (e) {
    if (!(e instanceof RelayError) || e.status !== 'SYNC_CONFLICT') throw e
    const got = await control<{ generation: number }>(id, relay.info, relay.url, Op.syncGet, {})
    const next = got.generation + 1
    const { container } = await core<{ container: string }>('backup_write', {
      profile: 1, seed: id.root_seed, payload, now: now(), generation: next,
    })
    const stored = await control<{ generation: number }>(id, relay.info, relay.url, Op.syncPut, {
      generation: next, blob: container,
    })
    return stored.generation
  }
}

export interface RecoverResult {
  username: string
  /** True when the sync slot held a readable container and it was applied. */
  restored: boolean
}

/** §8.7 fresh-install recovery: the 24-word phrase plus the relay address.
 * Derives the root seed from the phrase, joins the account as a new device
 * (retrying at the tombstone-disclosed minimum epoch), pulls the container
 * from the sync slot, and restores contacts and settings. An empty or
 * unreadable slot still leaves a working account (§8.7 step 6). */
export async function recoverAccount(relayId: string, phrase: string): Promise<RecoverResult> {
  const relay = relayById(relayId)
  if (!relay) throw new Error('Unknown relay.')
  const clean = phrase.trim().toLowerCase().replace(/\s+/g, ' ')
  const { seed } = await core<{ seed: string }>('backup_seed_from_phrase', { phrase: clean })
  const id = await core<Identity>('device_identity', { root_seed: seed })
  app.vault.identity = id
  const prekeys = await makePrekeys(id, PREKEY_TARGET)
  // §7.1: a fresh device is last-resort-reachable from its first publish,
  // on relays that advertise it (capability 2, §2.3).
  await addFlagged(prekeys, id, relay.info)
  let manifest = (await core<{ manifest: string }>('manifest', { identity: id, now: now() })).manifest
  let username = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const reg = await control<{ username: string; account_id: string }>(id, relay.info, relay.url, Op.register, {
        username: '', manifest, prekeys: prekeys.records,
      })
      if (reg.account_id !== id.account_id) throw new Error('The relay registered a different account than this device holds. Aborted.')
      username = reg.username
      break
    } catch (e) {
      const min = e instanceof RelayError ? (e.detail as { min_epoch?: number } | undefined)?.min_epoch : undefined
      if (attempt === 0 && typeof min === 'number' && min > 1) {
        // The tombstone refusal disclosed the minimum epoch; retry there.
        manifest = (await core<{ manifest: string }>('manifest', { identity: id, now: now(), epoch: min })).manifest
        continue
      }
      app.vault.identity = undefined
      throw e
    }
  }
  relay.account = { username, prekeys: prekeys.keep, createdAt: now(), manifest, syncGen: 0 }
  await persist()
  let restored = false
  try {
    const got = await control<{ generation: number; blob: string }>(id, relay.info, relay.url, Op.syncGet, {})
    relay.account.syncGen = got.generation
    const { payload } = await core<{ payload: ContainerPayload }>('backup_open', { container: got.blob, seed })
    const contacts = applyPayload($state.snapshot(app.vault), payload, 'replace').contacts
    app.vault.contacts = contacts
    await persist()
    restored = true
  } catch {
    /* bare account: identity and username still recovered (§8.7) */
  }
  void syncRelay(relay)
  return { username, restored }
}

export async function syncRelay(relay: Relay) {
  if (!relay.account || syncing.has(relay.id)) return
  if (relay.brokenPin) return
  syncing.add(relay.id)
  try {
    await inLane(relay.id, async () => {
      await refreshDescriptor(relay)
      const id = await identity()
      try {
        await ensurePush(relay, id)
      } catch {
        /* never blocks receiving; the next sync retries */
      }
      // §6.3: a lapsed manifest makes the relay refuse everything but
      // MANIFEST_UPDATE (§6.2), so the refresh must come first or an
      // account that sat unattended past its validity could never recover.
      await ensureFreshManifest(relay, id)
      // SPT/1.1 §7.2: top up the last-resort pool before the lookup
      // consumes a prekey from every active device.
      // Only against a relay that advertises DEVICE_REVOCATION (code 2, §2.3:
      // it also carries §7); a failure here must never block receiving.
      if ((relay.info.capabilities ?? []).includes(2)) {
        try {
          await ensureLastResort(relay, id)
        } catch {
          /* the next sync retries */
        }
      }
      const res = await control<{ items: FetchItem[]; prekeys_left?: number }>(id, relay.info, relay.url, Op.fetch, { max: 50 })
      await handleItems(relay, id, res.items)
      if (poolNeedsWork(res.prekeys_left, relay)) await replenish(relay, id, true)
      await replenish(relay, id)
      // The lookup this used to run every minute is only needed when the
      // fetch says nothing about the pool: a lookup consumes a prekey
      // from every active device, so it must never be routine.
      if (res.prekeys_left === undefined) void reconcilePrekeys(relay, id)
      // SPT/1.1 §12.2: probe the quota once; a relay without the op is
      // not probed again (UNSUPPORTED_OPERATION).
      if (!relay.quota && !quotaUnsupported.has(relay.id)) {
        try {
          const q = await control<Record<string, number>>(id, relay.info, relay.url, Op.quotaGet, {})
          relay.quota = { used: q['0'], quota: q['1'] }
        } catch (e) {
          // §12.2: a relay without QUOTA_GET answers UNSUPPORTED_OPERATION;
          // don't ask again this session.
          if (e instanceof RelayError && e.status === 'UNSUPPORTED_OPERATION') quotaUnsupported.add(relay.id)
        }
      }
      await syncContainer(relay, id)
    })
    relay.lastSync = now()
    relay.syncError = undefined
    if (!backfillDone.has(relay.id)) {
      backfillDone.add(relay.id)
      requestBackfill(relay)
    }
    void refreshProfiles(relay)
  } catch (e) {
    // A wiped or restored relay no longer knows this account. The relay
    // answers an unregistered device with a bare framing error, so ask the
    // directory instead: if our own handle is free, the account is gone —
    // and the keys are still here, so put it back: same root, same ID,
    // same address, profile re-published from what this device signed.
    if (relay.account && !reRegistering.has(relay.id)) {
      const gone = await ownHandleFree(relay).catch(() => false)
      if (gone) {
        try {
          await reregister(relay)
          void syncRelay(relay)
          return
        } catch (e2) {
          e = e2
        }
      }
    }
    relay.syncError = e instanceof Error ? e.message : String(e)
  } finally {
    syncing.delete(relay.id)
  }
}

const reRegistering = new Set<string>()

/** True when this account's own handle no longer resolves to an account
 * on the relay — the signature of a wiped or replaced store. */
async function ownHandleFree(relay: Relay): Promise<boolean> {
  try {
    await control(await identity(), relay.info, relay.url, Op.handleCheck, { unregistered: true, handle: relay.account!.username })
    return true // the probe only succeeds when the handle is free
  } catch (e) {
    if (e instanceof RelayError && e.status === 'USERNAME_UNAVAILABLE') return false
    throw e
  }
}


/** Registers this device's account again on a relay that lost it, and
 * rebuilds what the relay kept: prekeys, manifest, published profile. */
async function reregister(relay: Relay): Promise<void> {
  const id = await identity()
  const { manifest } = await core<{ manifest: string }>('manifest', { identity: id, now: now() })
  const prekeys = await makePrekeys(id, PREKEY_TARGET)
  // §7.1: a fresh device is last-resort-reachable from its first publish,
  // on relays that advertise it (capability 2, §2.3).
  await addFlagged(prekeys, id, relay.info)
  const reg = await control<{ username: string; account_id: string }>(id, relay.info, relay.url, Op.register, {
    username: relay.account!.username,
    manifest,
    prekeys: prekeys.records,
  })
  if (reg.account_id !== id.account_id) throw new Error('The relay registered a different account than this device holds. Aborted.')
  relay.account!.prekeys = prekeys.keep
  await persist()
  const prev = relay.account!.profile
  if (prev) {
    let avatar: { bytes: Uint8Array; type: string } | 'keep' | null = null
    if (prev.avatar && prev.avatarUrl?.startsWith('data:')) {
      const [head, b64] = prev.avatarUrl.split(',')
      const raw = atob(b64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      avatar = { bytes, type: head.slice(5).split(';')[0] }
    }
    await publishProfile(relay.id, { ...prev.text }, avatar).catch(() => {
      /* the profile is cosmetic; the account works without it */
    })
  }
}

// ---------------------------------------------------------------------------
// Live delivery (§15.6): one WebSocket per relay; every frame an envelope.
// ---------------------------------------------------------------------------

interface Live {
  ws: WebSocket
  requestId: string
  closedByUs?: boolean
}
const live = new Map<string, Live>()
const backoff = new Map<string, number>()

function connectStream(relay: Relay) {
  if (!relay.account || live.has(relay.id) || !app.online) return
  const url = relay.url.replace(/^http/, 'ws') + `/v${apiVersion(relay.info)}/stream`
  let ws: WebSocket
  try {
    ws = new WebSocket(url)
  } catch {
    return
  }
  ws.binaryType = 'arraybuffer'
  const l: Live = { ws, requestId: '' }
  live.set(relay.id, l)
  app.streams[relay.id] = 'connecting'
  ws.onopen = async () => {
    try {
      const id = await identity()
      const subBody = relay.resumeToken ? { resume_token: relay.resumeToken } : {}
      const req = await core<{ blob: string; request_id: string }>('control_request', { identity: id, relay: relay.info, op: Op.subscribe, body: subBody, now: now() })
      l.requestId = req.request_id
      ws.send(fromHex(req.blob))
    } catch {
      ws.close()
    }
  }
  ws.onmessage = (ev) =>
    void inLane(relay.id, async () => {
      const id = await identity()
      const out = await core<{ status: number; status_name: string; body: { items: FetchItem[]; prekeys_left?: number } }>('control_response', {
        identity: id,
        relay: relay.info,
        op: Op.subscribe,
        request_id: l.requestId,
        blob: toHex(ev.data as ArrayBuffer),
      })
      if (out.status !== 0) {
        ws.close()
        return
      }
      // SPT/1.1 §12.1: carry the relay's fresh resume token opaquely.
      const rt = (out.body as { resume_token?: string }).resume_token
      if (rt) relay.resumeToken = rt
      app.streams[relay.id] = 'live'
      backoff.delete(relay.id)
      relay.syncError = undefined
      relay.lastSync = now()
      await handleItems(relay, id, out.body.items)
      if (poolNeedsWork(out.body.prekeys_left, relay)) void replenish(relay, id, true).catch(() => {})
      else void replenish(relay, id)
      if (out.body.prekeys_left === undefined) void reconcilePrekeys(relay, id).catch(() => {})
    }).catch(() => ws.close())
  ws.onclose = () => {
    if (live.get(relay.id) === l) live.delete(relay.id)
    app.streams[relay.id] = 'offline'
    if (l.closedByUs) return
    // Reconnect with capped, jittered backoff.
    const wait = Math.min((backoff.get(relay.id) ?? 500) * 2, 30_000)
    backoff.set(relay.id, wait)
    setTimeout(() => {
      const r = relayById(relay.id)
      if (r) connectStream(r)
    }, wait * (0.75 + Math.random() * 0.5))
  }
}

function disconnectStream(relayId: string) {
  const l = live.get(relayId)
  if (!l) return
  l.closedByUs = true
  l.ws.close()
  live.delete(relayId)
}

// ---------------------------------------------------------------------------
// Outbox (§15): transient failures retry by themselves until expiry.
// ---------------------------------------------------------------------------

const TRANSIENT = new Set(['PREKEYS_EXHAUSTED', 'QUEUE_FULL', 'UNREACHABLE', 'TRANSPORT', 'RATE_LIMITED', 'INTERNAL_ERROR', 'ERROR', 'FAILED'])
const RETRY_STEPS = [5, 15, 60, 300, 900, 3600]

/** Marks a failed attempt: transient ones are rescheduled, others fail. */
function scheduleRetry(m: Message, e: unknown) {
  const status = e instanceof RelayError ? e.status : 'ERROR'
  m.detail = e instanceof Error ? e.message : String(e)
  m.attempts = (m.attempts ?? 0) + 1
  if (TRANSIENT.has(status) && now() - m.at < MESSAGE_TTL) {
    m.state = 'waiting'
    // A missing prekey means the recipient's device is merely offline: it
    // replenishes the moment it syncs, so poll briskly instead of backing
    // off to an hour and delivering stale news.
    const step = status === 'PREKEYS_EXHAUSTED' ? Math.min(RETRY_STEPS[m.attempts - 1] ?? 60, 60) : RETRY_STEPS[Math.min(m.attempts - 1, RETRY_STEPS.length - 1)]
    m.nextTry = now() + step
  } else {
    m.state = 'failed'
    m.nextTry = undefined
    if (TRANSIENT.has(status)) m.detail = 'Gave up after seven days without delivery.'
  }
}

let flushing = false
async function flushOutbox(force = false) {
  if (flushing || !app.online) return
  flushing = true
  try {
    for (const conv of Object.values(app.vault.conversations)) {
      for (const m of conv.messages) {
        if (m.from !== 'me' || m.state !== 'waiting') continue
        if (!force && (m.nextTry ?? 0) > now()) continue
        if (conv.groupId) await retryGroup(conv.id, m.id)
        else await retry(conv.id, m.id)
      }
    }
  } finally {
    flushing = false
  }
}

async function rejectedId(envelopeHex: string): Promise<string | null> {
  return core<string>('envelope_id', { envelope: envelopeHex })
}

async function replenish(relay: Relay, id: Identity, force = false) {
  const acct = relay.account!
  acct.prekeys = acct.prekeys.filter((p) => p.expires_at > now())
  // A forced run answers "the relay says this device has no usable prekey"
  // - a claim that contradicts the local count by definition. Trust the
  // relay: generate a full pool no matter what the local count claims,
  // otherwise 100 - 100 = 0 records upload and nothing is healed.
  const want = force ? PREKEY_TARGET : Math.max(0, PREKEY_TARGET - acct.prekeys.length)
  if (!force && acct.prekeys.length >= PREKEY_LOW_WATER) return
  const { keep, records } = await makePrekeys(id, want)
  // Save private halves before publishing public ones.
  acct.prekeys.push(...keep)
  await persist()
  await control(id, relay.info, relay.url, Op.prekeyUpload, { records })
}

// Last self-lookup per relay, so the reconcile below runs at most once a
// minute rather than on every sync tick.
const prekeyChecked = new Map<string, number>()

/** Compares the relay's directory view of THIS device against the local
 * prekey count. The relay expires prekeys on its own clock and may drop
 * them outright (store churn, restores); a device that trusts its local
 * count never re-uploads, its directory entry stays prekey-less, and
 * nothing can be sealed to it ever again. The lookup is the truth. */
async function reconcilePrekeys(relay: Relay, id: Identity, urgent = false) {
  const acct = relay.account!
  const last = prekeyChecked.get(relay.id) ?? 0
  if (!urgent && now() - last < 60) return
  prekeyChecked.set(relay.id, now())
  try {
    const b = await lookup(relay, `${acct.username}@${relay.host}`)
    const mine = b.devices.find((d) => d.device_id === id.device_id)
    if (mine && !mine.prekey_spki) void replenish(relay, id, true).catch(() => {})
  } catch {
    /* the next sync tries again */
  }
}

// ---------------------------------------------------------------------------

export async function eraseEverything() {
  if (syncTimer) clearInterval(syncTimer)
  syncTimer = null
  for (const id of [...live.keys()]) disconnectStream(id)
  await eraseVault()
  location.reload()
}

// Internals the call engine (calls.svelte.ts) builds on.
export const callSupport = {
  identity: () => identity(),
  lookup: (relay: Relay, address: string) => lookup(relay, address),
  persist: () => persist(),
  conversationFor: (relayId: string, contactId: string) => conversationFor(relayId, contactId),
  /** Appends a call record to a 1:1 conversation. */
  event(relayId: string, contactId: string, text: string, at = now()) {
    const conv = conversationFor(relayId, contactId)
    conv.messages.push({ id: `event-${crypto.randomUUID()}`, from: 'event', text, at, state: 'received' })
    conv.updatedAt = Math.max(conv.updatedAt, at)
  },
  /** Appends a call record to a group conversation. */
  groupEvent(groupId: string, text: string, at = now()) {
    const g = app.vault.groups[groupId]
    if (g) groupEvent(g, text, at)
  },
  /** Registers the verified sender of a call as a contact, exactly as a
   * letter from them would, so the call shows who it is (§6, §31). */
  async knowSender(relay: Relay, item: FetchItem, accountId: string) {
    const contact = upsertContact(relay, accountId, item.sender_root_spki, item.sender_username)
    await ingestProfile(relay, contact, item.sender_profile)
    return contact
  },
  consumePrekey(relay: Relay, ski: string | null) {
    if (relay.account && ski) relay.account.prekeys = relay.account.prekeys.filter((p) => p.ski !== ski)
  },
}
