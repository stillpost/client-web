// The identity postmark. A postmark is a person; the folded-paper mark is the
// app. So this mark keeps one shape: a ring, a tick edge, a 3x3 dot field and
// three cancellation waves. An account shows up in one of six ink pairs and in
// its dot pattern, nowhere else.
//
// Your own account always gets pair 0, the brand teal, so the brand colour
// stays in the product. Other accounts take the other five pairs.
//
// The same account always gets the same mark, and a substituted account looks
// visibly different. The macOS client mirrors this file byte for byte; change
// both together.

/** ring ink, wave ink */
export const INK_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 3], // teal + sapphire: the brand pair, always your own account
  [0, 2], // blue + rose
  [5, 0], // mauve + blue
  [2, 5], // rose + mauve
  [3, 1], // sapphire + teal
  [4, 2], // amber + rose
]

/** The pair that marks your own account. */
export const SELF_PAIR = 0

/** Dot slots, in the order they fill. Centre first, so no mark looks empty. */
const DOT_ORDER = [4, 0, 8, 2, 6, 1, 3, 5, 7]

export type PostmarkSpec = {
  /** index into INK_PAIRS */
  pair: number
  ring: number
  wave: number
  ticks: number
  tickAngle: number
  /** dot slot indexes that are on, 2 to 4 of them */
  dots: number[]
  wavePhase: number
}

function bytes(id: string): number[] {
  const out: number[] = []
  for (let i = 0; i + 1 < Math.min(id.length, 64); i += 2) {
    out.push(parseInt(id.slice(i, i + 2), 16) || 0)
  }
  while (out.length < 32) out.push(0)
  return out
}

export function postmarkSpec(id: string, self = false): PostmarkSpec {
  const b = bytes(id)
  const pair = self ? SELF_PAIR : b[0] % INK_PAIRS.length
  const [ring, wave] = INK_PAIRS[pair]
  // Two tick counts, not fifteen. A fixed pitch keeps the family together.
  const ticks = b[6] % 2 === 0 ? 14 : 18
  const count = 2 + (b[5] % 3)
  return {
    pair,
    ring,
    wave,
    ticks,
    tickAngle: (b[2] / 255) * 360,
    dots: DOT_ORDER.slice(0, count),
    wavePhase: (b[4] / 255) * Math.PI * 2,
  }
}

/** Full mark, as an SVG string. Colours may be hex or `var(--x)` strings. */
export function postmarkSvg(
  id: string,
  size: number,
  inks: readonly string[],
  opts: { uid: string; self?: boolean; sheet?: string; label?: string },
): string {
  const spec = postmarkSpec(id, opts.self)
  const sheet = opts.sheet ?? 'var(--sheet)'
  const ring = inks[spec.ring]
  const wave = inks[spec.wave]
  // Small marks drop detail before they turn to mud.
  const showTicks = size >= 32
  const showWaves = size >= 24

  const waves: string[] = []
  if (showWaves) {
    for (let w = 0; w < 3; w++) {
      const y0 = 38 + w * 12
      let d = ''
      for (let x = 30; x <= 100; x += 2) {
        const y = y0 + Math.sin((x / 100) * Math.PI * 4 + spec.wavePhase) * 2.4
        d += `${x === 30 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(2)} `
      }
      waves.push(`<path d="${d}" stroke-width="3" opacity="0.9" />`)
    }
  }

  const ticks: string[] = []
  if (showTicks) {
    for (let i = 0; i < spec.ticks; i++) {
      const a = ((spec.tickAngle + (360 / spec.ticks) * i) * Math.PI) / 180
      ticks.push(
        `<line x1="${(40 + Math.cos(a) * 21.5).toFixed(2)}" y1="${(50 + Math.sin(a) * 21.5).toFixed(2)}" ` +
          `x2="${(40 + Math.cos(a) * 25).toFixed(2)}" y2="${(50 + Math.sin(a) * 25).toFixed(2)}" ` +
          `stroke-width="1.6" />`,
      )
    }
  }

  const dots = spec.dots
    .map((i) => `<circle cx="${33 + (i % 3) * 7}" cy="${43 + Math.floor(i / 3) * 7}" r="2.4" />`)
    .join('')

  const clip = `pm-clip-${opts.uid}`
  const role = opts.label ? ` role="img" aria-label="${opts.label}"` : ' aria-hidden="true"'
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}"${role}>` +
    `<defs><clipPath id="${clip}"><rect x="0" y="0" width="100" height="100" rx="22" /></clipPath></defs>` +
    `<g clip-path="url(#${clip})">` +
    `<rect width="100" height="100" fill="${sheet}" />` +
    `<g stroke="${wave}" fill="none" stroke-linecap="round">${waves.join('')}</g>` +
    `<g stroke="${ring}" fill="none" stroke-linecap="round">` +
    `<circle cx="40" cy="50" r="27" stroke-width="3.5" fill="${sheet}" />` +
    `<circle cx="40" cy="50" r="20" stroke-width="1.5" opacity="0.6" />` +
    ticks.join('') +
    `</g>` +
    `<g fill="${ring}">${dots}</g>` +
    `</g></svg>`
  )
}
