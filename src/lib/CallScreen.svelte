<script lang="ts">
  import { app, profileOf, contactAddress } from './app.svelte'
  import { calls, accept, decline, hangup, toggleMute, toggleCamera, toggleNoise, peerName } from './calls.svelte'
  import Avatar from './Avatar.svelte'
  import Postmark from './Postmark.svelte'

  const c = $derived(calls.current)
  const contact = $derived(c ? app.vault.contacts[c.contactId] : undefined)
  const verified = $derived(!!contact?.verifiedAt)
  let clock = $state(Date.now())
  $effect(() => {
    const t = setInterval(() => (clock = Date.now()), 500)
    return () => clearInterval(t)
  })
  const elapsed = $derived(c?.startedAt ? Math.max(0, Math.floor((clock - c.startedAt) / 1000)) : 0)
  const remoteHasVideo = $derived(!!c?.remote?.getVideoTracks().some((t) => t.readyState === 'live') && c?.status === 'active')
  const status = $derived(
    !c ? ''
    : c.status === 'calling' ? 'Calling…'
    : c.status === 'ringing' ? (c.video ? 'Incoming video call' : 'Incoming voice call')
    : c.status === 'connecting' ? 'Connecting…'
    : c.status === 'active' ? `${Math.floor(elapsed / 60)}:${(elapsed % 60).toString().padStart(2, '0')}`
    : (c.endedReason ?? 'Call ended'),
  )

  function stream(node: HTMLMediaElement, s: MediaStream | undefined) {
    node.srcObject = s ?? null
    return { update: (n: MediaStream | undefined) => (node.srcObject = n ?? null) }
  }
</script>

