<script lang="ts">
  import { onMount } from 'svelte'
  import { app, boot, eraseEverything, parsePairingHash, clearPairingHash, parseToHash, clearToHash, deepLink } from './lib/app.svelte'
  import Onboarding from './lib/Onboarding.svelte'
  import Shell from './lib/Shell.svelte'
  import Pairing from './lib/Pairing.svelte'
  import UpdatePrompt from './lib/UpdatePrompt.svelte'
  import WhatsNew from './lib/WhatsNew.svelte'
  import { APP_VERSION, isNewer } from './lib/version'

  onMount(boot)

  // Onboarding runs until the user finishes it. A device that already had an
  // account at startup goes straight to the app; one that just created its
  // first account stays in onboarding to see and copy its new address.
  let finished = $state(false)
  // A `#pair=…` link (from a scanned or opened QR) starts pairing directly.
  let pairing = $state(false)
  const pairLink = parsePairingHash()
  const toLink = parseToHash()
  const hasAccount = $derived(app.vault.relays.some((r) => r.account))
  // Onboarding shows only while there is no account on this device and the
  // user has not just finished creating one. Deriving it from the vault (not
  // storing it) means a refresh that loads a vault with an account always
  // lands in the app — a one-shot flag written from an effect could race its
  // own run and drop a restored device back into "Add a relay".
  const onboarded = $derived(hasAccount || finished)
  $effect(() => {
    if (!app.ready) return
    // An address link only means something once the app is usable.
    if (toLink && onboarded && deepLink.to === null) {
      deepLink.to = toLink
      clearToHash()
    }
    // An updated install shows its changelog once — but never on a first
    // run, when there is nothing "new" relative to anything.
    try {
      const seen = localStorage.getItem('sp-whatsnew')
      // Show only when the RUNNING build is newer than the last one seen.
      // A plain inequality nags forever when the service worker flaps an
      // older bundle back in: seen (0.2.5) would never equal the running
      // version (0.2.4) again. A stale bundle is the update prompt's job,
      // not the changelog's.
      if ((seen && isNewer(APP_VERSION, seen)) || location.hash === '#whatsnew') showWhatsNew = true
      if (location.hash === '#whatsnew') history.replaceState(null, '', location.pathname)
    } catch {
      /* storage unavailable: skip the nicety */
    }
  })
  let showWhatsNew = $state(false)
  let dlg = $state<HTMLDialogElement>()
  $effect(() => {
    // showModal puts the panel in the top layer; the bare `open` attribute
    // leaves it inline, where it lands on top of the composer.
    if (showWhatsNew && dlg && !dlg.open) dlg.showModal()
  })
  function seenWhatsNew() {
    try {
      localStorage.setItem('sp-whatsnew', APP_VERSION)
    } catch {}
    showWhatsNew = false
  }
  const pendingRelay = $derived(app.vault.relays.find((r) => !r.account)?.id ?? null)

  function finishPairing() {
    clearPairingHash()
    pairing = false
    finished = true
  }
  function leavePairing() {
    clearPairingHash()
    pairing = false
  }

  $effect(() => {
    const unread = Object.values(app.vault.conversations).reduce((n, c) => n + (c.unread ?? 0), 0)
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
  <Onboarding onDone={() => (finished = true)} onPair={() => (pairing = true)} resumeRelay={hasAccount ? null : pendingRelay} />
{:else}
  <Shell />
{/if}

<UpdatePrompt />
{#if showWhatsNew}
  <dialog bind:this={dlg} class="wn-dlg">
    <div class="dialog-body">
      <WhatsNew onDone={seenWhatsNew} />
    </div>
  </dialog>
{/if}

<style>
  .loading {
    height: 100%;
  }
  /* What's new: the global dialog cap is for forms; the changelog needs
     room to scroll, and the body padding was flush against the title. */
  dialog.wn-dlg {
    max-width: min(38rem, calc(100vw - 2rem));
    max-height: min(40rem, calc(100dvh - 3rem));
  }
  dialog.wn-dlg .dialog-body {
    padding: 1.5rem 1.6rem 1.4rem;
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
