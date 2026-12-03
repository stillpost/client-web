<script lang="ts">
  // New-device pairing (§18.3): this browser has no account yet and takes one
  // over from an existing device through a code the relay can only hash.
  import { onMount, untrack } from 'svelte'
  import { pairingProbe, pairingStart, pairingComplete, type PairingProbe, type PairingStart } from './app.svelte'
  import Fingerprint from './Fingerprint.svelte'
  import { RelayError } from './relay'
  import { renderSVG } from 'uqr'
  import { parsePairPayload } from './qrscan'

  let {
    onDone,
    onCancel,
    initial = null,
  }: { onDone: () => void; onCancel: () => void; initial?: { host: string; code: string } | null } = $props()

  // Read once at mount; this component is mounted for one pairing session.
  const seed = untrack(() => initial)
  type Step = 'form' | 'checking' | 'confirm' | 'joining' | 'done'
  let step = $state<Step>(seed ? 'checking' : 'form')
  let host = $state(seed?.host ?? '')
  let code = $state(seed?.code ?? '')
  let busy = $state(false)
  let status = $state('')
  let error = $state('')
  let probe = $state<PairingProbe | null>(null)
  let stepText = $state('')

  // Show-a-code mode: this device has no camera (a laptop, typically), so
  // it displays the code and the device holding the account scans it. The
  // secret is generated here; the other side only ever receives it through
  // the QR or typed groups, exactly as in the forward direction.
  let showing = $state(false)
  let shown = $state<PairingStart | null>(null)
  let showLeft = $state(600)
  /** The QR payload: this app's origin, the relay, and the code. */
  const showLink = $derived(shown ? `stillpost://pair?host=${encodeURIComponent(host.trim())}&code=${shown.code}` : '')
  let showStop = false

  // QR scanning is best-effort: only offered where BarcodeDetector exists.
  let canScan = $state(false)
  let scanning = $state(false)
  let scanError = $state('')
  let video = $state<HTMLVideoElement>()
  let stream: MediaStream | null = null

  onMount(() => {
    canScan = 'BarcodeDetector' in window
    if (seed) void probe_() // arriving from a scanned or opened link
    return () => stopCamera()
  })

  function stopCamera() {
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    scanning = false
  }

  async function startScan() {
    scanError = ''
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      scanning = true
      await new Promise((r) => setTimeout(r, 50)) // let the <video> mount
      if (video) {
        video.srcObject = stream
        await video.play()
      }
      const det = new (window as any).BarcodeDetector({ formats: ['qr_code'] })
      const tick = async () => {
        if (!scanning || !video) return
        try {
          const found = await det.detect(video)
          const raw = found[0]?.rawValue as string | undefined
          if (raw) {
            const parsed = parsePairPayload(raw)
            if (parsed) {
              host = parsed.host
              code = parsed.code
              stopCamera()
              await probe_()
              return
            }
          }
        } catch {
          /* transient decoder hiccups are normal between frames */
        }
        setTimeout(tick, 250)
      }
      void tick()
    } catch (e) {
      stopCamera()
      scanError = e instanceof Error && e.name === 'NotAllowedError' ? 'Camera access was declined.' : 'No camera available on this device.'
    }
  }

  function cancelScan() {
    stopCamera()
  }

  async function showCode() {
    showing = true
    error = ''
    if (!host.trim()) host = 'stillpost.dev'
    try {
      shown = await pairingStart()
      showLeft = 600
      showStop = false
      void waitBeacon()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
      showing = false
    }
  }

  /** Polls until the account holder publishes the beacon for this code,
   * then hands the session to the normal confirm flow. */
  async function waitBeacon() {
    while (!showStop && showLeft > 0) {
      await new Promise((r) => setTimeout(r, 2500))
      if (showStop) return
      showLeft -= 2.5
      try {
        probe = await pairingProbe(host.trim(), shown!.code)
        showing = false
        step = 'confirm'
        return
      } catch (e) {
        if (e instanceof RelayError && e.status !== 'PAIRING_NOT_FOUND') {
          error = e.message
          showing = false
          return
        }
        /* not published yet: keep waiting */
      }
    }
    if (!showStop) {
      error = 'The pairing window closed. Show a fresh code.'
      showing = false
    }
  }

  function cancelShow() {
    showStop = true
    showing = false
    shown = null
  }

  async function probe_() {
    busy = true
    error = ''
    status = 'Checking the code…'
    if (step === 'form') step = 'checking'
    try {
      probe = await pairingProbe(host, code)
      step = 'confirm'
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      step = 'form'
    } finally {
      busy = false
      status = ''
    }
  }

  async function join() {
    if (!probe) return
    busy = true
    error = ''
    step = 'joining'
    try {
      await pairingComplete(probe, (t) => (stepText = t))
      step = 'done'
    } catch (err) {
      error = err instanceof RelayError ? err.message : String(err)
      step = 'confirm'
      if (err instanceof RelayError && err.status === 'PAIRING_NOT_FOUND') {
        // The window closed while we waited; start the code entry over.
        probe = null
        step = 'form'
      }
    } finally {
      busy = false
    }
  }

