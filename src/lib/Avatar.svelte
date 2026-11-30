<script lang="ts">
  // A published picture when one is verified, otherwise the identity
  // postmark. When a picture shows, a small postmark stays on it, because the
  // picture is self-asserted and the postmark is the key-derived identity.
  import Postmark from './Postmark.svelte'

  let { id, url, size = 40, stamp = true, label = '' }: { id: string; url?: string; size?: number; stamp?: boolean; label?: string } = $props()
</script>

{#if url}
  <span class="avatar" style:width="{size}px" style:height="{size}px">
    <img src={url} alt={label} width={size} height={size} draggable="false" />
    {#if stamp && size >= 36}
      <span class="stamp" aria-hidden="true"><Postmark {id} size={Math.round(size * 0.42)} /></span>
    {/if}
  </span>
{:else}
  <Postmark {id} {size} {label} />
{/if}

<style>
  .avatar {
    position: relative;
    display: inline-block;
    flex: none;
  }
  img {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
    background: var(--fog);
  }
  .stamp {
    position: absolute;
    right: -12%;
    bottom: -10%;
    display: grid;
    place-items: center;
    padding: 1px;
    border-radius: 50%;
    background: var(--sheet);
    line-height: 0;
  }
</style>
