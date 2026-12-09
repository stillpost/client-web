// Local data model. Everything here lives only inside the encrypted vault.

/** Private identity: account root + device keys, as FIPS seeds (hex). */
export interface Identity {
  root_seed: string
  sign_seed: string
  enc_seed: string
  device_id: string
  account_id: string
  root_spki: string
  signing_spki: string
  encryption_spki: string
}

/** Device-only keys (§17.1): enough to sign a pairing request and receive the
 * sealed response, but without the account root. The root arrives during
 * pairing; `account_id` is present only after it is bound. */
export interface DeviceKeys {
  sign_seed: string
  enc_seed: string
  device_id: string
  signing_spki: string
  encryption_spki: string
  account_id?: string
}

/** A relay as verified from its root-signed descriptor and pinned by the user. */
export interface RelayInfo {
  server_id: string
  root_fingerprint: string
  service_signing_spki: string
  service_encryption_spki: string
  base_url: string
  sequence: number
  expires_at: number
  descriptor: string
  /** Profile policy (§31.5). Absent on relays pinned before profiles. */
  profile_policy?: { any_key: boolean; keys: string[]; max_bytes: number }
  /** Web-push VAPID public key (§20, base64url). Empty when the relay
   * does not send wake-up pings. */
  vapid_public_key?: string
  /** Major protocol version the relay speaks (descriptor label 0).
   * Endpoints derive from it: /v1/control, /v2/control, ... */
  version?: number
  /** Optional relay services (descriptor label 12): uint64 codes,
   * 1..63 spec-fixed. Empty when the relay offers none. */
  capabilities?: number[]
}

/** Profile values (§31): text keys, plus the avatar commitment. */
export type ProfileRecords = Record<string, string> & { avatar?: never }
export interface AvatarRef {
  media_type: string
  digest: string // SHA-384 hex
  length: number
}

/** A verified profile as received from a relay. */
export interface ProfileView {
  sequence: number
  issuedAt: number
  text: Record<string, string>
  avatar?: AvatarRef
  /** Verified image as a data: URL, once fetched and digest-checked. */
  avatarUrl?: string
}

export interface Prekey {
  seed: string
  ski: string
  expires_at: number
  /** SPT/1.1 §7.1: the flagged reusable last-resort prekey. One per
   * device, rotated every 24 hours; never consumed on open. */
  last_resort?: boolean
  /** §7.4: set when a rotated-out flagged key moved aside; its private
   * half is kept for the letters' retention window, then dropped. */
  dropped_at?: number
}

export interface Relay {
  id: string // server id
  url: string // URL the user typed, used for transport
  host: string // address host (authority of the relay's base URL)
  info: RelayInfo
  trustedAt: number
  /** The user switched push off for this relay; the browser subscription may
   * still exist (other relays share it), so it is never re-registered here. */
  pushOff?: boolean
  account?: {
    username: string
    prekeys: Prekey[]
    /** §7.4: rotated-out last-resort prekeys, kept only until letters
     * sealed to them could no longer arrive (MESSAGE_TTL). */
    retired?: Prekey[]
    createdAt: number
    // This account's current manifest COSE (hex), kept for the refresh
    // cadence; updated on every successful MANIFEST_UPDATE.
    manifest?: string
    /** This account's published profile on this relay (§31). */
    profile?: ProfileView & { record: string }
    /** Device mirror (§15.9): letters older than this were requested from
     * a sibling device, so a later request doesn't ask for them again. */
    mirrorSince?: number
    /** SPT/1.1 §8: the last generation stored in this account's sync slot;
     * the next write is this + 1. */
    syncGen?: number
  }
  lastSync?: number
  syncError?: string
  /** §2.2 descriptor refresh: last successful re-fetch, unix seconds. */
  descriptorCheckedAt?: number
  /** Set when a re-fetched descriptor presents a different server id —
   * a broken pin. The relay is refused until the user re-trusts it. */
  brokenPin?: string
  /** SPT/1.1 §12.1: the relay's stream resume token, opaque; carried on
   * the next reconnect. In-memory only. */
  resumeToken?: string
  /** SPT/1.1 §12.2: transfer-storage usage probed via QUOTA_GET;
   * undefined until a successful probe. */
  quota?: { used: number; quota: number }
  rejected: number // envelopes that failed verification and were discarded
}

export interface Contact {
  accountId: string
  rootSpki: string
  nickname?: string
  verifiedAt?: number
  /** Note-to-self: this contact is the account's own key holder. */
  self?: boolean
  /** Unix time the account blocked this contact. Their letters are
   * acknowledged and dropped on arrival - never decrypted into view. */
  blockedAt?: number
  /** Relay-scoped addresses: relay id -> username */
  addresses: Record<string, string>
  /** Set when an address we knew now resolves to a different account. */
  identityWarning?: string
  /** Unix time until which this contact last looked typing (ephemeral). */
  typingUntil?: number
  /** Published profiles, per relay: relay id -> highest-sequence view. */
  profiles?: Record<string, ProfileView>
  /** The relay this account prefers (§15.1), read from the signed
   * profile's relay.primary record. Advisory: routing prefers it when
   * we hold an account there, but any shared relay still works. */
  primaryRelay?: { serverId: string; host: string }
}

/** An attachment on a letter (§14). The manifest holds the file key, so
 * it lives only inside the encrypted vault. */
