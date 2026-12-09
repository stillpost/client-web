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

/** Capability codes this client implements. Grows as slices land. */
export const CLIENT_CAPABILITIES = [1, 2]

export function capabilityName(code: number): string {
  return CAPABILITY_NAMES[code] ?? `capability ${code}`
}

/** Relay badges: the wire identifier plus each advertised capability. */
export function relayBadges(caps?: number[]): string[] {
  const badges = [WIRE_ID]
  for (const c of caps ?? []) badges.push(capabilityName(c))
  return badges
}

/**
 * What this client will use on a relay advertising `caps` (§2.4): the
 * intersection of the client's implemented capabilities and the set the
 * descriptor advertises. Empty means the client uses SPT/1 alone.
 */
export function clientUses(caps?: number[]): string[] {
  const advertised = new Set(caps ?? [])
  const used = CLIENT_CAPABILITIES.filter((c) => advertised.has(c))
  if (used.length === 0) return [WIRE_ID]
  return [WIRE_ID, ...used.map(capabilityName)]
}
