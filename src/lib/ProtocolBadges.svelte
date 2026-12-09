<script module lang="ts">
  // Registry-term badges (SPECIFICATION-1.1 §2.4): the wire identifier
  // plus one chip per advertised capability code, formal names only.
  // Whether this client implements a capability is shown by the chip's
  // icon and colour — a green check (§2.3 client-uses) or a greyed
  // cross — never by invented wording.
  import { relayBadges } from './capabilities'
</script>

<script lang="ts">
  let { caps = undefined }: { caps?: number[] } = $props()
</script>

<div class="caps" role="list">
  {#each relayBadges(caps) as b, i (i)}
    <span class="cap" class:used={b.used} class:wire={b.wire} role="listitem" title={b.used ? 'This client uses this capability' : 'This client does not implement this capability'}>
      <!-- §2.4: the icon marks what this client will use; the wire
           identifier is always in use, so it carries the check too. -->
      <svg class="mark" viewBox="0 0 16 16" aria-hidden="true">
        {#if b.used}
          <path d="M3 8.5 6.5 12 13 4.5" />
        {:else}
          <path d="M4.5 4.5 11.5 11.5 M11.5 4.5 4.5 11.5" />
        {/if}
      </svg>{b.name}
    </span>
  {/each}
</div>

<style>
  .caps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .cap {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--mono);
    font-size: 0.72rem;
    letter-spacing: 0.04em;
    padding: 2px 8px;
    border: 1px solid var(--rule, #ccc);
    border-radius: 999px;
    color: var(--graphite, #666);
    background: var(--sheet, transparent);
    white-space: nowrap;
  }
  .cap.used {
    color: var(--ink, inherit);
    border-color: rgb(from var(--patina) r g b / 0.45);
    background: var(--patina-wash);
  }
  .cap.wire {
    color: var(--ink, inherit);
  }
  .mark {
    width: 10px;
    height: 10px;
    flex: none;
    fill: none;
    stroke: var(--graphite, #999);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cap.used .mark {
    stroke: var(--patina, green);
  }
</style>
