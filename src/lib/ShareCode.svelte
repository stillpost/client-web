<script lang="ts">
  // One place that shows something to be scanned: a Stillcode by default, a
  // QR on request (or when the text will not fit a Stillcode). Both carry the
  // same text, and Stillpost's camera reads either.
  import { qrWithMark } from './qr'
  import { codeForText } from './stillcode'

  let {
    text,
    size = 220,
    pixelSize = 5,
    label = 'Code to scan',
  }: { text: string; size?: number; pixelSize?: number; label?: string } = $props()

  const KEY = 'sp-code-mode'
  const stored = (() => {
    try {
      return localStorage.getItem(KEY)
    } catch {
      return null
    }
  })()
  let qrMode = $state(stored === 'qr')
  let svg = $state('')
  let fits = $state(true)

  function choose(qr: boolean) {
    qrMode = qr
    try {
      localStorage.setItem(KEY, qr ? 'qr' : 'seal')
    } catch {
      /* a convenience only */
    }
  }

  $effect(() => {
    let live = true
    fits = true
    if (!text) {
      svg = ''
      return
    }
    codeForText(text, { ring: '#232746', accent: '#2e8b7a', size, waves: 'long', label })
      .then((s) => live && (svg = s))
      .catch(() => live && ((fits = false), (svg = '')))
    return () => {
      live = false
    }
  })

  const showQr = $derived(qrMode || !fits)
</script>

{#if text}
  <div class="share">
    {#if showQr}
      <div class="qr" aria-label="{label} (QR)">{@html qrWithMark(text, { pixelSize, border: 2 })}</div>
    {:else}
      <div class="seal" style:min-height="{size}px">{@html svg}</div>
    {/if}
    {#if fits}
      <button type="button" class="btn quiet small-btn" onclick={() => choose(!showQr)}>{showQr ? 'Show Stillcode instead' : 'Show QR instead'}</button>
    {:else}
      <p class="muted small">Too long for a Stillcode, so this is a QR.</p>
    {/if}
  </div>
{/if}

<style>
  .share {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
  }
  /* On white whatever the theme: a camera reads dark ink on light paper best. */
  .seal {
    display: flex;
    justify-content: center;
    line-height: 0;
    padding: 0.75rem;
    background: #fff;
    border-radius: 1rem;
  }
  /* A QR needs a light quiet zone whatever the theme. */
  .qr {
    background: #fff;
    padding: 0.75rem;
    border-radius: 0.75rem;
    line-height: 0;
  }
  /* The generated SVG has only a viewBox; without a width it collapses to nothing. */
  .qr :global(.qr-wrap) {
    display: block;
    width: min(14rem, 70vw);
  }
  .qr :global(.qr-svg svg) {
    width: 100%;
    height: auto;
  }
</style>
