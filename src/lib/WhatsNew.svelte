<script lang="ts">
  // "What's new": the shipped changelog, newest first.
  import { APP_VERSION } from './version'

  let { onDone }: { onDone: () => void } = $props()

  let entries = $state<{ version: string; date: string; items: string[] }[]>([])
  let error = $state(false)

  $effect(() => {
    fetch(`/changelog.json?t=${Date.now()}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => (entries = d.entries ?? []))
      .catch(() => (error = true))
  })

  const fresh = (v: string) => v === APP_VERSION
  const when = (d: string) => {
    const t = new Date(d + 'T00:00:00')
    return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
  }
</script>

<div class="whatsnew">
  <h2>What's new</h2>
  {#if error}
    <p class="muted">The changelog didn't load. The app itself is fine.</p>
  {:else}
    {#each entries as e (e.version)}
      <section class:current={fresh(e.version)}>
        <header>
          <h3>Version {e.version}{#if fresh(e.version)}<span class="tag">yours</span>{/if}</h3>
          <span class="muted small">{when(e.date)}</span>
        </header>
        <ul>
          {#each e.items as item (item)}
            <li>{item}</li>
          {/each}
        </ul>
      </section>
    {/each}
  {/if}
  <div class="row">
    <button class="btn" onclick={onDone}>Close</button>
  </div>
</div>

<style>
  .whatsnew {
    display: grid;
    gap: 1.1rem;
    max-width: 34rem;
  }
  h2 {
    font-size: var(--t-lg);
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  section {
    display: grid;
    gap: 0.6rem;
    padding: 1rem 1.1rem 1.1rem;
    border: 1px solid var(--rule);
    border-radius: var(--radius-s);
  }
  section.current {
    border-color: var(--patina);
    background: var(--patina-wash);
  }
  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    padding-right: 0.75rem; /* clear the scrollbar track */
  }
  h3 {
    font-size: var(--t-base);
    font-weight: 650;
  }
  .tag {
    margin-left: 0.5rem;
    padding: 0.1rem 0.5rem;
    border-radius: 999px;
    background: var(--patina);
    color: #fff;
    font-size: var(--t-xs);
    font-weight: 700;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.45rem;
  }
  li {
    padding-left: 1.1rem;
    position: relative;
    font-size: var(--t-sm);
    line-height: 1.5;
  }
  li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.55em;
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 50%;
    border: 1.5px solid var(--patina);
  }
  .row {
    display: flex;
    gap: 0.6rem;
  }
  .small {
    font-size: var(--t-sm);
  }
</style>
