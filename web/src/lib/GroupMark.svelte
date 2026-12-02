<script lang="ts">
  // A group's mark: up to three members' pictures or postmarks, overlapped
  // like letters in a stack.
  import { app, profileOf } from './app.svelte'
  import type { Group } from './types'
  import Avatar from './Avatar.svelte'

  let { group, size = 40 }: { group: Group; size?: number } = $props()

  const shown = $derived(
    group.state.members.filter((m) => m.account_id !== app.vault.identity?.account_id).slice(0, 3),
  )
  const small = $derived(Math.round(size * (shown.length > 1 ? 0.62 : 1)))
</script>

<span class="mark" style:width="{size}px" style:height="{size}px" aria-hidden="true">
  {#each shown as m, i (m.account_id)}
    <span class="slot n{shown.length} i{i}" style:width="{small}px" style:height="{small}px">
      <Avatar id={m.account_id} url={profileOf(app.vault.contacts[m.account_id], m.server_id)?.avatarUrl} size={small} stamp={false} />
    </span>
  {/each}
</span>

<style>
  .mark {
    position: relative;
    display: inline-block;
    flex: none;
  }
  .slot {
    position: absolute;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--sheet);
    box-shadow: 0 0 0 2px var(--sheet);
    overflow: hidden;
  }
  .n1 {
    inset: 0;
  }
  .n2.i0 {
    left: 0;
    top: 0;
  }
  .n2.i1 {
    right: 0;
    bottom: 0;
  }
  .n3.i0 {
    left: 0;
    top: 0;
  }
  .n3.i1 {
    right: 0;
    top: 12%;
  }
  .n3.i2 {
    left: 19%;
    bottom: 0;
  }
</style>
