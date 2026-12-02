<script lang="ts">
  import { onMount } from 'svelte'
  import { app, boot, eraseEverything, parsePairingHash, clearPairingHash } from './lib/app.svelte'
  import Onboarding from './lib/Onboarding.svelte'
  import Shell from './lib/Shell.svelte'
  import Pairing from './lib/Pairing.svelte'

  onMount(boot)

  // Onboarding runs until the user finishes it. A device that already had an
  // account at startup goes straight to the app; one that just created its
  // first account stays in onboarding to see and copy its new address.
  let onboarded = $state(false)
  let decided = false
  // A `#pair=…` link (from a scanned or opened QR) starts pairing directly.
  let pairing = $state(false)
  const pairLink = parsePairingHash()
  const hasAccount = $derived(app.vault.relays.some((r) => r.account))
  $effect(() => {
    if (app.ready && !decided) {
      decided = true
      onboarded = hasAccount
    }
  })
  const pendingRelay = $derived(app.vault.relays.find((r) => !r.account)?.id ?? null)

  function finishPairing() {
    clearPairingHash()
    pairing = false
    onboarded = true
  }
  function leavePairing() {
    clearPairingHash()
    pairing = false
  }

  $effect(() => {
    const unread = Object.values(app.vault.conversations).reduce((n, c) => n + c.unread, 0)
    document.title = unread ? `(${unread}) Stillpost` : 'Stillpost'
  })
</script>

{#if !app.ready}
  <div class="loading" aria-busy="true"></div>
{:else if app.loadError}
  <main class="fatal">
    <h1>Stillpost can't open its data</h1>
    <p>{app.loadError}</p>
    <p class="muted">Nothing has been changed. If this browser's site data was partly cleared, the stored keys are gone and this device has to start over.</p>
    <button class="btn danger" onclick={eraseEverything}>Erase and start over</button>
  </main>
{:else if !onboarded && (pairing || pairLink)}
  <Pairing initial={pairLink} onDone={finishPairing} onCancel={leavePairing} />
{:else if !onboarded}
  <Onboarding onDone={() => (onboarded = true)} onPair={() => (pairing = true)} resumeRelay={hasAccount ? null : pendingRelay} />
{:else}
  <Shell />
{/if}

<style>
  .loading {
    height: 100%;
  }
  .fatal {
    max-width: 34rem;
    margin: 0 auto;
    padding: 4rem 1.5rem;
    display: grid;
    gap: 1rem;
    justify-items: start;
  }
  .fatal h1 {
    font-size: var(--t-xl);
    line-height: 1.15;
  }
</style>
