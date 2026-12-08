<script module lang="ts">
  // Registry-term badges (SPECIFICATION-1.1 §2.4): the wire identifier
  // plus one chip per advertised capability code, formal names only.
  import { relayBadges, clientUses } from './capabilities'
</script>

<script lang="ts">
  let { caps = undefined, showClient = false }: { caps?: number[]; showClient?: boolean } = $props()
</script>

<div class="caps" role="list">
  {#each relayBadges(caps) as b (b)}
    <span class="cap" role="listitem">{b}</span>
  {/each}
</div>
{#if showClient}
  <p class="client-uses muted small">
    This client will use: {clientUses(caps).join(' · ')}
  </p>
{/if}

<style>
  .caps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .cap {
    font-family: var(--mono, ui-monospace, monospace);
    font-size: 0.72rem;
    letter-spacing: 0.04em;
    padding: 2px 8px;
    border: 1px solid var(--line, #ccc);
    border-radius: 999px;
    color: var(--muted, #666);
    background: var(--panel, transparent);
    white-space: nowrap;
  }
  .client-uses {
    margin-top: 6px;
  }
</style>
