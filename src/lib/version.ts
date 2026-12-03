/** The running web client's version. Bump it together with
 * `public/changelog.json` so the update prompt can name the release. */
export const APP_VERSION = '0.2.6'

/** True when a is a newer release than b. Versions are x.y.z strings;
 * numeric parts compare numerically, so 0.2.10 > 0.2.9. */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}
