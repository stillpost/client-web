<script lang="ts">
  import { untrack } from 'svelte'
  import Postmark from './Postmark.svelte'
  import RelaySetup from './RelaySetup.svelte'

  let { onDone, onPair, resumeRelay = null }: { onDone: () => void; onPair?: () => void; resumeRelay?: string | null } = $props()
  let started = $state(untrack(() => resumeRelay) !== null)
</script>

<main class="onboarding">
  <section class="intro">
    <div class="mark">
      <Postmark id="5a3d7a1e2e7a68a3243b1b1f3b3d5a8a7a5c1e9c4f2b6d8e" size={132} />
    </div>
    <h1>Letters only the recipient can open.</h1>
    <p class="lede">
      Stillpost delivers end-to-end encrypted messages through relays you choose. A relay holds your letters until you
      collect them, and it can't read a word.
    </p>
    <ul class="facts">
      <li>No phone number, no email, no password. Your keys are the account.</li>
      <li>Your keys are made on this device and never uploaded.</li>
      <li>Post-quantum cryptography throughout: ML-KEM and ML-DSA.</li>
    </ul>
  </section>

  <section class="panel">
    {#if started}
      <RelaySetup {onDone} startAt={resumeRelay} />
    {:else}
      <div class="start">
        <h2>Start with a relay</h2>
        <p class="muted">
          You'll pick a relay, check its identity, then create your account there. It takes about a minute.
        </p>
        <button class="btn" onclick={() => (started = true)}>Add a relay</button>
        {#if onPair}
          <button class="btn quiet" onclick={onPair}>Use another device</button>
          <p class="muted small hint">Already have Stillpost on a phone or computer? Pair this one with a code from it.</p>
        {/if}
      </div>
    {/if}
  </section>
</main>

<style>
  .onboarding {
    min-height: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    align-items: center;
    gap: clamp(2rem, 6vw, 6rem);
    padding: clamp(1.5rem, 6vw, 5rem);
    max-width: 78rem;
    margin: 0 auto;
  }
  .mark {
    margin-bottom: 2rem;
    transform: rotate(-6deg);
    width: fit-content;
  }
  h1 {
    font-size: var(--t-display);
    line-height: 1.02;
    letter-spacing: -0.03em;
    font-weight: 700;
    max-width: 13ch;
  }
  .lede {
    margin-top: 1.4rem;
    font-size: var(--t-md);
    line-height: 1.55;
    color: var(--graphite);
    max-width: 32rem;
  }
  .facts {
    margin: 2rem 0 0;
    padding: 1.2rem 0 0;
    border-top: 1px solid var(--rule);
    list-style: none;
    display: grid;
    gap: 0.6rem;
    max-width: 32rem;
  }
  .facts li {
    padding-left: 1.2rem;
    position: relative;
  }
  .facts li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.62em;
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    border: 1.5px solid var(--patina);
  }
  .panel {
    padding: clamp(1.5rem, 4vw, 2.5rem);
    border-radius: var(--radius-m);
    background: var(--sheet);
    border: 1px solid var(--rule);
  }
  .start {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1rem;
  }
  .start h2 {
    font-size: var(--t-xl);
    line-height: 1.15;
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .hint {
    font-size: var(--t-sm);
    margin-top: -0.4rem;
  }
  @media (max-width: 860px) {
    .onboarding {
      grid-template-columns: 1fr;
      align-items: start;
    }
    .mark {
      margin-bottom: 1.25rem;
    }
  }
</style>