</script>

<main class="pairing">
  <section class="intro">
    <h1>Add this device to your account.</h1>
    <p class="lede">
      A device that already holds the account sends its keys across, sealed so that only this device can open them. The
      relay passes the sealed bundle along but can't read a word of it.
    </p>
    <ul class="facts">
      <li>This device makes its own keys first; the account root arrives encrypted.</li>
      <li>The code proves the two devices are talking about the same account.</li>
      <li>Nothing is stored here until you confirm the account you saw.</li>
    </ul>
  </section>

  <section class="panel">
    {#if step === 'form' && !showing}
      <form class="stack" onsubmit={(e) => (e.preventDefault(), probe_())}>
        <h2>Enter the pairing code</h2>
        <p class="muted lede">On your other device, open Stillpost, choose the relay, then <b>Add a device</b>.</p>
        <label class="stack tight">
          <span class="label">Relay</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input class="field" bind:value={host} placeholder="relay.example.org" autocomplete="url" spellcheck="false" autofocus />
        </label>
        <label class="stack tight">
          <span class="label">Code</span>
          <input
            class="field code"
            bind:value={code}
            placeholder="XXXX-XXXX-XXXX-…"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            maxlength="47"
          />
        </label>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <div class="actions">
          <button class="btn" disabled={busy || !host.trim() || !code.trim()}>{busy ? status : 'Continue'}</button>
          {#if canScan && !busy}
            <button type="button" class="btn quiet" onclick={startScan}>Scan a QR code</button>
          {/if}
          <button type="button" class="btn quiet" onclick={showCode}>Show a code instead</button>
          <button type="button" class="btn quiet" onclick={onCancel}>Back</button>
        </div>
        {#if scanError}<p class="muted small">{scanError}</p>{/if}
      </form>
    {:else if showing && shown}
      <div class="stack">
        <h2>Show this to your other device</h2>
        <p class="muted lede">On the device holding the account, choose <b>Add a device</b>, then <b>Scan the new device's code</b>.</p>
        <label class="stack tight">
          <span class="label">Relay the account lives on</span>
          <input class="field" bind:value={host} placeholder="stillpost.dev" autocomplete="url" spellcheck="false" />
        </label>
        <div class="qr">{@html showLink ? renderSVG(showLink, { pixelSize: 6, border: 2, whiteColor: '#ffffff', blackColor: '#12152a' }) : ''}</div>
        <p class="code-groups tabular">{shown.code}</p>
        <p class="muted small">Waiting for {host.trim()} — {Math.max(0, Math.ceil(showLeft / 60))} minutes left. The relay sees only a hash of this code.</p>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <div class="actions"><button type="button" class="btn quiet" onclick={cancelShow}>Cancel</button></div>
      </div>
    {:else if step === 'confirm' && probe}
      <div class="stack">
        <h2>Join this account?</h2>
        <div class="account">
          <p class="who"><bdi>{probe.account.username}</bdi><span class="at">@{probe.host}</span></p>
          <p class="muted small">Added {new Date(probe.account.created_at * 1000).toLocaleDateString()}</p>
        </div>
        <Fingerprint hex={probe.info.root_fingerprint} />
        <p class="muted small">
          Check the relay fingerprint against the one on your other device (Relay details). Then confirm that this is the
          account you mean to join — afterwards this browser holds its keys.
        </p>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <div class="actions">
          <button class="btn" disabled={busy} onclick={join}>{busy ? stepText : 'Join this account'}</button>
          <button class="btn quiet" onclick={onCancel}>Cancel</button>
        </div>
      </div>
    {:else if step === 'checking'}
      <div class="stack center">
        <div class="spinner" aria-busy="true"></div>
        <p class="progress">Checking the code…</p>
      </div>
    {:else if step === 'joining'}
      <div class="stack center">
        <div class="spinner" aria-busy="true"></div>
        <p class="progress">{stepText || 'Preparing…'}</p>
        <p class="muted small">Keep this tab open. The other device approves the request and seals the account keys to this one.</p>
      </div>
    {:else if step === 'done'}
      <div class="stack">
        <h2>This device is in.</h2>
        <p class="muted lede">
          {probe ? `${probe.account.username}@${probe.host}` : 'Your account'} now lives here too. Letters sent to you
          arrive on every device with the account.
        </p>
        <div class="actions">
          <button class="btn" onclick={onDone}>Open Stillpost</button>
        </div>
      </div>
    {/if}
  </section>
</main>

{#if scanning}
  <div class="cam" role="dialog" aria-label="Scan a pairing QR code">
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <video bind:this={video} playsinline muted></video>
    <p class="muted">Point the camera at the QR code on your other device.</p>
    <button class="btn quiet" onclick={cancelScan}>Stop scanning</button>
  </div>
{/if}

<style>
  .pairing {
    min-height: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    align-items: center;
    gap: clamp(2rem, 6vw, 6rem);
    padding: clamp(1.5rem, 6vw, 5rem);
    max-width: 78rem;
    margin: 0 auto;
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
  .stack {
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
  }
  .stack.tight {
    gap: 0.4rem;
  }
  .stack.center {
    align-items: center;
    text-align: center;
  }
  h2 {
    font-size: var(--t-xl);
    line-height: 1.15;
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .lede {
    font-size: var(--t-md);
    max-width: 34rem;
  }
  .lede b {
    color: var(--ink);
    font-weight: 600;
  }
  .label {
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .code {
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .actions {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
    margin-top: 0.3rem;
  }
  .account {
    padding: 0.9rem 1rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--fog);
  }
  .who {
    font-size: var(--t-lg);
    font-weight: 650;
    word-break: break-all;
  }
  .at {
    color: var(--graphite);
    font-weight: 500;
  }
  .spinner {
    width: 2.2rem;
    height: 2.2rem;
    border-radius: 50%;
    border: 3px solid var(--rule);
    border-top-color: var(--patina);
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .progress {
    font-weight: 600;
    min-height: 1.4em;
  }
  .cam {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: grid;
    place-content: center;
    gap: 1rem;
    justify-items: center;
    background: color-mix(in srgb, var(--ink) 88%, transparent);
    color: #fff;
  }
  .cam video {
    width: min(80vw, 30rem);
    aspect-ratio: 1;
    object-fit: cover;
    border-radius: var(--radius-m);
    background: #000;
  }
  @media (max-width: 860px) {
    .pairing {
      grid-template-columns: 1fr;
      align-items: start;
    }
    h1 {
      font-size: var(--t-xxl, var(--t-xl));
    }
  }
</style>