{#if c}
  <div class="call" class:video={remoteHasVideo} role="dialog" aria-modal="true" aria-label="Call with {peerName(c)}">
    {#if c.remote}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="remote" use:stream={c.remote} autoplay playsinline class:hidden={!remoteHasVideo}></video>
    {/if}

    <div class="who" class:over={remoteHasVideo}>
      {#if !remoteHasVideo}
        <span class="halo" class:pulse={c.status === 'calling' || c.status === 'ringing'}>
          <Avatar id={c.contactId} url={profileOf(contact, c.relayId)?.avatarUrl} size={120} />
        </span>
      {/if}
      <h2><bdi>{peerName(c)}</bdi></h2>
      {#if contact && contactAddress(contact, c.relayId) !== peerName(c)}<p class="addr">{contactAddress(contact, c.relayId)}</p>{/if}
      <p class="status tabular" aria-live="polite">{status}</p>
    </div>

    {#if c.local && c.video && !c.cameraOff && c.status !== 'ringing'}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="self" use:stream={c.local} autoplay playsinline muted></video>
    {/if}

    <div class="trust">
      <span class="lock" class:on={c.e2ee.decrypted > 0}>
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
        {#if c.status === 'active' || c.e2ee.decrypted}
          End-to-end encrypted · SFrame
        {:else}
          End-to-end encrypted
        {/if}
      </span>
      {#if !verified}
        <span class="unverified">Not verified. Compare postmarks: <Postmark id={c.contactId} size={22} /></span>
      {/if}
      {#if c.status === 'active'}
        <span class="frames tabular" title="Frames sealed and opened on this device">↑{c.e2ee.encrypted} ↓{c.e2ee.decrypted}{c.e2ee.failed ? ` · ${c.e2ee.failed} rejected` : ''}</span>
      {/if}
    </div>

    <div class="controls">
      {#if c.status === 'ringing' && c.direction === 'in'}
        <button class="ctl end" onclick={decline} aria-label="Decline">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.6-3.6-1.6v-2.4c-2-.6-4.2-.6-6.2 0v2.4L5.3 17z" fill="currentColor" /></svg>
        </button>
        {#if c.video}
          <button class="ctl accept" onclick={() => accept(false)} aria-label="Answer with voice only">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="currentColor" /></svg>
          </button>
          <button class="ctl accept" onclick={() => accept(true)} aria-label="Answer with video">
            <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="currentColor" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="currentColor" /></svg>
          </button>
        {:else}
          <button class="ctl accept" onclick={() => accept(false)} aria-label="Answer">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="currentColor" /></svg>
          </button>
        {/if}
      {:else if c.status !== 'ended'}
        <button class="ctl" class:toggled={c.muted} onclick={toggleMute} aria-pressed={c.muted} aria-label={c.muted ? 'Unmute' : 'Mute'}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{#if c.muted}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
        </button>
        <button class="ctl" class:toggled={!c.noiseReduction} onclick={toggleNoise} aria-pressed={c.noiseReduction}
          aria-label={c.noiseReduction ? 'Turn noise reduction off' : 'Turn noise reduction on'} title={c.noiseReduction ? 'Noise reduction on (processed on this device)' : 'Noise reduction off'}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{#if !c.noiseReduction}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
        </button>
        {#if c.video}
          <button class="ctl" class:toggled={c.cameraOff} onclick={toggleCamera} aria-pressed={c.cameraOff} aria-label={c.cameraOff ? 'Turn camera on' : 'Turn camera off'}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />{#if c.cameraOff}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
          </button>
        {/if}
        <button class="ctl end" onclick={() => hangup()} aria-label="End call">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.6-3.6-1.6v-2.4c-2-.6-4.2-.6-6.2 0v2.4L5.3 17z" fill="currentColor" /></svg>
        </button>
      {/if}
    </div>

    {#if c.remote}
      <audio use:stream={c.remote} autoplay></audio>
    {/if}
  </div>
{/if}

<style>
  .call {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    grid-template-rows: 1fr auto auto;
    justify-items: center;
    padding: clamp(1.5rem, 5vh, 3rem) 1.5rem 2rem;
    background: radial-gradient(120% 80% at 50% 20%, #232a52 0%, #0d1024 70%);
    color: #eef0f8;
    overflow: hidden;
  }
  .remote {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: #000;
  }
  .hidden {
    visibility: hidden;
  }
  .who {
    position: relative;
    align-self: center;
    display: grid;
    justify-items: center;
    gap: 0.4rem;
    text-align: center;
  }
  .who.over {
    align-self: start;
    padding: 0.6rem 1.1rem;
    border-radius: 16px;
    background: rgb(8 10 22 / 0.55);
    backdrop-filter: blur(8px);
  }
  .halo {
    display: grid;
    place-items: center;
    margin-bottom: 0.8rem;
    border-radius: 50%;
    box-shadow: 0 0 0 10px rgb(255 255 255 / 0.04), 0 0 0 22px rgb(255 255 255 / 0.025);
  }
  .pulse {
    animation: halo 2s ease-in-out infinite;
  }
  @keyframes halo {
    50% {
      box-shadow: 0 0 0 16px rgb(255 255 255 / 0.07), 0 0 0 34px rgb(255 255 255 / 0.03);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pulse {
      animation: none;
    }
  }
  h2 {
    font-size: var(--t-xl);
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .addr {
    font-size: var(--t-sm);
    opacity: 0.7;
  }
  .status {
    font-size: var(--t-md);
    opacity: 0.85;
  }
  .self {
    position: absolute;
    right: 1.25rem;
    bottom: 7.5rem;
    width: clamp(7rem, 22vw, 14rem);
    aspect-ratio: 16 / 10;
    object-fit: cover;
    border-radius: 14px;
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.45);
    background: #111;
    transform: scaleX(-1);
  }
  .trust {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.5rem 1rem;
    margin-bottom: 1.25rem;
    font-size: var(--t-xs);
  }
  .lock {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.3rem 0.7rem;
    border-radius: 999px;
    background: rgb(255 255 255 / 0.08);
    font-weight: 600;
  }
  .lock.on {
    background: rgb(102 194 171 / 0.18);
    color: #8fe0c9;
  }
  .unverified {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    opacity: 0.85;
  }
  .frames {
    opacity: 0.6;
  }
  .controls {
    position: relative;
    display: flex;
    gap: 1.25rem;
  }
  .ctl {
    width: 3.75rem;
    height: 3.75rem;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: none;
    background: rgb(255 255 255 / 0.14);
    color: #fff;
    cursor: pointer;
    transition: transform 0.12s, background 0.12s;
  }
  .ctl:hover {
    transform: scale(1.05);
  }
  .ctl.toggled {
    background: #eef0f8;
    color: #0d1024;
  }
  .ctl.end {
    background: #c8324c;
  }
  .ctl.accept {
    background: #2e9a7f;
  }
  .ctl:focus-visible {
    outline: 3px solid #93b2ec;
    outline-offset: 3px;
  }
</style>
