<script lang="ts">
  // Existing-device side of pairing (§18.3): publish a beacon, show the code
  // as a QR and typed groups, approve the requesting device, seal the account
  // root to it. The relay sees only H(secret) and opaque sealed blobs.
  import { onMount } from 'svelte'
  import { renderSVG } from 'uqr'
  import {
    pairingStart,
    pairingKey,
    pairingOpen,
    pairingPoll,
    pairingRequestInfo,
    pairingApprove,
    app,
    relayById,
    type PairingStart,
    type PairingReadResult,
    type PairingRequestInfo,
  } from './app.svelte'
  import { RelayError } from './relay'
  import { scanQr, parsePairPayload } from './qrscan'

  let { relayId, onDone }: { relayId: string; onDone: () => void } = $props()

  type Phase = 'opening' | 'waiting' | 'request' | 'approving' | 'added' | 'failed' | 'scanmode'
  let phase = $state<Phase>('opening')
  // True when the code on screen is one the NEW device generated and we
  // adopted: the next move is theirs (confirm there), not a scan here.
  let adopted = $state(false)
  let error = $state('')
  let start = $state<PairingStart | null>(null)
  let qr = $state('')
  let link = $state('')
  let request = $state<PairingRequestInfo | null>(null)
  let requestBlob = $state('')
  let left = $state(600) // seconds of the 10-minute beacon window
  let stop = false

  // Scan mode (the WhatsApp-Web direction): the NEW device shows a code —
  // it may have no camera, a laptop typically doesn't — and this device,
  // holding the account, scans or pastes it. The secret is generated on
  // the new device; this side recovers it from the code, publishes the
  // beacon on the named relay, and approves as usual. The relay sees only
  // a hash, same as the forward direction.
  let scanVideo = $state<HTMLVideoElement>()
  let paste = $state('')
  let scanning = $state(false)
  let scanStop = false

  const relay = $derived(relayById(relayId))
  const codeGroups = $derived(start?.code.split('-') ?? [])
  const mmss = $derived(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`)

  onMount(() => {
    stop = false
    void open()
    return () => (stop = true)
  })

  $effect(() => {
    if (phase !== 'waiting' && phase !== 'request' && phase !== 'added') return
    const t = setInterval(() => (left = Math.max(0, left - 1)), 1000)
    return () => clearInterval(t)
  })

  async function open() {
    error = ''
    try {
      adopted = false
      start = await pairingStart()
      await pairingOpen(relayId, start.secret, start.beacon_key)
      left = 600
      const host = relay?.host ?? ''
      link = `stillpost://pair?host=${host}&code=${start.code}`
      qr = renderSVG(link, { pixelSize: 6, border: 2, whiteColor: '#ffffff', blackColor: '#12152a' })
      phase = 'waiting'
      void poll()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
      phase = 'failed'
    }
  }

  function startScanMode() {
    phase = 'scanmode'
    error = ''
    paste = ''
  }

  function backToWaiting() {
    scanStop = true
    scanning = false
    phase = 'opening'
    void open()
  }

  /** Camera loop: decode frames until one carries a pairing payload. */
  async function scanCamera() {
    if (!scanVideo) return
    scanning = true
    scanStop = false
    error = ''
    try {
      const raw = await scanQr(scanVideo, (r) => parsePairPayload(r) !== null, () => scanStop)
      scanning = false
      await adoptScanned(raw)
    } catch (e) {
      scanning = false
      error = e instanceof Error ? e.message : String(e)
    }
  }

  function cancelScanMode() {
    scanStop = true
    scanning = false
    phase = 'opening'
    void open()
  }

  /** Takes a scanned or pasted payload and runs the approval flow on it. */
  async function adoptScanned(raw: string) {
    const parsed = parsePairPayload(raw)
    if (!parsed) {
      error = "That doesn't look like a pairing code."
      return
    }
    const target = app.vault.relays.find((r) => r.host === parsed.host && r.account)
      ?? (parsed.host === relay?.host ? relay : null)
    if (!target?.account) {
      error = `You have no account on ${parsed.host}. Add this device from a relay you belong to.`
      return
    }
    try {
      const key = await pairingKey(parsed.code)
      start = { secret: key.secret, code: key.code, beacon_key: key.beacon_key }
      await pairingOpen(target.id, start.secret, start.beacon_key)
      left = 600
      adopted = true
      phase = 'waiting'
      void poll()
    } catch (e) {
      error = e instanceof RelayError ? e.message : e instanceof Error ? e.message : String(e)
    }
  }

  async function poll() {
    while (!stop && left > 0 && (phase === 'waiting' || phase === 'request')) {
      await new Promise((r) => setTimeout(r, 2000))
      if (stop) return
      let read: PairingReadResult
      try {
        read = await pairingPoll(relayId, start!.beacon_key)
      } catch {
        continue // a single missed poll is not a failure
      }
      if (read.request && phase === 'waiting') {
        try {
          requestBlob = read.request
          request = await pairingRequestInfo(read.request)
          phase = 'request'
        } catch {
          /* unreadable request; keep waiting */
        }
      }
    }
    if (!stop && (phase === 'waiting' || phase === 'request')) {
      error = 'The pairing window closed. Start again for a fresh code.'
      phase = 'failed'
    }
  }

  async function approve() {
    if (!request || !start) return
    phase = 'approving'
    error = ''
    try {
      await pairingApprove(relayId, start.beacon_key, requestBlob)
      phase = 'added'
    } catch (e) {
      error = e instanceof RelayError ? e.message : String(e)
      phase = 'request'
    }
  }

  function shortDevice(id: string): string {
    return `${id.slice(0, 4)}…${id.slice(-4)}`
  }

  function copyLink() {
    if (link) void navigator.clipboard.writeText(link)
  }