export interface AttachmentRef {
  manifest: Record<string, any>
  locations: { server_id: string; transfer_id: string }[]
  kind: 'image' | 'video' | 'audio' | 'voice' | 'file'
  status: 'preparing' | 'uploading' | 'sent' | 'remote' | 'downloading' | 'ready' | 'failed'
  progress?: number
  /** Chunks already uploaded, per relay id (resume). */
  uploaded?: Record<string, number>
  error?: string
}

export type MessageState = 'sending' | 'sent' | 'waiting' | 'failed' | 'received'

export interface Message {
  id: string // message id (hex); local id for unsent
  from: 'me' | 'them' | 'event'
  /** Group messages: sending account (hex). */
  sender?: string
  text: string
  at: number
  state: MessageState
  detail?: string
  /** Set when this letter travelled over the reduced-secrecy channel
   * (SPT/1.1 §7.3): sealed to a flagged last-resort prekey (sender side)
   * or opened under this device's own flagged prekey (receiver side).
   * Disclosed to the user under the bubble; a sender cannot suppress it. */
  degraded?: boolean
  attachment?: AttachmentRef
  /** Message id (hex) this letter quotes, when it is a reply. */
  replyTo?: string
  /** Outbox (§15): automatic retries for transient failures. */
  attempts?: number
  nextTry?: number
  /** When the peer acknowledged reading this letter (read receipt). */
  readAt?: number
  /** When the author revised this letter's text (edit). */
  editedAt?: number
  /** Withdrawn by the author: content is gone everywhere it reached. */
  retracted?: boolean
  /** emoji -> accounts that reacted (account ids, insertion order). */
  reactions?: Record<string, string[]>
  /** Set on letters that shared a sticker/emoji pack (content type 11). */
  packShare?: { name: string; count: number }
}

export interface Conversation {
  id: string // relay id + ':' + contact account id, or 'group:' + group id
  relayId: string
  contactId: string // '' for groups
  groupId?: string
  messages: Message[]
  unread: number
  /** Read watermark: letters at or before this unix time have been read on
   * some device of the account. Travels between devices with the backfill. */
  readUntil?: number
  updatedAt: number
  /** Unix time the conversation was pinned; pinned chats float to the
   * top of the list, newest first within the pinned block. */
  pinned?: number
  /** Unix time the conversation was archived. Archived conversations
   * leave the main list; a new incoming letter unarchives them. */
  archivedAt?: number
}

// ---------------------------------------------------------------------------
// Groups (extension 1, specification §32.1)
// ---------------------------------------------------------------------------

export interface GroupMember {
  account_id: string
  server_id: string // relay the member is addressed on
  host: string
  username: string
  role: 0 | 1 // 1 = admin
}

export interface GroupState {
  group_id: string
  epoch: number
  prev_hash: string | null
  name: string
  members: GroupMember[]
  created_at: number
}

/** This device's sending chain. Key material stays inside the vault. */
export interface SendingChain {
  group_id: string
  epoch: number
  chain_id: string
  chain_key: string
  iteration: number
  createdAt: number
}

/** A member device's chain, bound to that device (§32.1.4). */
export interface ReceivingChain {
  group_id: string
  epoch: number
  chain_id: string
  chain_key: string
  iteration: number
  owner_account: string
  owner_device: string
  skipped: { i: number; key: string }[]
  receivedAt?: number
}

export interface Group {
  id: string
  relayId: string // where the conversation is shown
  state: GroupState
  payload: string // current state, deterministic CBOR (hex)
  hash: string
  parentPayload?: string // predecessor, for fork resolution
  addedBy?: string
  myChain?: SendingChain
  /** Set when a member was removed: rotate before the next text. */
  needsRotation?: boolean
  chains: Record<string, ReceivingChain>
  /** Last known device IDs per member account, from lookups. */
  devices: Record<string, string[]>
  removed?: boolean
}

/** A group text held until its sender key arrives (§32.1.5). */
export interface HeldText {
  chainId: string
  relayId: string
  item: any
  heldAt: number
}

export interface Vault {
  version: 1
  /** SPT/1.1 §3.1 state ladder: 0 = pre-field vault, 1 = current Boletus
   *  baseline. Absent means 0; a value above CURRENT_STATE_VERSION refuses
   *  to open (loud downgrade refusal, never silent reinterpretation). */
  state_version?: number
  identity?: Identity
  relays: Relay[]
  contacts: Record<string, Contact>
  conversations: Record<string, Conversation>
  groups: Record<string, Group>
  /** Sender keys for groups not yet joined (state may arrive second). */
  orphanChains: ReceivingChain[]
  heldTexts: HeldText[]
  /** Sticker and emoji collections: own (images stored locally) and imported. */
  packs: Pack[]
}

export interface PackItem {
  /** Shortcode for emoji use, display name for stickers. */
  name: string
  role: 'sticker' | 'emoji'
  /** Full attachment manifest: file id, key, digest, size, presentation. */
  manifest: Record<string, any>
  /** Where the ciphertext already sits; own packs upload on first use. */
  locations: { server_id: string; transfer_id: string }[]
}

export interface Pack {
  id: string
  name: string
  /** Own packs keep their plaintext chunks locally; imported ones don't. */
  own: boolean
  items: PackItem[]
}

export const CURRENT_STATE_VERSION = 1

export const emptyVault = (): Vault => ({ version: 1, state_version: CURRENT_STATE_VERSION, relays: [], contacts: {}, conversations: {}, groups: {}, orphanChains: [], heldTexts: [], packs: [] })
