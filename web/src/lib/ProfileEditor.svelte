<script lang="ts">
  import { untrack } from 'svelte'
  import { app, relayById, addressOf, publishProfile, ProfileError } from './app.svelte'
  import { core } from './core'
  import { prepareAvatar, type PreparedAvatar } from './avatar'
  import Avatar from './Avatar.svelte'

  let { relayId, onDone }: { relayId: string; onDone: () => void } = $props()

  const relay = $derived(relayById(relayId))
  const initial = untrack(() => relayById(relayId)?.account?.profile)

  // Field definitions (§31.4–§31.5). `prefix` is shown, never stored.
  const about = [
    { key: 'name', label: 'Name', max: 64, hint: 'How you’d like to appear. People can still rename you for themselves.' },
    { key: 'pronouns', label: 'Pronouns', max: 32, placeholder: 'they/them' },
    { key: 'location', label: 'Location', max: 64, placeholder: 'City, or anything you like' },
  ]
  const links = [
    { key: 'url', label: 'Website', prefix: '', placeholder: 'https://example.org', invalid: 'Use a full https:// address.' },
    { key: 'com.x', label: 'X', prefix: '@', placeholder: 'handle', invalid: 'Up to 15 letters, numbers or underscores, without the @.' },
    { key: 'com.github', label: 'GitHub', prefix: 'github.com/', placeholder: 'username', invalid: 'Letters, numbers and dashes, up to 39.' },
    { key: 'social.bsky', label: 'Bluesky', prefix: '@', placeholder: 'you.bsky.social', invalid: 'A domain-style handle such as you.bsky.social.' },
    { key: 'org.mastodon', label: 'Mastodon', prefix: '@', placeholder: 'you@instance.social', invalid: 'Your full address, like you@instance.social.' },
    { key: 'org.telegram', label: 'Telegram', prefix: 't.me/', placeholder: 'username', invalid: '5–32 letters, numbers or underscores.' },
  ]

  let values = $state<Record<string, string>>({ description: '', ...Object.fromEntries([...about, ...links].map((f) => [f.key, ''])), ...(initial?.text ?? {}) })
  let avatarChoice = $state<'keep' | 'none' | PreparedAvatar>(initial?.avatar ? 'keep' : 'none')
  let invalid = $state<Record<string, boolean>>({})
  let serverBad = $state<string[]>([])
  let busy = $state(false)
  let error = $state('')
  let saved = $state(false)
  let fileInput = $state<HTMLInputElement>()

  const policy = $derived(relay?.info.profile_policy ?? { any_key: false, keys: [], max_bytes: 4096 })
  const supports = (k: string) => ['name', 'description', 'avatar'].includes(k) || policy.any_key || policy.keys.includes(k)
  const shownAbout = $derived(about.filter((f) => supports(f.key)))
  const shownLinks = $derived(links.filter((f) => supports(f.key)))
  const preview = $derived(avatarChoice === 'keep' ? initial?.avatarUrl : avatarChoice === 'none' ? undefined : avatarChoice.url)
  const count = (v: string) => [...v.trim()].length
  const anyInvalid = $derived(Object.values(invalid).some(Boolean))

  async function check(key: string) {
    saved = false
    serverBad = serverBad.filter((k) => k !== key)
    // People paste handles with their @; the stored value never has one.
    if (['com.x', 'social.bsky', 'org.mastodon'].includes(key)) values[key] = (values[key] ?? '').replace(/^@/, '')
    invalid[key] = !(await core<boolean>('profile_value_ok', { key, value: values[key] ?? '' }))
  }

  async function pickFile(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0]
    if (!f) return
    error = ''
    try {
      avatarChoice = await prepareAvatar(f)
      saved = false
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      if (fileInput) fileInput.value = ''
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault()
    if (anyInvalid || !relay) return
    busy = true
    error = ''
    serverBad = []
    try {
      const text: Record<string, string> = {}
      for (const [k, v] of Object.entries(values)) if (supports(k) && v.trim()) text[k] = v
      await publishProfile(
        relay.id,
        text,
        avatarChoice === 'keep' ? 'keep' : avatarChoice === 'none' ? null : { bytes: avatarChoice.bytes, type: avatarChoice.type },
      )
      saved = true
    } catch (err) {
      if (err instanceof ProfileError) serverBad = err.keys
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  const bad = (k: string) => invalid[k] || serverBad.includes(k)
</script>

{#if relay?.account}
  <form class="editor" onsubmit={save} novalidate>
    <header>
      <h2>Your profile on {relay.host}</h2>
      <p class="public">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M1.75 8h12.5M8 1.75c2 2 2 10.5 0 12.5M8 1.75c-2 2-2 10.5 0 12.5" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>
        <span>Public. Anyone who looks up <b>{addressOf(relay)}</b> can see it. Every field is optional.</span>
      </p>
    </header>

    <div class="picture">
      {#if preview}
        <Avatar id={app.vault.identity?.account_id ?? ''} url={preview} size={88} stamp={false} label="Your picture" />
      {:else}
        <label for="avatar-file" class="slot" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 8.5h3l1.6-2.2h6.8L17 8.5h3v10H4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /><circle cx="12" cy="13.3" r="3.3" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
        </label>
      {/if}
      <div class="picture-actions">
        <input bind:this={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/*" class="visually-hidden" id="avatar-file" onchange={pickFile} />
        <label for="avatar-file" class="btn quiet small">{preview ? 'Change picture' : 'Add a picture'}</label>
        {#if preview}<button type="button" class="btn quiet small" onclick={() => ((avatarChoice = 'none'), (saved = false))}>Remove</button>{/if}
        <p class="note">Cropped square. Location and camera details are removed before it leaves this device.</p>
      </div>
    </div>

    <fieldset>
      <legend>About you</legend>
      {#each shownAbout as f (f.key)}
        <div class="field-row" class:bad={bad(f.key)}>
          <div class="label-row">
            <label for="pf-{f.key}">{f.label}</label>
            <span class="count tabular" class:over={count(values[f.key]) > f.max}>{count(values[f.key])}/{f.max}</span>
          </div>
          <input id="pf-{f.key}" name={f.key} class="field" bind:value={values[f.key]} oninput={() => check(f.key)} placeholder={f.placeholder ?? ''} autocomplete="off" aria-invalid={bad(f.key)} />
          {#if bad(f.key)}<p class="why">Keep it to {f.max} characters on one line, without control or direction-override characters.</p>{:else if f.hint}<p class="note">{f.hint}</p>{/if}
        </div>
      {/each}
      <div class="field-row" class:bad={bad('description')}>
        <div class="label-row">
          <label for="pf-description">About</label>
          <span class="count tabular" class:over={count(values.description) > 280}>{count(values.description)}/280</span>
        </div>
        <textarea id="pf-description" name="description" class="field" rows="3" bind:value={values.description} oninput={() => check('description')} aria-invalid={bad('description')}></textarea>
        {#if bad('description')}<p class="why">Up to 280 characters, without control or direction-override characters.</p>{/if}
      </div>
    </fieldset>

    {#if shownLinks.length}
      <fieldset>
        <legend>Links</legend>
        <p class="note">These are claims, not proof. People see them as things you say about yourself.</p>
        {#each shownLinks as f (f.key)}
          <div class="field-row link" class:bad={bad(f.key)}>
            <label for="pf-{f.key}">{f.label}</label>
            <div class="adorned">
              {#if f.prefix}<span class="prefix" aria-hidden="true">{f.prefix}</span>{/if}
              <input id="pf-{f.key}" name={f.key} bind:value={values[f.key]} oninput={() => check(f.key)} placeholder={f.placeholder} autocomplete="off" autocapitalize="none" spellcheck="false" aria-invalid={bad(f.key)} />
            </div>
            {#if bad(f.key)}<p class="why">{f.invalid}</p>{/if}
          </div>
        {/each}
      </fieldset>
    {:else}
      <p class="note">This relay stores names, pictures and descriptions only, so there's nowhere to add links.</p>
    {/if}

    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button class="btn" disabled={busy || anyInvalid}>{busy ? 'Signing and publishing…' : saved ? 'Published' : 'Publish profile'}</button>
      <button type="button" class="btn quiet" onclick={onDone}>{saved ? 'Done' : 'Cancel'}</button>
    </div>
  </form>
{/if}

<style>
  .editor {
    display: grid;
    gap: 1.4rem;
  }
  h2 {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .public {
    margin-top: 0.4rem;
    display: flex;
    gap: 0.45rem;
    align-items: baseline;
    font-size: var(--t-sm);
    color: var(--graphite);
  }
  .slot {
    flex: none;
    width: 88px;
    height: 88px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1.5px dashed var(--rule-strong);
    color: var(--graphite);
    cursor: pointer;
  }
  .slot:hover {
    border-color: var(--ink);
    color: var(--ink);
  }
  .public svg {
    flex: none;
    transform: translateY(2px);
  }
  .public b {
    color: var(--ink);
    font-weight: 600;
    word-break: break-all;
  }
  .picture {
    display: flex;
    gap: 1.1rem;
    align-items: center;
  }
  .picture-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .picture-actions .note {
    flex-basis: 100%;
  }
  .small {
    min-height: 2.1rem;
    padding: 0 0.85rem;
    font-size: var(--t-sm);
    cursor: pointer;
  }
  fieldset {
    border: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.9rem;
  }
  legend {
    font-size: var(--t-xs);
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--graphite);
    margin-bottom: 0.3rem;
  }
  .field-row {
    display: grid;
    gap: 0.35rem;
  }
  .label-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  label {
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .count {
    font-size: var(--t-xs);
    color: var(--graphite);
  }
  .count.over {
    color: var(--wax);
    font-weight: 600;
  }
  textarea.field {
    resize: vertical;
    min-height: 5rem;
    line-height: 1.45;
    padding-top: 0.6rem;
  }
  .link {
    grid-template-columns: 6.5rem 1fr;
    align-items: center;
    column-gap: 0.8rem;
  }
  .link .why {
    grid-column: 2;
  }
  .adorned {
    display: flex;
    align-items: center;
    min-height: 2.5rem;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: var(--sheet);
    padding: 0 0.8rem;
  }
  .adorned:focus-within {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .prefix {
    color: var(--graphite);
    white-space: nowrap;
  }
  .adorned input {
    flex: 1;
    min-width: 0;
    border: none;
    background: none;
    outline: none;
    padding: 0;
    font: inherit;
    color: var(--ink);
  }
  .adorned input::placeholder {
    color: color-mix(in srgb, var(--graphite) 70%, transparent);
  }
  .bad .field,
  .bad .adorned {
    border-color: var(--wax);
  }
  .why {
    font-size: var(--t-xs);
    color: var(--wax);
    font-weight: 600;
  }
  .note {
    font-size: var(--t-xs);
    color: var(--graphite);
    line-height: 1.45;
  }
  .actions {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  @media (max-width: 520px) {
    .link {
      grid-template-columns: 1fr;
    }
    .link .why {
      grid-column: 1;
    }
  }
</style>