</script>

<div class="add">
  {#if phase === 'opening'}
    <p class="muted">Preparing a pairing code…</p>
    <div class="row"><button class="btn quiet" onclick={startScanMode}>Scan the new device's code instead</button></div>
  {:else if phase === 'scanmode'}
    <h2>Scan the new device's code</h2>
    <p class="muted">On the new device, choose <b>Show a code instead</b> and hold its QR up to the camera. You can also paste the code it displays.</p>
    <div class="cam"><video bind:this={scanVideo} playsinline muted></video></div>
    {#if !scanning}
      <div class="row"><button class="btn" onclick={scanCamera}>Start camera</button></div>
    {:else}
      <div class="row"><button class="btn quiet" onclick={cancelScanMode}>Stop</button></div>
    {/if}
    <form class="stack" onsubmit={(e) => (e.preventDefault(), paste.trim() && adoptScanned(paste))}>
      <label class="stack tight">
        <span class="label">Or paste the code</span>
        <input class="field" bind:value={paste} placeholder="XXXX-XXXX-XXXX-… or the full link" autocomplete="off" spellcheck="false" />
      </label>
      <div class="row"><button class="btn" disabled={!paste.trim()}>Use this code</button></div>
    </form>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {:else if phase === 'failed'}
    <h2>Pairing stopped</h2>
    <p class="error" role="alert">{error}</p>
    <div class="row">
      <button class="btn" onclick={() => ((phase = 'opening'), (start = null), void open())}>Try again</button>
      <button class="btn quiet" onclick={onDone}>Close</button>
    </div>
  {:else if start && relay}
    <h2>Add a device to {relay.host}</h2>

    {#if phase === 'waiting' || phase === 'request' || phase === 'approving'}
      <p class="muted small">
        {#if adopted}
          Waiting for the new device to confirm the join on its screen. When it does, an <b>Approve</b> button appears
          here. The code works for <span class="tabular">{mmss}</span>.
        {:else}
          On the other device, open <b>{location.host}</b> and enter this code — or scan the QR with its camera. The code
          works for <span class="tabular">{mmss}</span>.
        {/if}
      </p>
      <div class="code-card">
        <div class="qr" aria-label="Pairing QR code">{@html qr}</div>
        <div class="groups" role="img" aria-label="Pairing code {start.code}">
          {#each codeGroups as g, i (i)}<span class="group tabular">{g}</span>{/each}
        </div>
        <button class="btn quiet small-btn" onclick={copyLink}>Copy link</button>
      </div>

      {#if phase === 'waiting'}
        <div class="waiting">
          <div class="pulse" aria-hidden="true"></div>
          <p class="muted">Waiting for the other device…</p>
        </div>
        <button class="btn quiet small-btn" onclick={startScanMode}>Scan the new device's code instead</button>
      {:else if request}
        <div class="ask">
          <p>
            Device <b>{shortDevice(request.device_id)}</b> is asking to join <b>{relay.account?.username}@{relay.host}</b>.
          </p>
          <p class="muted small">Approve only if this is a device you hold. Approval sends it the account keys, sealed to it alone.</p>
          {#if error}<p class="error" role="alert">{error}</p>{/if}
          <div class="row">
            <button class="btn" disabled={phase === 'approving'} onclick={approve}>
              {phase === 'approving' ? 'Sending keys…' : 'Approve this device'}
            </button>
          </div>
        </div>
      {/if}
    {:else if phase === 'added'}
      <div class="added">
        <p class="ok-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28"><path d="M4 12.5l5 5L20 6.5" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </p>
        <h2>Device {shortDevice(request?.device_id ?? '')} added</h2>
        <p class="muted small">
          The account keys are sealed on their way. Leave this window open until the other device says it's finished — it
          still has to register itself. The code is spent either way.
        </p>
        <div class="row">
          <button class="btn" onclick={onDone}>Done</button>
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .add {
    display: grid;
    gap: 1.1rem;
  }
  .cam {
    display: grid;
    place-items: center;
    background: #000;
    border-radius: 12px;
    overflow: hidden;
    aspect-ratio: 4 / 3;
  }
  .cam video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  h2 {
    font-size: var(--t-lg);
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .row {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  .code-card {
    display: grid;
    justify-items: center;
    gap: 0.9rem;
    padding: 1.2rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--sheet);
  }
  .qr :global(svg) {
    display: block;
    width: 11rem;
    height: 11rem;
  }
  .groups {
    display: grid;
    grid-template-columns: repeat(4, auto);
    gap: 0.35rem 0.6rem;
    justify-content: center;
  }
  .group {
    font-family: var(--font);
    font-weight: 700;
    font-size: var(--t-md);
    letter-spacing: 0.08em;
    padding: 0.2rem 0.45rem;
    border-radius: 6px;
    background: var(--fog);
  }
  .waiting {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    justify-content: center;
  }
  .pulse {
    width: 0.7rem;
    height: 0.7rem;
    border-radius: 50%;
    background: var(--patina);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.25;
      transform: scale(0.8);
    }
  }
  .ask {
    display: grid;
    gap: 0.6rem;
    padding: 0.9rem 1rem;
    border: 1px solid var(--patina);
    border-radius: var(--radius-s);
    background: var(--patina-wash);
  }
  .added {
    display: grid;
    gap: 0.7rem;
    justify-items: start;
  }
  .ok-mark {
    color: var(--patina);
    margin: 0;
  }
  .small-btn {
    min-height: 2rem;
    padding: 0 0.8rem;
    font-size: var(--t-sm);
  }
</style>
