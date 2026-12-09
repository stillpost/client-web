// Descriptor badges (SPECIFICATION-1.1 §2.4): what the relay ADVERTISES
// versus what this client USES, both in registry terms only. The
// advertisement is version groups — SPT/1, then SPT/1.1 when the
// descriptor carries capability codes (the capability framework is a 1.1
// feature, so its codes group under SPT/1.1) — each holding its
// capability chips. Greyed out = advertised but not used by this client.

export const WIRE_ID = 'SPT/1'

/** Capability codes assigned by SPECIFICATION-1.1 §2.1, Appendix A.6. */
export const CAPABILITY_NAMES: Record<number, string> = {
  1: 'NOTE_TO_SELF_SYNC',
  2: 'DEVICE_REVOCATION',
  3: 'PRIMARY_RELAY',
}

export function capabilityName(code: number): string {
  return CAPABILITY_NAMES[code] ?? `capability ${code}`
}

/** Capability codes this client implements (§2.3). Grows as slices land. */
export const CLIENT_CAPABILITIES = [1, 2, 3]

/** The minor version whose additions the capability framework carries.
 * A future SPT/2 joins this list only when the wire defines how a relay
 * declares it. */
const MINOR_VERSIONS = ['SPT/1.1']

/** One capability chip inside a version group. */
export interface CapabilityBadge {
  code: number
  name: string
  /** The relay advertises it (always true inside a group). */
  advertised: boolean
  /** This client implements it (§2.4: green check vs greyed cross). */
  used: boolean
}

/** One version-level badge row. */
export interface VersionBadge {
  name: string
  /** The relay advertises this version (SPT/1 always; a minor group only
   * when its descriptor carries additions for it). */
  advertised: boolean
  /** This client uses the protocol at this level: SPT/1 always; a minor
   * version when the client implements the feature set. */
  used: boolean
  /** Capabilities the relay advertises at this level (empty for SPT/1
   * today: the frozen 1.0 registry assigns none). */
  capabilities: CapabilityBadge[]
}

/** The badge model for a relay's descriptor: version groups in registry
 * order, each with the advertised capabilities nested. */
export function relayBadges(caps?: number[]): VersionBadge[] {
  const out: VersionBadge[] = [
    {
      name: WIRE_ID,
      advertised: true,
      used: true,
      capabilities: [],
    },
  ]
  const codes = caps ?? []
  for (const minor of MINOR_VERSIONS) {
    // Today only the 1.1 framework exists; when more minor versions
    // carry capabilities, filter codes by the version that assigned them.
    if (codes.length === 0) continue
    out.push({
      name: minor,
      advertised: true,
      used: true,
      capabilities: codes.map((code) => ({
        code,
        name: capabilityName(code),
        advertised: true,
        used: CLIENT_CAPABILITIES.includes(code),
      })),
    })
  }
  return out
}
