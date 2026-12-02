<script lang="ts">
  // A cancellation postmark drawn deterministically from an identity's
  // fingerprint. It's a visual fingerprint: the same account always gets the
  // same mark, and a substituted account looks visibly different.
  let { id, size = 40, label = '' }: { id: string; size?: number; label?: string } = $props()

  const inks = ['--pm-0', '--pm-1', '--pm-2', '--pm-3', '--pm-4', '--pm-5'].map((v) => `var(${v})`)

  const b = $derived.by(() => {
    const out: number[] = []
    for (let i = 0; i + 1 < Math.min(id.length, 64); i += 2) out.push(parseInt(id.slice(i, i + 2), 16) || 0)
    while (out.length < 32) out.push(0)
    return out
  })

  // Unique per instance: the same identity often appears several times.
  const uid = $props.id()
  // Two independent inks (ring, cancellation): 30 pairings before shape.
  const ink = $derived(inks[b[0] % inks.length])
  const waveInk = $derived.by(() => {
    const i = b[0] % inks.length
    return inks[(i + 1 + (b[1] % (inks.length - 1))) % inks.length]
  })
  const ticks = $derived(10 + (b[6] % 14))
  const tickAngle = $derived((b[2] / 255) * 360)
  const waves = $derived(3 + (b[3] % 3))
  const freq = $derived(2 + (b[4] % 3))
  const dots = $derived(
    Array.from({ length: 9 }, (_, i) => ((b[5 + (i >> 3)] >> (i & 7)) & 1) === 1 || i === 4),
  )

  // Wavy cancellation lines: run through the ring and off to the right.
  const wavePaths = $derived.by(() => {
    const paths: string[] = []
    const gap = 44 / (waves + 1)
    for (let w = 0; w < waves; w++) {
      const y0 = 28 + gap * (w + 1)
      const amp = 1.6 + (b[8 + w] % 4) * 0.7
      const phase = (b[12 + w] / 255) * Math.PI * 2
      let d = ''
      for (let x = 30; x <= 100; x += 2) {
        const y = y0 + Math.sin((x / 100) * Math.PI * 2 * freq + phase) * amp
        d += `${x === 30 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(2)} `
      }
      paths.push(d)
    }
    return paths
  })
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 100 100"
  role={label ? 'img' : 'presentation'}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
  class="postmark"
>
  <defs>
    <clipPath id="pm-clip-{uid}">
      <rect x="0" y="0" width="100" height="100" rx="22" />
    </clipPath>
  </defs>
  <g clip-path="url(#pm-clip-{uid})">
    <rect width="100" height="100" fill="var(--sheet)" />
    <g stroke={waveInk} fill="none" stroke-linecap="round">
      {#each wavePaths as d}
        <path {d} stroke-width="3" opacity="0.9" />
      {/each}
    </g>
    <g stroke={ink} fill="none" stroke-linecap="round">
      <circle cx="40" cy="50" r="27" stroke-width="3.5" fill="var(--sheet)" />
      <circle cx="40" cy="50" r="20" stroke-width="1.5" opacity="0.6" />
      {#each Array.from({ length: ticks }) as _, i}
        {@const a = ((tickAngle + (360 / ticks) * i) * Math.PI) / 180}
        <line
          x1={40 + Math.cos(a) * 21.5}
          y1={50 + Math.sin(a) * 21.5}
          x2={40 + Math.cos(a) * 25}
          y2={50 + Math.sin(a) * 25}
          stroke-width="1.6"
        />
      {/each}
    </g>
    <g fill={ink}>
      {#each dots as on, i}
        {#if on}
          <circle cx={33 + (i % 3) * 7} cy={43 + Math.floor(i / 3) * 7} r="2.4" />
        {/if}
      {/each}
    </g>
  </g>
</svg>

<style>
  .postmark {
    flex: none;
    display: block;
  }
</style>
