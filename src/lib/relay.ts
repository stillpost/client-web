// Relay transport. Requests and responses are SPT envelopes built and
// verified by the core; HTTP status only signals transport failure (§9.8).
import { core, fromHex, now, toHex } from './core'
import type { DeviceKeys, Identity, RelayInfo } from './types'

export class RelayError extends Error {
  constructor(
    public status: string,
    message: string,
    /** Structured detail some statuses carry (PROFILE_REJECTED: reason, keys). */
    public detail?: any,
  ) {
    super(message)
  }
}

/** Normalizes user input like "relay.example.org" into a base URL. */
export function normalizeUrl(input: string): string {
  let s = input.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(s)) {
    const local = /^(localhost|127\.|\[::1\])/i.test(s)
    s = (local ? 'http://' : 'https://') + s
  }
  return new URL(s).origin
}

export async function fetchDescriptor(baseUrl: string): Promise<RelayInfo> {
  let res: Response
  try {
    // Bootstrap: the unversioned path works on every relay regardless of
    // which major versions it serves; the descriptor's own version field
    // (label 0) then says which endpoint namespace to talk. Older relays
    // answer only on /v1/descriptor.
    res = await fetch(`${baseUrl}/descriptor`)
    if (res.status === 404) res = await fetch(`${baseUrl}/v1/descriptor`)
  } catch {
    throw new RelayError('UNREACHABLE', `Couldn't reach ${baseUrl}. Check the address and that the relay is running.`)
  }
  if (!res.ok) throw new RelayError('UNREACHABLE', `${baseUrl} answered ${res.status}. It doesn't look like a Stillpost relay.`)
  const descriptor = toHex(await res.arrayBuffer())
  try {
    return await core<RelayInfo>('verify_descriptor', { descriptor, now: now() })
  } catch (e) {
    throw new RelayError('UNTRUSTED_SERVER', `This relay's identity document failed verification: ${String(e)}`)
  }
}

/** The endpoint namespace for this relay's protocol version: a relay that
 * speaks major v answers under /v<v>/..., defaulting to /v1 for relays
 * pinned before descriptors carried a version. */
export function apiVersion(relay: RelayInfo): number {
  return relay.version && relay.version >= 1 ? Math.floor(relay.version) : 1
}

const messages: Record<string, string> = {
  ACCOUNT_NOT_FOUND: 'No account with that address on this relay.',
  SERVER_MISMATCH: 'That address belongs to a different relay. Add that relay and create an account there to write to its members.',
  PREKEYS_EXHAUSTED: 'The recipient has no fresh keys right now. The letter will go once they come back online.',
  USERNAME_UNAVAILABLE: 'Someone on this relay already has that handle. Pick another.',
  QUEUE_FULL: 'The recipient’s mailbox on this relay is full. The letter will go once they collect their mail.',
  PROFILE_REJECTED: 'The relay refused this profile.',
  RATE_LIMITED: 'The relay is asking you to slow down. Try again in a minute.',
  DEVICE_REVOKED: 'This device has been revoked for this account.',
  PAIRING_NOT_FOUND: 'That pairing code is wrong or has expired. Start again on the device that has your account.',
}

export async function control<T = any>(
  identity: Identity | DeviceKeys,
  relay: RelayInfo,
  base: string,
  op: number,
  body: Record<string, unknown> = {},
): Promise<T> {
  const req = await core<{ blob: string; request_id: string }>('control_request', { identity, relay, op, body, now: now() })
  let res: Response
  try {
    res = await fetch(`${base}/v${apiVersion(relay)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: fromHex(req.blob),
    })
  } catch {
    throw new RelayError('UNREACHABLE', `Couldn't reach ${base}.`)
  }
  if (!res.ok) throw new RelayError('TRANSPORT', `The relay rejected the request (HTTP ${res.status}).`)
  const out = await core<{ status: number; status_name: string; body: T }>('control_response', {
    identity,
    relay,
    op,
    request_id: req.request_id,
    blob: toHex(await res.arrayBuffer()),
  })
  if (out.status !== 0) throw new RelayError(out.status_name, messages[out.status_name] ?? `The relay answered ${out.status_name}.`, out.body)
  return out.body
}
