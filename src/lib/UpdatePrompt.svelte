<script lang="ts">
  // Update prompt: a newer release is out there; the running session can
  // keep going or reload into it. Three ways out — apply now, later, or read
  // what changed first.
  import { update, applyUpdate, dismissUpdate } from './update.svelte'
  import WhatsNew from './WhatsNew.svelte'

  let whatsNew = $state(false)
  let dlg = $state<HTMLDialogElement>()
  $effect(() => {
    // showModal puts the panel in the top layer; the bare `open` attribute
    // leaves it inline, where it lands on top of the composer.
    if (whatsNew && dlg && !dlg.open) dlg.showModal()
  })

  function later() {
    // The prompt returns on the next launch or tab return.
    dismissUpdate()
  }
</script>

{#if update.pending}
  <div class="prompt" role="alertdialog" aria-label="Update available">
    <div class="head">
      <p class="title">Version {update.version ?? ''} is ready</p>
      <button class="x" onclick={later} aria-label="Dismiss">×</button>
    </div>
    {#if update.items.length}
      <ul>
        {#each update.items as item (item)}
          <li>{item}</li>
        {/each}
      </ul>
    {/if}
    <div class="row">
      <button class="btn small-btn" onclick={applyUpdate}>Update now</button>
      {#if update.items.length}
        <button class="btn quiet small-btn" onclick={() => (whatsNew = true)}>What's new</button>
      {/if}
      <button class="btn quiet small-btn" onclick={later}>Later</button>
    </div>
  </div>
{/if}

{#if whatsNew}
  <dialog bind:this={dlg}>
    <div class="dialog-body">
      <WhatsNew onDone={() => (whatsNew = false)} />
    </div>
  </dialog>
{/if}

<style>
  .prompt {
    position: fixed;
    left: 50%;
    bottom: 1.25rem;
    transform: translateX(-50%);
    z-index: 60;
    width: min(30rem, calc(100vw - 2rem));
    padding: 1rem 1.1rem;
    border-radius: var(--radius-m);
    background: var(--sheet);
    border: 1px solid var(--rule-strong);
    box-shadow: 0 12px 40px rgb(10 12 24 / 0.25);
    display: grid;
    gap: 0.7rem;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }
  .title {
    font-weight: 650;
    font-size: var(--t-base);
  }
  .x {
    border: none;
    background: none;
    font-size: 1.2rem;
    line-height: 1;
    color: var(--graphite);
    cursor: pointer;
    padding: 0.1rem 0.3rem;
    border-radius: 6px;
  }
  .x:hover {
    color: var(--ink);
    background: var(--fog);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.35rem;
  }
  li {
    font-size: var(--t-sm);
    line-height: 1.45;
    color: var(--graphite);
    padding-left: 1rem;
    position: relative;
  }
  li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.55em;
    width: 0.35rem;
    height: 0.35rem;
    border-radius: 50%;
    border: 1.5px solid var(--patina);
  }
  .row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .small-btn {
    min-height: 2.1rem;
    padding: 0 0.85rem;
    font-size: var(--t-sm);
  }
</style>
