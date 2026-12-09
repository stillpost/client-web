<script lang="ts">
  // An identity chip: a Stillcode (the Stillpost mark's own scannable shape)
  // drawn from an identity's fingerprint. The ring and cells carry one ink,
  // the dot and waves another; your own account always gets the brand pair.
  // At this size it is a recognisable face, not something to scan: the large
  // Stillcode under Settings is the one to point a camera at. Pair choice
  // lives in postmark.ts.
  import { postmarkSpec } from './postmark'
  import { stillcodeSvg, chipBytes, KIND_FINGERPRINT } from './stillcode'

  let { id, size = 40, label = '', self = false }: { id: string; size?: number; label?: string; self?: boolean } = $props()

  const cache = new Map<string, string>()
  let svg = $state('')

  $effect(() => {
    const spec = postmarkSpec(id, self)
    const key = `${id}|${size}|${self}|${label}`
    const hit = cache.get(key)
    if (hit !== undefined) {
      svg = hit
      return
    }
    let live = true
    stillcodeSvg(KIND_FINGERPRINT, chipBytes(id), {
      ring: `var(--pm-${spec.ring})`,
      accent: `var(--pm-${spec.wave})`,
      size,
      waves: size >= 24 ? 'short' : 'none',
      label: label || undefined,
    })
      .then((s) => {
        cache.set(key, s)
        if (live) svg = s
      })
      .catch(() => {})
    return () => {
      live = false
    }
  })
</script>

<div class="postmark" style:width="{size}px">{@html svg}</div>

<style>
  .postmark {
    flex: none;
    display: block;
    line-height: 0;
    min-height: 1px;
  }
</style>
