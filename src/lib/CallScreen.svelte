<script lang="ts">
  import { app, profileOf, contactAddress } from './app.svelte'
  import {
    calls, accept, decline, hangup, toggleMute, toggleCamera, flipCamera, toggleNoise, peerName, participantName,
    canPresent, startPresenting, stopPresenting, listAudioDevices, pickMic, audioRoute, supportsOutputPick, flip,
    type Participant,
  } from './calls.svelte'
  import ContextMenu from './ContextMenu.svelte'
  import Avatar from './Avatar.svelte'
  import GroupMark from './GroupMark.svelte'
  import Postmark from './Postmark.svelte'

  const c = $derived(calls.current)
  const group = $derived(c?.groupId ? app.vault.groups[c.groupId] : undefined)
  const contact = $derived(c && !c.groupId ? app.vault.contacts[c.contactId] : undefined)
  const verified = $derived(!!contact?.verifiedAt)
  let clock = $state(Date.now())
  let presentError = $state('')
  let audioMenu = $state<{ x: number; y: number } | null>(null)
  let audioMenuOpen = $state(false)
  let devices = $state<{ outputs: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }>({ outputs: [], mics: [] })
  $effect(() => {
    const t = setInterval(() => (clock = Date.now()), 500)
    return () => clearInterval(t)
  })
  // Route every remote-audio element to the chosen output device.
  let audioBox = $state<HTMLDivElement>()
  $effect(() => {
    if (!audioBox || !audioRoute.outputId) return
    for (const el of audioBox.querySelectorAll('audio')) (el as HTMLAudioElement).setSinkId(audioRoute.outputId).catch(() => {})
  })
  async function openAudioMenu(e: MouseEvent) {
    devices = await listAudioDevices()
    audioMenu = { x: e.clientX, y: e.clientY }
    audioMenuOpen = true
  }
  const devName = (d: MediaDeviceInfo) => d.label || (d.kind === 'audiooutput' ? 'Speaker' : 'Microphone')
  type MenuItem = import('./ContextMenu.svelte').MenuItem
  function audioItems(): MenuItem[] {
    const items: MenuItem[] = []
    if (supportsOutputPick() && devices.outputs.length) {
      items.push({ label: 'Sound output', run: () => {} })
      items.push({ label: (audioRoute.outputId ? '' : '✓ ') + 'System default', run: () => (audioRoute.outputId = '') })
      for (const d of devices.outputs) {
        if (d.deviceId === 'default') continue
        items.push({ label: (audioRoute.outputId === d.deviceId ? '✓ ' : '') + devName(d), run: () => (audioRoute.outputId = d.deviceId) })
      }
      items.push({ sep: true })
    }
    items.push({ label: 'Microphone', run: () => {} })
    items.push({ label: (audioRoute.micId ? '' : '✓ ') + 'System default', run: () => void pickMic('') })
    for (const d of devices.mics) {
      if (d.deviceId === 'default' || d.deviceId === 'communications') continue
      items.push({ label: (audioRoute.micId === d.deviceId ? '✓ ' : '') + devName(d), run: () => void pickMic(d.deviceId) })
    }
    return items
  }
  const elapsed = $derived(c?.startedAt ? Math.max(0, Math.floor((clock - c.startedAt) / 1000)) : 0)
  const clockText = $derived(`${Math.floor(elapsed / 60)}:${(elapsed % 60).toString().padStart(2, '0')}`)

  const live = (p: Participant) => p.state === 'active' && !!p.remote?.getVideoTracks().length
  const showsVideo = (p: Participant) => live(p) && (p.presenting || p.cameraOn)

  const people = $derived(c?.participants ?? [])
  const joined = $derived(people.filter((p) => p.state === 'active'))
  /** The participant on the big stage: a presenter first, then (1:1) the peer's camera. */
  const spotlight = $derived(people.find((p) => p.presenting && live(p)) ?? (!c?.groupId ? people.find(showsVideo) : undefined))
  const others = $derived(people.filter((p) => p !== spotlight))
  const grid = $derived(!!c?.groupId && !spotlight && c.status !== 'ringing')
  const nameOf = (p: Participant) => (c ? participantName(c, p.account) : '')
  const avatarOf = (p: Participant) => profileOf(app.vault.contacts[p.account], p.relayId)?.avatarUrl

  const inviter = $derived(c?.groupId && c.direction === 'in' ? participantName(c, c.contactId) : '')
  const status = $derived(
    !c ? ''
    : c.status === 'calling' ? (c.groupId ? `Ringing ${people.length} ${people.length === 1 ? 'person' : 'people'}…` : 'Calling…')
    : c.status === 'ringing' ? (c.groupId ? `${inviter} is calling the group` : c.video ? 'Incoming video call' : 'Incoming voice call')
    : c.status === 'connecting' ? 'Connecting…'
    : c.status === 'active' ? (c.groupId ? `${clockText} · ${joined.length + 1} in call` : clockText)
    : (c.endedReason ?? 'Call ended'),
  )
  const label = $derived(c?.status === 'ringing' && c.groupId ? (c.video ? 'Incoming group video call' : 'Incoming group voice call') : '')
  const selfVideo = $derived(!!c?.local?.getVideoTracks().length && !c.cameraOff)
  const showSelf = $derived(!!c && c.status !== 'ringing' && c.status !== 'ended' && (selfVideo || c.presenting))

  function stream(node: HTMLMediaElement, s: MediaStream | undefined) {
    node.srcObject = s ?? null
    return { update: (n: MediaStream | undefined) => (node.srcObject = n ?? null) }
  }

  /** More than one camera means the switch can do something. */
  const twoCameras = $derived(
    typeof navigator !== 'undefined' &&
      c?.local?.getVideoTracks().length === 1 &&
      navigator.mediaDevices?.enumerateDevices !== undefined,
  )
  let cameraCount = $state(0) // hidden until known: a dead button is worse than no button
  $effect(() => {
    if (!c?.local?.getVideoTracks().length) return
    navigator.mediaDevices
      .enumerateDevices()
      .then((ds) => (cameraCount = ds.filter((d) => d.kind === 'videoinput').length))
      .catch(() => {})
  })

  /** Videos arrive in whatever shape the sender's camera is in. Watching
   * the element's own resize event (fired when track dimensions change)
   * lets the stage adapt: portrait calls letterbox, landscape ones fill. */
  function fitVideo(node: HTMLVideoElement) {
    const update = () => node.classList.toggle('tall', node.videoHeight > node.videoWidth)
    node.addEventListener('resize', update)
    node.addEventListener('loadedmetadata', update)
    update()
    return {
      update() {
        update()
      },
      destroy() {
        node.removeEventListener('resize', update)
        node.removeEventListener('loadedmetadata', update)
      },
    }
  }

  async function present() {
    presentError = ''
    try {
      if (c?.presenting) await stopPresenting()
      else await startPresenting()
    } catch (e) {
      // Cancelling the browser's picker is not an error worth showing.
      if (!(e instanceof DOMException && e.name === 'NotAllowedError')) presentError = e instanceof Error ? e.message : String(e)
    }
  }
