// Descriptor capability codes (SPECIFICATION-1.1 §2.1, Appendix A.6).
// Display is in registry terms only (§2.4): known codes render their
// registry name, unrecognised codes render as `capability <n>` — never an
// invented feature name.

export const WIRE_ID = 'SPT/1'

/** Capability codes assigned by SPECIFICATION-1.1 §2.1. */
export const CAPABILITY_NAMES: Record<number, string> = {
  1: 'NOTE_TO_SELF_SYNC',
  2: 'DEVICE_REVOCATION',
  3: 'PRIMARY_RELAY',
}

/** Capability codes this client implements. Grows as slices land; 3
 * (PRIMARY_RELAY) rode in with the §9 publish/parse work. */
export const CLIENT_CAPABILITIES = [1, 2, 3]

export function capabilityName(code: number): string {
  return CAPABILITY_NAMES[code] ?? `capability ${code}`
}

/** One badge in a relay's row: the wire identifier or a capability chip. */
export interface RelayBadge {
  name: string
  /** The wire identifier itself (no icon). */
  wire: boolean
  /** §2.4: the client implements this capability, so it will use it. */
  used: boolean
}

/** Relay badges: the wire identifier plus each advertised capability,
 * each marked with whether this client implements it. */
export function relayBadges(caps?: number[]): RelayBadge[] {
  const out: RelayBadge[] = [{ name: WIRE_ID, wire: true, used: true }]
  for (const c of caps ?? []) {
    out.push({ name: capabilityName(c), wire: false, used: CLIENT_CAPABILITIES.includes(c) })
  }
  return out
}
