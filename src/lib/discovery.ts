// SPT/1.1 §13 DNS relay discovery. Two TXT records bind an identity host
// to a relay endpoint and back again: `_spt1.<identity>` carries
// `root=`/`endpoint=` (forward), `_spt1.<endpoint>` carries
// `root=`/`serves=` (reverse). DNS is untrusted routing — every parsed
// fact is re-verified against the root-signed descriptor, and any
// failure falls back to plain 1.0 behaviour (the typed host is both
// identity and endpoint). Degradation never errors.

import { normalizeUrl, RelayError } from './relay'
import { core } from './core'

export interface Discovery {
  /** The endpoint origin to connect at. */
  url: string
  /** The identity host: the address domain. */
  host: string
  /** The claimed root fingerprint, when a record carried one. */
  root?: string
  /** Optional display label; shown only after the descriptor matches. */
  label?: string
}

interface ParsedRecord {
  root: string
  endpoint?: string
  serves?: string
  label?: string
}

/** How long one DoH resolver may take before the lookup gives up and
 * the 1.0 fallback applies. Discovery must never hold up onboarding. */
const DOH_TIMEOUT_MS = 2500

/** Session cache of lookups, so a relay-add does not re-walk the same
 * records seconds apart. Entries age out; DNS is not a secret. */
const lookupCache = new Map<string, { at: number; records: string[] }>()
const CACHE_TTL_MS = 10 * 60 * 1000

/** Resolves TXT via DNS-over-HTTPS JSON (Cloudflare and Google raced in
 * parallel — both are untrusted lookups exactly like the OS resolver).
 * Returns one string per TXT record, chunk-joined, or [] on any
 * failure or timeout. */
async function txtRecords(name: string): Promise<string[]> {
  const cached = lookupCache.get(name)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.records
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), DOH_TIMEOUT_MS)
  try {
    const attempts = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'].map(async (base) => {
      const res = await fetch(`${base}?name=${encodeURIComponent(name)}&type=TXT`, {
        headers: { accept: 'application/dns-json' },
        signal: ctl.signal,
      })
      if (!res.ok) throw new Error(String(res.status))
      const j = await res.json()
      if (j.Status !== 0 || !Array.isArray(j.Answer)) return []
      return j.Answer.filter((a: { type?: number }) => a.type === 16).map((a: { data?: string }) =>
        // A TXT answer is one or more quoted 255-octet strings; a record
        // longer than one string arrives as `"part1" "part2"`.
        String(a.data ?? '')
          .split(/"\s+"/)
          .map((s) => s.replace(/^"/, '').replace(/"$/, ''))
          .join(''),
      )
    })
    const results = await Promise.allSettled(attempts)
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.length > 0) {
        lookupCache.set(name, { at: Date.now(), records: r.value })
        return r.value
      }
    }
  } catch {
    /* a timeout or network failure is the 1.0 fallback */
  } finally {
    clearTimeout(timer)
  }
  return []
}

/** The §13.2 lookup walk for a host the user typed. Never throws for
 * absent, malformed, or unreachable DNS: that is the 1.0 fallback. */
export async function discover(input: string): Promise<Discovery> {
  const fallback: Discovery = { url: normalizeUrl(input), host: new URL(normalizeUrl(input)).host }
  let host: string
  try {
    host = new URL(normalizeUrl(input)).host
  } catch {
    return fallback
  }
  let records: string[]
  try {
    records = await txtRecords(`_spt1.${host}`)
  } catch {
    return fallback
  }
  if (records.length === 0) return fallback

  let rec: ParsedRecord | null
  try {
    rec = await core<ParsedRecord | null>('discovery_parse', { records })
  } catch {
    return fallback
  }
  if (!rec) return fallback

  try {
    if (rec.endpoint) {
      // Forward: the typed host is the identity domain. The reverse
      // record must name it back (§13.2 step 2).
      const endpointHost = new URL(rec.endpoint).host
      const back = await reverseCheck(endpointHost, host, rec.root)
      if (back) return { url: rec.endpoint, host, root: rec.root, label: back.label ?? undefined }
      // A missing reverse record is tolerated (§13.2: the walk needs the
      // pair only to confirm; the forward record alone still routes).
      return { url: rec.endpoint, host, root: rec.root }
    }
    if (rec.serves) {
      // Reverse: the typed host is an endpoint; the identity domain is
      // what it serves (§13.2 step 3) — never user@<endpoint>.
      const forward = await forwardCheck(rec.serves, host, rec.root)
      if (forward) return { url: forward.url, host: rec.serves, root: rec.root, label: rec.label ?? undefined }
      // The forward record is required here (§13.2 step 3): without the
      // identity domain's own record, anyone could claim to serve it.
      throw new RelayError(
        'DISCOVERY_MISMATCH',
        `${host} says it serves ${rec.serves}, but ${rec.serves} does not publish a matching record. Refusing to use it under that address.`,
      )
    }
  } catch (e) {
    // Disagreement between the two records is a misconfiguration at
    // best: refuse loudly rather than degrade (§13.2 step 4).
    if (e instanceof RelayError) throw e
    return fallback
  }
  return fallback
}

/** Fetches the reverse record of an endpoint host and checks it names
 * the identity host back with the same root. Returns its label when
 * present; null when no reverse record exists; throws on disagreement. */
async function reverseCheck(endpointHost: string, identity: string, root: string): Promise<{ label?: string } | null> {
  const records = await txtRecords(`_spt1.${endpointHost}`)
  if (records.length === 0) return null
  const rec = await core<ParsedRecord | null>('discovery_parse', { records })
  if (!rec) return null
  if (rec.serves !== identity || rec.root !== root) {
    throw new RelayError(
      'DISCOVERY_MISMATCH',
      `${endpointHost}'s discovery record does not match ${identity}'s. The relay's DNS is misconfigured or untrustworthy.`,
    )
  }
  return { label: rec.label ?? undefined }
}

/** Fetches the forward record of an identity host and checks it points
 * at the endpoint host with the same root. */
async function forwardCheck(identity: string, endpointHost: string, root: string): Promise<{ url: string } | null> {
  const records = await txtRecords(`_spt1.${identity}`)
  if (records.length === 0) return null
  const rec = await core<ParsedRecord | null>('discovery_parse', { records })
  if (!rec) return null
  if (!rec.endpoint || new URL(rec.endpoint).host !== endpointHost || rec.root !== root) {
    throw new RelayError(
      'DISCOVERY_MISMATCH',
      `${identity}'s discovery record does not match ${endpointHost}'s. The relay's DNS is misconfigured or untrustworthy.`,
    )
  }
  return { url: rec.endpoint }
}
