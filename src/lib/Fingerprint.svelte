<script lang="ts">
  // A fingerprint laid out for comparison: groups of four, six per row,
  // tabular figures so columns line up when two people read them aloud.
  let { hex }: { hex: string } = $props()
  const groups = $derived(hex.match(/.{1,4}/g) ?? [])
</script>

<div class="fp tabular" role="group" aria-label="Fingerprint">
  {#each groups as g}<span>{g}</span>{/each}
</div>

<style>
  .fp {
    display: grid;
    grid-template-columns: repeat(6, auto);
    justify-content: start;
    gap: 0.25rem 0.9rem;
    padding: 0.9rem 1rem;
    border-radius: var(--radius-s);
    background: var(--sheet);
    border: 1px solid var(--rule);
    font-size: var(--t-base);
    font-weight: 550;
  }
  @media (max-width: 420px) {
    .fp {
      grid-template-columns: repeat(4, auto);
    }
  }
</style>