</script>

{#snippet micOff()}
  <svg viewBox="0 0 24 24" width="14" height="14" aria-label="Muted"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /><path d="M4 4l16 16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /></svg>
{/snippet}

{#snippet tile(p: Participant, small: boolean)}
  <figure class="tile" class:small class:invited={p.state !== 'active'}>
    {#if showsVideo(p)}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video use:stream={p.remote} autoplay playsinline muted class:contain={p.presenting}></video>
    {:else}
      <span class="tile-face">
        <span class:pulse={p.state === 'invited'} class="halo sm"><Avatar id={p.account} url={avatarOf(p)} size={small ? 44 : 84} /></span>
      </span>
    {/if}
    <figcaption>
      {#if p.muted}<span class="flag">{@render micOff()}</span>{/if}
      <bdi>{nameOf(p)}</bdi>
      {#if p.presenting}<span class="pill">Presenting</span>
      {:else if p.state === 'invited'}<span class="sub">Ringing…</span>
      {:else if p.state === 'connecting'}<span class="sub">Connecting…</span>{/if}
    </figcaption>
  </figure>
{/snippet}

{#snippet selfTile(floating: boolean)}
  <figure class={floating ? 'self' : 'tile mine'} class:screen={c?.presenting}>
    {#if c && (selfVideo || c.presenting)}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video use:stream={c.presenting ? c.screen : c.local} autoplay playsinline muted class:mirror={!c.presenting} class:contain={c.presenting}></video>
    {:else if c}
      <span class="tile-face"><Avatar id={app.vault.identity?.account_id ?? ''} size={floating ? 44 : 84} /></span>
    {/if}
    <figcaption>{c?.presenting ? 'Your screen' : 'You'}{#if c?.muted}<span class="flag">{@render micOff()}</span>{/if}</figcaption>
  </figure>
{/snippet}

{#if c}
  <div class="call" class:staged={!!spotlight || grid} role="dialog" aria-modal="true" aria-label={c.groupId ? `Group call: ${peerName(c)}` : `Call with ${peerName(c)}`}>
    <div class="stage">
      {#if spotlight}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video class="main" class:contain={spotlight.presenting} use:fitVideo use:stream={spotlight.remote} autoplay playsinline muted></video>
        <div class="badge">
          {#if spotlight.presenting}
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="3" y="4.5" width="18" height="12" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M9 20h6M12 16.5V20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
            <span><bdi>{nameOf(spotlight)}</bdi> is presenting</span>
          {:else}
            <span><bdi>{nameOf(spotlight)}</bdi></span>
          {/if}
          {#if spotlight.muted}{@render micOff()}{/if}
          <span class="sep">·</span><span class="tabular">{status}</span>
        </div>
        {#if c.groupId && others.length}
          <div class="strip">
            {#each others as p (p.leg)}{@render tile(p, true)}{/each}
          </div>
        {/if}
      {:else if grid}
        <header class="grid-head">
          {#if group}<GroupMark {group} size={30} />{/if}
          <h2><bdi>{peerName(c)}</bdi></h2>
          <p class="status tabular" aria-live="polite">{status}</p>
        </header>
        <div class="grid n{Math.min(people.length + 1, 8)}">
          {#each people as p (p.leg)}{@render tile(p, false)}{/each}
          {@render selfTile(false)}
        </div>
      {:else}
        <div class="who">
          <span class="halo" class:pulse={c.status === 'calling' || c.status === 'ringing'}>
            {#if group}
              <GroupMark {group} size={120} />
            {:else}
              <Avatar id={c.contactId} url={profileOf(contact, c.relayId)?.avatarUrl} size={120} />
            {/if}
          </span>
          {#if label}<p class="kicker">{label}</p>{/if}
          <h2><bdi>{peerName(c)}</bdi></h2>
          {#if contact && contactAddress(contact, c.relayId) !== peerName(c)}<p class="addr">{contactAddress(contact, c.relayId)}</p>{/if}
          <p class="status tabular" aria-live="polite">{status}</p>
          {#if !c.groupId && people[0]?.muted && c.status === 'active'}<p class="addr flagline">{@render micOff()} Muted</p>{/if}
        </div>
      {/if}
    </div>

    {#if showSelf && !grid}
      {@render selfTile(true)}
    {/if}

    {#if c.presenting}
      <div class="presenting-bar" role="status">
        <span class="dot" aria-hidden="true"></span>
        You’re presenting your screen to {c.groupId ? 'everyone in the call' : peerName(c)}
        <button onclick={present}>Stop presenting</button>
      </div>
    {/if}

    <div class="trust">
      <span class="lock" class:on={c.e2ee.decrypted > 0}>
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
        {#if c.status === 'active' || c.e2ee.decrypted}
          End-to-end encrypted · SFrame{c.groupId ? ' · keys per person' : ''}
        {:else}
          End-to-end encrypted
        {/if}
      </span>
      {#if contact && !verified}
        <span class="unverified">Not verified. Compare postmarks: <Postmark id={c.contactId} size={22} /></span>
      {/if}
      {#if c.status === 'active'}
        <span class="frames tabular" title="Frames sealed and opened on this device">↑{c.e2ee.encrypted} ↓{c.e2ee.decrypted}{c.e2ee.failed ? ` · ${c.e2ee.failed} rejected` : ''}</span>
      {/if}
      {#if presentError}<span class="err" role="alert">{presentError}</span>{/if}
    </div>

    <div class="controls">
      {#if c.status === 'ringing' && c.direction === 'in'}
        <button class="ctl end" onclick={decline} aria-label="Decline">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.6-3.6-1.6v-2.4c-2-.6-4.2-.6-6.2 0v2.4L5.3 17z" fill="currentColor" /></svg>
        </button>
        {#if c.video}
          <button class="ctl accept" onclick={() => accept(false)} aria-label={c.groupId ? 'Join with voice only' : 'Answer with voice only'}>
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="currentColor" /></svg>
          </button>
          <button class="ctl accept" onclick={() => accept(true)} aria-label={c.groupId ? 'Join with video' : 'Answer with video'}>
            <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="currentColor" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="currentColor" /></svg>
          </button>
        {:else}
          <button class="ctl accept" onclick={() => accept(false)} aria-label={c.groupId ? 'Join' : 'Answer'}>
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="currentColor" /></svg>
          </button>
        {/if}
      {:else if c.status !== 'ended'}
        <button class="ctl" class:toggled={c.muted} onclick={toggleMute} aria-pressed={c.muted} aria-label={c.muted ? 'Unmute' : 'Mute'}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{#if c.muted}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
        </button>
        <button class="ctl" class:toggled={!c.noiseReduction} onclick={toggleNoise} aria-pressed={c.noiseReduction}
          aria-label={c.noiseReduction ? 'Turn noise reduction off' : 'Turn noise reduction on'} title={c.noiseReduction ? 'Noise reduction on (processed on this device)' : 'Noise reduction off'}>
          <!-- A wave, not bars: the device picker owns the equalizer-bars
             glyph, and two bar-rows at 22px were indistinguishable. -->
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M2.5 12c1.6-4.5 3.2-4.5 4.8 0s3.2 4.5 4.8 0 3.2-4.5 4.8 0 3.2 4.5 4.6 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{#if !c.noiseReduction}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
        </button>
        {#if c.local?.getVideoTracks().length}
          <button class="ctl" class:toggled={c.cameraOff} onclick={toggleCamera} aria-pressed={c.cameraOff} aria-label={c.cameraOff ? 'Turn camera on' : 'Turn camera off'}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />{#if c.cameraOff}<path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />{/if}</svg>
          </button>
          {#if cameraCount > 1}
            <button class="ctl" class:busy={flip.busy} class:denied={flip.denied} onclick={flipCamera} aria-label="Switch camera" title="Switch between front and back camera">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 4h8a3 3 0 013 3v2.5M16 20H8a3 3 0 01-3-3v-2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /><path d="M16.5 7l2.5 2.5L16.5 12M7.5 17L5 14.5 7.5 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          {/if}
        {/if}
        {#if canPresent()}
          <button class="ctl" class:present-on={c.presenting} onclick={present} aria-pressed={c.presenting}
            aria-label={c.presenting ? 'Stop presenting' : 'Present your screen'} title={c.presenting ? 'Stop presenting' : 'Present your screen (encrypted like the rest of the call)'}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="4.5" width="18" height="12" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M9 20h6M12 16.5V20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{#if c.presenting}<path d="M9.5 8l5 5M14.5 8l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{:else}<path d="M12 13.5V8m-2.5 2.3L12 7.8l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />{/if}</svg>
          </button>
        {/if}
        <button class="ctl" onclick={openAudioMenu} aria-label="Audio output and microphone" title="Sound output and microphone">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 9v6M8 6v12M12 3.5v17M16 6v12M20 9v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
        </button>
        <button class="ctl end" onclick={() => hangup()} aria-label={c.groupId ? 'Leave call' : 'End call'}>
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.6-3.6-1.6v-2.4c-2-.6-4.2-.6-6.2 0v2.4L5.3 17z" fill="currentColor" /></svg>
        </button>
      {/if}
    </div>

    <div bind:this={audioBox}>
      {#each people as p (p.leg)}
        {#if p.remote}<audio use:stream={p.remote} autoplay></audio>{/if}
      {/each}
    </div>
  </div>

  {#if audioMenuOpen && audioMenu}
    <ContextMenu x={audioMenu.x} y={audioMenu.y} onClose={() => (audioMenuOpen = false)} items={audioItems()} />
  {/if}
{/if}

<style>
  .call {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    grid-template-rows: 1fr auto auto auto;
    justify-items: center;
    padding: clamp(1.5rem, 5vh, 3rem) 1.5rem 2rem;
    background: radial-gradient(120% 80% at 50% 20%, #232a52 0%, #0d1024 70%);
    color: #eef0f8;
    overflow: hidden;
  }
  .call.staged {
    padding-top: 1rem;
  }
  .stage {
    position: relative;
    width: 100%;
    min-height: 0;
    display: grid;
  }
  .main {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: #05060d;
  }
  .main.contain {
    object-fit: contain;
    inset: 0 0 9rem;
    height: calc(100% - 9rem);
  }
  /* A portrait camera (phone held upright) must not be centre-cropped by
   * a landscape window: letterbox it instead. */
  .main.tall {
    object-fit: contain;
  }
  .badge {
    position: relative;
    align-self: start;
    justify-self: center;
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.45rem 0.95rem;
    border-radius: 999px;
    background: rgb(8 10 22 / 0.82);
    /* No backdrop-filter here: blurring live video every frame is the
       classic phone-GPU jank source, and a more opaque chip reads the
       same over a bright feed. */
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .badge .sep {
    opacity: 0.5;
  }
  .strip {
    position: relative;
    align-self: end;
    justify-self: start;
    display: flex;
    gap: 0.6rem;
    margin-bottom: 0.75rem;
    max-width: calc(100% - 16rem);
    overflow-x: auto;
  }
  .grid-head {
    display: grid;
    justify-items: center;
    gap: 0.3rem;
    margin-bottom: 1rem;
    text-align: center;
  }
  .grid {
    --cols: 2;
    display: grid;
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
    gap: 0.75rem;
    width: min(100%, 72rem);
    height: 100%;
    justify-self: center;
    align-content: center;
    grid-auto-rows: minmax(0, 1fr);
    min-height: 0;
  }
  .stage:has(.grid) {
    grid-template-rows: auto minmax(0, 1fr);
    padding-bottom: 0.5rem;
  }
  .grid .tile {
    aspect-ratio: auto;
    height: 100%;
    min-height: 0;
  }
  /* A lone pair of tiles should not stretch into two huge columns. */
  .grid.n1,
  .grid.n2 {
    grid-auto-rows: minmax(0, 28rem);
  }
  .grid.n1 {
    --cols: 1;
    width: min(100%, 40rem);
  }
  .grid.n2 {
    --cols: 2;
    width: min(100%, 56rem);
  }
  .grid.n3,
  .grid.n4 {
    --cols: 2;
    width: min(100%, 60rem);
  }
  .grid.n5,
  .grid.n6,
  .grid.n7,
  .grid.n8 {
    --cols: 3;
  }
  .tile.mine {
    box-shadow: inset 0 0 0 2px rgb(255 255 255 / 0.16);
  }
  .tile.mine.screen {
    box-shadow: inset 0 0 0 2px #2e9a7f;
  }
  .tile.mine video:not(.contain) {
    transform: scaleX(-1);
  }
  @media (max-width: 640px) {
    .grid {
      --cols: 2 !important;
    }
    .grid.n1 {
      --cols: 1 !important;
    }
  }
  .tile {
    position: relative;
    margin: 0;
    aspect-ratio: 16 / 10;
    border-radius: 16px;
    overflow: hidden;
    background: rgb(255 255 255 / 0.06);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.07);
    display: grid;
    place-items: center;
    transition: opacity 0.2s;
  }
  .tile.small {
    width: 9.5rem;
    flex: none;
    border-radius: 12px;
  }
  .tile.invited {
    opacity: 0.7;
  }
  .tile video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: #05060d;
  }
  .tile video.contain {
    object-fit: contain;
  }
  .tile-face {
    display: grid;
    place-items: center;
  }
  .tile figcaption {
    position: absolute;
    left: 0.5rem;
    bottom: 0.5rem;
    max-width: calc(100% - 1rem);
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.2rem 0.55rem;
    border-radius: 8px;
    background: rgb(8 10 22 / 0.8);
    font-size: var(--t-xs);
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tile.small figcaption {
    left: 0.3rem;
    bottom: 0.3rem;
    padding: 0.12rem 0.4rem;
  }
  .sub {
    font-weight: 500;
    opacity: 0.75;
  }
  .pill {
    padding: 0.05rem 0.4rem;
    border-radius: 999px;
    background: #2e9a7f;
    font-size: 0.7rem;
  }
  .flag {
    display: inline-flex;
    color: #ff8fa1;
  }
  .flagline {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .who {
    position: relative;
    align-self: center;
    display: grid;
    justify-items: center;
    gap: 0.4rem;
    text-align: center;
  }
  .halo {
    display: grid;
    place-items: center;
    margin-bottom: 2.2rem;
    border-radius: 50%;
    box-shadow: 0 0 0 10px rgb(255 255 255 / 0.04), 0 0 0 22px rgb(255 255 255 / 0.025);
  }
  .halo.sm {
    margin: 0;
    box-shadow: 0 0 0 6px rgb(255 255 255 / 0.04);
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
  .kicker {
    font-size: var(--t-xs);
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    opacity: 0.7;
  }
  h2 {
    font-size: var(--t-xl);
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .grid-head h2 {
    font-size: var(--t-lg);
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
    width: clamp(7rem, 20vw, 13rem);
    aspect-ratio: 16 / 10;
    margin: 0;
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.45);
    background: #111;
  }
  .self.screen {
    outline: 2px solid #2e9a7f;
  }
  .self video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .self.screen video {
    object-fit: contain;
  }
  .self .mirror {
    transform: scaleX(-1);
  }
  .self figcaption {
    position: absolute;
    left: 0.35rem;
    bottom: 0.3rem;
    padding: 0.1rem 0.4rem;
    border-radius: 6px;
    background: rgb(8 10 22 / 0.6);
    font-size: 0.7rem;
    font-weight: 600;
  }
  .presenting-bar {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    margin-bottom: 0.9rem;
    padding: 0.4rem 0.45rem 0.4rem 0.9rem;
    border-radius: 999px;
    background: rgb(46 154 127 / 0.22);
    color: #b9f0df;
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .presenting-bar .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: #4fd6ae;
    box-shadow: 0 0 0 4px rgb(79 214 174 / 0.25);
  }
  .presenting-bar button {
    border: none;
    border-radius: 999px;
    padding: 0.3rem 0.8rem;
    background: #eef0f8;
    color: #0d1024;
    font: inherit;
    cursor: pointer;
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
  .err {
    color: #ffb3bf;
  }
  .controls {
    position: relative;
    display: flex;
    gap: 1.1rem;
  }
  .ctl.busy {
    opacity: 0.55;
    pointer-events: none;
  }
  .ctl.denied {
    animation: ctl-shake 0.4s;
  }
  @keyframes ctl-shake {
    20% { transform: translateX(-3px); }
    40% { transform: translateX(3px); }
    60% { transform: translateX(-2px); }
    80% { transform: translateX(2px); }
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
  .ctl.present-on {
    background: #2e9a7f;
  }
  .ctl.end {
    background: #c8324c;
  }
  .ctl.accept {
    background: #2e9a7f;
  }
  .ctl:focus-visible,
  .presenting-bar button:focus-visible {
    outline: 3px solid #93b2ec;
    outline-offset: 3px;
  }
  @media (max-width: 520px) {
    .controls {
      gap: 0.6rem;
    }
    .ctl {
      width: 3.25rem;
      height: 3.25rem;
    }
    .strip {
      max-width: 100%;
    }
  }
</style>
