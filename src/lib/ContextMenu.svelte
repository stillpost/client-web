<script lang="ts">
  // A floating menu in the app's own voice, standing in for the browser's.
  // Text fields keep the native menu — paste lives there.
  export type MenuItem =
    | { label: string; run: () => void; danger?: boolean }
    | { row: { label: string; picked?: boolean; run: () => void }[] }
    | { sep: true }

  let { x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void } = $props()

  let el = $state<HTMLDivElement>()

  $effect(() => {
    // Keep the menu on screen: flip above the cursor when it would spill
    // past the bottom edge.
    if (el) {
      const r = el.getBoundingClientRect()
      if (y + r.height > window.innerHeight - 8) el.style.top = `${Math.max(8, y - r.height)}px`
      if (x + r.width > window.innerWidth - 8) el.style.left = `${Math.max(8, window.innerWidth - r.width - 8)}px`
    }
    const press = (e: PointerEvent) => {
      if (!el?.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const gone = () => onClose()
    document.addEventListener('pointerdown', press, { capture: true })
    document.addEventListener('keydown', esc)
    window.addEventListener('resize', gone)
    window.addEventListener('scroll', gone, { capture: true })
    return () => {
      document.removeEventListener('pointerdown', press, { capture: true })
      document.removeEventListener('keydown', esc)
      window.removeEventListener('resize', gone)
      window.removeEventListener('scroll', gone, { capture: true })
    }
  })

  function pick(item: Extract<MenuItem, { label: string }>) {
    onClose()
    item.run()
  }
  function pickRow(r: { label: string; run: () => void }) {
    onClose()
    r.run()
  }
</script>

<div class="menu" bind:this={el} style:left="{x}px" style:top="{y}px" role="menu">
  {#each items as item, i (i)}
    {#if 'sep' in item}
      <hr />
    {:else if 'row' in item}
      <!-- Reactions sit in one horizontal strip, Telegram-style, above the
           text actions instead of one noisy menu line each. -->
      <div class="emoji-row">
        {#each item.row as r (r.label)}
          <button class="emoji" class:picked={r.picked} role="menuitemradio" aria-checked={!!r.picked} aria-label={r.label} onclick={() => pickRow(r)}>{r.label}</button>
        {/each}
      </div>
    {:else}
      <button class="item" class:danger={item.danger} role="menuitem" onclick={() => pick(item)}>{item.label}</button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 80;
    min-width: 11rem;
    padding: 0.3rem;
    border-radius: 10px;
    background: var(--sheet);
    border: 1px solid var(--rule-strong);
    box-shadow: 0 10px 32px rgb(10 12 24 / 0.28);
    display: grid;
    gap: 1px;
  }
  .item {
    display: block;
    width: 100%;
    text-align: left;
    padding: 0.42rem 0.65rem;
    border: none;
    border-radius: 7px;
    background: none;
    font-size: var(--t-sm);
    color: var(--ink);
    cursor: pointer;
  }
  .item:hover {
    background: var(--patina-wash);
  }
  .item.danger {
    color: var(--wax);
  }
  .item.danger:hover {
    background: var(--wax-wash);
  }
  hr {
    border: none;
    border-top: 1px solid var(--rule);
    margin: 0.25rem 0.4rem;
  }
  .emoji-row {
    display: flex;
    gap: 0.15rem;
    padding: 0.15rem 0.2rem 0.35rem;
    border-bottom: 1px solid var(--rule);
    margin-bottom: 0.25rem;
  }
  .emoji {
    border: none;
    background: none;
    font-size: 1.25rem;
    line-height: 1;
    padding: 0.25rem 0.3rem;
    border-radius: 7px;
    cursor: pointer;
  }
  .emoji:hover {
    background: var(--patina-wash);
  }
  .emoji.picked {
    background: var(--patina-wash);
    box-shadow: inset 0 0 0 1.5px var(--patina);
  }
</style>
