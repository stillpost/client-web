<script module lang="ts">
  // Registry-term badges (SPECIFICATION-1.1 §2.4): what the relay
  // advertises versus what this client uses, formal names only. Version
  // groups stand alone; a group with capabilities expands on click to
  // show them, each marked green (this client uses it) or greyed cross.
  import { relayBadges, type VersionBadge } from './capabilities'
</script>

<script lang="ts">
  let { caps = undefined }: { caps?: number[] } = $props()

  let open: Record<string, boolean> = $state({})
  const toggle = (name: string) => {
    open[name] = !open[name]
  }
  const hasCaps = (b: VersionBadge) => b.capabilities.length > 0
</script>

<div class="caps" role="list">
  {#each relayBadges(caps) as b, i (i)}
    <div class="group" role="group">
      {#if hasCaps(b)}
        <button
          type="button"
          class="cap btn-chip"
          class:used={b.used}
          class:wire
          class:open={open[b.name]}
          role="listitem"
          aria-expanded={!!open[b.name]}
          title="Click to show the capabilities this relay advertises"
          onclick={() => toggle(b.name)}
        >
          <svg class="mark" viewBox="0 0 16 16" aria-hidden="true">
            {#if b.used}
              <path d="M3 8.5 6.5 12 13 4.5" />
            {:else}
              <path d="M4.5 4.5 11.5 11.5 M11.5 4.5 4.5 11.5" />
            {/if}
          </svg>{b.name}
          <svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.5 8 10.5 12 6.5" /></svg>
        </button>
        {#if open[b.name]}
          {#each b.capabilities as c (c.code)}
            <span class="cap sub" class:used={c.used} role="listitem" title={c.used ? 'This client uses this capability' : 'This client does not implement this capability'}>
              <svg class="mark" viewBox="0 0 16 16" aria-hidden="true">
                {#if c.used}
                  <path d="M3 8.5 6.5 12 13 4.5" />
                {:else}
                  <path d="M4.5 4.5 11.5 11.5 M11.5 4.5 4.5 11.5" />
                {/if}
              </svg>{c.name}
            </span>
          {/each}
        {/if}
      {:else}
        <span class="cap" class:used={b.used} role="listitem" title={b.used ? 'This client uses this protocol version' : 'This client does not use this protocol version'}>
          <svg class="mark" viewBox="0 0 16 16" aria-hidden="true">
            {#if b.used}
              <path d="M3 8.5 6.5 12 13 4.5" />
            {:else}
              <path d="M4.5 4.5 11.5 11.5 M11.5 4.5 4.5 11.5" />
            {/if}
          </svg>{b.name}
        </span>
      {/if}
    </div>
  {/each}
</div>

<style>
  .caps {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 6px;
  }
  .group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .cap {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--mono);
    font-size: 11.5px;
    letter-spacing: 0.02em;
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid var(--line-dim, color-mix(in oklab, var(--text) 22%, transparent));
    color: var(--text-dim, color-mix(in oklab, var(--text) 55%, transparent));
    background: none;
  }
  .cap.used {
    border-color: color-mix(in oklab, var(--ok, #2fa46b) 45%, transparent);
    color: var(--text);
  }
  .cap.sub {
    margin-left: 2px;
  }
  .btn-chip {
    cursor: pointer;
  }
  .btn-chip.open {
    background: color-mix(in oklab, var(--text) 7%, transparent);
  }
  .mark {
    width: 11px;
    height: 11px;
    flex: none;
  }
  .mark path {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cap.used .mark {
    color: var(--ok, #2fa46b);
  }
  .chev {
    width: 10px;
    height: 10px;
    flex: none;
    opacity: 0.55;
    transition: transform 120ms ease;
  }
  .btn-chip.open .chev {
    transform: rotate(180deg);
  }
</style>
