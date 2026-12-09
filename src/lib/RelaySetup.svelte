<script lang="ts">
  import { t } from './i18n'
  import { createAccount, checkHandle, handleProblem, inspectRelay, trustRelay, relayById, addressOf } from './app.svelte'
  import { untrack } from 'svelte'
  import type { RelayInfo } from './types'
  import Postmark from './Postmark.svelte'
  import Fingerprint from './Fingerprint.svelte'
  import ProtocolBadges from './ProtocolBadges.svelte'

  let { onDone, startAt = null, onRecover = null }: { onDone: () => void; startAt?: string | null; onRecover?: ((relayId: string) => void) | null } = $props()

  type Step = 'lookup' | 'confirm' | 'account' | 'done'
  // Read once at mount; the dialog re-mounts this component via {#key}.
  const initial = untrack(() => startAt)
  let step = $state<Step>(initial ? 'account' : 'lookup')
  let input = $state('')
  let busy = $state(false)
  let status = $state('')
  let error = $state('')
  let found = $state<{ url: string; info: RelayInfo; host: string; label?: string } | null>(null)
  let relayId = $state<string | null>(initial)
  let copied = $state(false)

  // The public relay directory: a small list served from the same origin
  // the app already trusts for its updates. Fetching it is optional - a
  // failure just hides the section, and onboarding never depends on it.
  type DirRelay = { name: string; host: string; note?: string }
  let directory = $state<DirRelay[] | null>(null)
  $effect(() => {
    if (step !== 'lookup' || directory) return
    fetch('/relays.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (Array.isArray(j?.relays) && j.relays.length ? (directory = j.relays) : null))
      .catch(() => {})
  })
  async function doLookup() {
    if (!input.trim() || busy) return
    busy = true
    error = ''
    try {
      found = await inspectRelay(input)
      step = 'confirm'
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }
  async function pick(r: DirRelay) {
    input = r.host
    await doLookup()
  }

  const relay = $derived(relayById(relayId))

  // Account naming: a chosen handle (default) or a private random alias.
  let mode = $state<'handle' | 'private'>('handle')
  let handle = $state('')
  let availability = $state<'idle' | 'checking' | 'free' | 'taken' | 'unknown'>('idle')
  let touched = $state(false)
  const problem = $derived(handleProblem(handle))
  const normalized = $derived(handle.trim().toLowerCase())
  const canCreate = $derived(mode === 'private' || (!problem && availability !== 'taken'))

  // Debounced availability check; a sequence number drops stale answers.
  let seq = 0
  $effect(() => {
    const h = normalized
    const id = relayId
    const ok = mode === 'handle' && !handleProblem(h)
    const mine = ++seq
    if (!ok || !id) {
      availability = 'idle'
      return
    }
    availability = 'checking'
    const t = setTimeout(async () => {
      try {
        const r = await checkHandle(id, h)
        if (mine === seq) availability = r
      } catch {
        if (mine === seq) availability = 'unknown'
      }
    }, 450)
    return () => clearTimeout(t)
  })

  async function lookup(e: SubmitEvent) {
    e.preventDefault()
    await doLookup()
  }

  async function trust() {
    if (!found) return
    await trustRelay(found)
    relayId = found.info.server_id
    if (onRecover) {
      // Recovery mode: the relay is trusted; the caller takes over from
      // here with the phrase entry (SPT/1.1 §8.7).
      onRecover(relayId)
      return
    }
    step = 'account'
  }

  async function create(e?: SubmitEvent) {
    e?.preventDefault()
    touched = true
    if (!relayId || !canCreate) return
    busy = true
    error = ''
    status = 'Making your keys on this device…'
    try {
      await createAccount(relayId, mode === 'handle' ? normalized : null)
      step = 'done'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/USERNAME_UNAVAILABLE|already has that handle/.test(msg)) availability = 'taken'
      error = msg
    } finally {
      busy = false
      status = ''
    }
  }

  async function copy() {
    if (!relay) return
    await navigator.clipboard.writeText(addressOf(relay))
    copied = true
    setTimeout(() => (copied = false), 1600)
  }
</script>

<div class="setup">
  {#if step === 'lookup'}
    <form onsubmit={lookup} class="stack">
      <h2>Add a relay</h2>
      <p class="muted lede">
        A relay holds your letters until you collect them. Use one you run, or one run by someone you trust. It can't read
        what you send.
      </p>
      <label class="stack tight">
        <span class="label">Relay address</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input class="field" name="relay" bind:value={input} placeholder="relay.example.org" autocomplete="url" spellcheck="false" autofocus />
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions">
        <button class="btn" disabled={busy || !input.trim()}>{busy ? 'Looking up…' : 'Look up relay'}</button>
      </div>
      {#if directory}
        <div class="dir">
          <p class="label">{t('relay.directory.label', 'Or start on a public relay')}</p>
          {#each directory as r (r.host)}
            <button class="dir-row" onclick={() => pick(r)} disabled={busy}>
              <span class="dir-name">{r.name}</span>
              <span class="dir-host">{r.host}</span>
              {#if r.note}<span class="dir-note">{r.note}</span>{/if}
            </button>
          {/each}
          <p class="muted small">{t('relay.directory.note', 'These are run by others. Whichever you pick, its fingerprint is shown before you trust it.')}</p>
        </div>
      {/if}
    </form>
  {:else if step === 'confirm' && found}
    <div class="stack">
      <h2>Is this the right relay?</h2>
      <div class="identity">
        <Postmark id={found.info.server_id} size={72} label="Relay postmark" />
        <div>
          <p class="host">{found.host}</p>
          {#if found.label}<p class="muted small">{found.label}</p>{/if}
          <p class="muted small">Relay identity</p>
        </div>
      </div>
      <Fingerprint hex={found.info.root_fingerprint} />
      <ProtocolBadges caps={found.info.capabilities} />
      <p class="muted">
        Compare this fingerprint with the one published by whoever runs the relay. Once you trust it, Stillpost refuses this
        address if it ever presents a different identity.
      </p>
      <div class="actions">
        <button class="btn" onclick={trust}>Trust this relay</button>
        <button class="btn quiet" onclick={() => ((step = 'lookup'), (found = null))}>Back</button>
      </div>
    </div>
  {:else if step === 'account' && relay}
    <form class="stack" onsubmit={create}>
      <h2>Create your account on {relay.host}</h2>
      <p class="muted lede">
        Your keys are made on this device and never leave it. The relay holds only their public halves; the keys
        themselves are the account — there is no separate sign-in.
      </p>

      <fieldset class="choice">
        <legend class="label">Your address</legend>
        <label class="option" class:on={mode === 'handle'}>
          <input type="radio" name="mode" value="handle" bind:group={mode} />
          <span class="opt-title">Choose a handle</span>
          <span class="opt-body">Easy to say and type, like <b>sam@{relay.host}</b>.</span>
        </label>
        <label class="option" class:on={mode === 'private'}>
          <input type="radio" name="mode" value="private" bind:group={mode} />
          <span class="opt-title">Private address</span>
          <span class="opt-body">A random address nobody can guess. You share it by copying.</span>
        </label>
      </fieldset>

      {#if mode === 'handle'}
        <div class="stack tight">
          <label class="label" for="handle">Handle</label>
          <div class="handle-field" class:bad={touched && !!problem} class:taken={availability === 'taken'}>
            <!-- svelte-ignore a11y_autofocus -->
            <input
              id="handle"
              name="handle"
              value={handle}
              oninput={(e) => (handle = e.currentTarget.value = e.currentTarget.value.toLowerCase())}
              onblur={() => (touched = handle.length > 0)}
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              maxlength="32"
              aria-describedby="handle-status handle-note"
              aria-invalid={(touched && !!problem) || availability === 'taken'}
              autofocus
            />
            <label for="handle" class="suffix" aria-hidden="true">@{relay.host}</label>
          </div>
          <p id="handle-status" class="hint" aria-live="polite">
            {#if !handle}
              3–32 letters, numbers, dots, dashes or underscores.
            {:else if problem}
              <span class:warn={touched}>{problem}</span>
            {:else if availability === 'checking'}
              Checking…
            {:else if availability === 'free'}
              <span class="ok">
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
                {normalized}@{relay.host} is free
              </span>
            {:else if availability === 'taken'}
              <span class="warn">Taken on this relay. Try another.</span>
            {:else if availability === 'unknown'}
              Couldn't check right now; the relay will confirm when you create the account.
            {/if}
          </p>
          <p id="handle-note" class="note">
            Anyone can check whether a handle exists on this relay, and using the same handle on other relays links those
            accounts. Your handle is never your identity: people confirm it's really you with safety codes.
          </p>
        </div>
      {:else}
        <p class="note">
          The relay assigns a random 39-character address. It can't be guessed or connected to your accounts on other
          relays. People will see a short form of it, and can give you a name only they see.
        </p>
      {/if}

      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions">
        <button class="btn" disabled={busy || !canCreate}>
          {busy ? status : 'Create account'}
        </button>
        {#if !busy}<button type="button" class="btn quiet" onclick={onDone}>Later</button>{/if}
      </div>
    </form>
  {:else if step === 'done' && relay}
    <div class="stack">
      <h2>You're on {relay.host}</h2>
      <p class="muted lede">This is your address on this relay. Share it with people you want to hear from.</p>
      <div class="address">
        <code>{addressOf(relay)}</code>
        <button class="btn quiet small-btn" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <p class="muted small">
        Every new conversation starts unverified. Compare safety codes with each person to confirm nobody is in between.
      </p>
      <div class="actions">
        <button class="btn" onclick={onDone}>Open Stillpost</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .setup {
    width: 100%;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
  }
  .stack.tight {
    gap: 0.4rem;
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
  .label {
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .small {
    font-size: var(--t-sm);
  }
  .dir {
    display: grid;
    gap: 0.5rem;
    padding-top: 0.4rem;
    border-top: 1px solid var(--rule);
  }
  .dir-row {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.15rem 0.75rem;
    padding: 0.55rem 0.8rem;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--surface);
    text-align: left;
    cursor: pointer;
    font: inherit;
    color: inherit;
  }
  .dir-row:hover {
    border-color: var(--ink);
  }
  .dir-name {
    font-weight: 600;
  }
  .dir-host {
    font-family: var(--mono);
    font-size: var(--t-xs);
    opacity: 0.75;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dir-note {
    grid-column: 1 / -1;
    font-size: var(--t-xs);
    opacity: 0.7;
  }
  .actions {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
    margin-top: 0.3rem;
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 1rem;
  }
  .host {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .address {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 0.9rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--sheet);
  }
  code {
    font-family: var(--font);
    font-size: var(--t-base);
    font-weight: 600;
    word-break: break-all;
    flex: 1;
  }
  .choice {
    border: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.6rem;
  }
  .choice legend {
    margin-bottom: 0.5rem;
  }
  .option {
    position: relative;
    display: grid;
    align-content: start;
    gap: 0.25rem;
    padding: 0.8rem 0.9rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--sheet);
    cursor: pointer;
    transition: border-color 0.12s, box-shadow 0.12s;
  }
  .option.on {
    border-color: var(--ink);
    box-shadow: inset 0 0 0 1px var(--ink);
  }
  .option input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .option:has(input:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .opt-title {
    font-weight: 650;
  }
  .opt-body {
    font-size: var(--t-sm);
    color: var(--graphite);
    line-height: 1.4;
  }
  .opt-body b {
    color: var(--ink);
    font-weight: 600;
  }
  .handle-field {
    display: flex;
    align-items: center;
    min-height: 2.75rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--sheet);
    padding: 0 0.9rem;
    cursor: text;
  }
  .handle-field:focus-within {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .handle-field.bad,
  .handle-field.taken {
    border-color: var(--wax);
  }
  .handle-field input {
    flex: 0 1 auto;
    min-width: 3ch;
    max-width: 100%;
    border: none;
    background: none;
    padding: 0;
    outline: none;
    font: inherit;
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink);
    field-sizing: content;
  }
  .suffix {
    flex: 1 1 auto;
    min-width: 0;
    cursor: text;
    font-size: var(--t-md);
    color: var(--graphite);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hint {
    min-height: 1.3em;
    font-size: var(--t-sm);
    color: var(--graphite);
  }
  .ok {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    color: var(--patina);
    font-weight: 600;
  }
  .warn {
    color: var(--wax);
    font-weight: 600;
  }
  .note {
    font-size: var(--t-sm);
    color: var(--graphite);
    max-width: 34rem;
    line-height: 1.45;
  }
  @media (max-width: 520px) {
    .choice {
      grid-template-columns: 1fr;
    }
  }
  .small-btn {
    min-height: 2rem;
    padding: 0 0.8rem;
    font-size: var(--t-sm);
  }
</style>
