<script lang="ts">
  import { tick } from 'svelte'
  import { app, relayById, contactName, profileOf, lookalikeOf, send, retry, markRead, markVerified, unverify, safetyCode, setNickname } from './app.svelte'
  import type { Conversation } from './types'
  import Postmark from './Postmark.svelte'
  import Avatar from './Avatar.svelte'
  import { dayLabel, formatTime } from './time'

  let { conv, onBack }: { conv: Conversation; onBack: () => void } = $props()

  let draft = $state('')
  let scroller = $state<HTMLDivElement>()
  let verifyDialog = $state<HTMLDialogElement>()
  let code = $state('')
  let contactDialog = $state<HTMLDialogElement>()
  let nameDraft = $state('')

  const contact = $derived(app.vault.contacts[conv.contactId])
  const relay = $derived(relayById(conv.relayId))
  const address = $derived(relay && contact ? `${contact.addresses[relay.id]}@${relay.host}` : '')
  const verified = $derived(!!contact?.verifiedAt && !contact?.identityWarning)
  const profile = $derived(profileOf(contact, conv.relayId))
  const lookalike = $derived(contact ? lookalikeOf(contact, conv.relayId) : undefined)

  // Links from the profile (§31.5). Built only from validated values and
  // opened only when the user clicks.
  const linkDefs: { key: string; label: string; href: (v: string) => string; show: (v: string) => string }[] = [
    { key: 'url', label: 'Website', href: (v) => v, show: (v) => v.replace(/^https:\/\//, '').replace(/\/$/, '') },
    { key: 'com.x', label: 'X', href: (v) => `https://x.com/${v}`, show: (v) => `@${v}` },
    { key: 'com.github', label: 'GitHub', href: (v) => `https://github.com/${v}`, show: (v) => v },
    { key: 'social.bsky', label: 'Bluesky', href: (v) => `https://bsky.app/profile/${v}`, show: (v) => `@${v}` },
    { key: 'org.mastodon', label: 'Mastodon', href: (v) => { const [u, h] = v.split('@'); return `https://${h}/@${u}` }, show: (v) => `@${v}` },
    { key: 'org.telegram', label: 'Telegram', href: (v) => `https://t.me/${v}`, show: (v) => `t.me/${v}` },
  ]
  const profileLinks = $derived(linkDefs.filter((d) => profile?.text[d.key]).map((d) => ({ ...d, value: profile!.text[d.key] })))

  // Group consecutive messages by day for date headings.
  const days = $derived.by(() => {
    const out: { label: string; items: typeof conv.messages }[] = []
    for (const m of conv.messages) {
      const label = dayLabel(m.at)
      if (out.length === 0 || out[out.length - 1].label !== label) out.push({ label, items: [] })
      out[out.length - 1].items.push(m)
    }
    return out
  })

  $effect(() => {
    void conv.messages.length
    markRead(conv.id)
    tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }))
  })

  async function submit(e?: Event) {
    e?.preventDefault()
    const text = draft
    if (!text.trim()) return
    draft = ''
    await send(conv.id, text)
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  async function openVerify() {
    code = await safetyCode(conv.contactId)
    verifyDialog?.showModal()
  }

  function openContact() {
    nameDraft = contact?.nickname ?? ''
    contactDialog?.showModal()
  }

  async function saveName(e: SubmitEvent) {
    e.preventDefault()
    await setNickname(conv.contactId, nameDraft)
  }

  const stateLabel: Record<string, string> = {
    sending: 'Sending…',
    sent: 'Delivered to relay',
    waiting: 'Queued',
    failed: 'Not sent',
  }
</script>

<div class="conv">
  <header class="head">
    <button class="back" onclick={onBack} aria-label="Back to letters">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <button class="who" onclick={openContact} title="Contact details">
      <Avatar id={conv.contactId} url={profile?.avatarUrl} size={44} label="" />
      <span class="who-text">
        <span class="name"><bdi>{contact ? contactName(contact, conv.relayId) : 'Unknown'}</bdi></span>
        {#if contact && contactName(contact, conv.relayId) !== address}<span class="addr">{address}</span>{/if}
      </span>
    </button>
    <button class="trust" class:verified class:warning={!!contact?.identityWarning} onclick={openVerify}>
      {#if contact?.identityWarning}
        Identity changed
      {:else if verified}
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
        Verified
      {:else}
        Not verified
      {/if}
    </button>
  </header>

  {#if lookalike && !contact?.identityWarning}
    <p class="banner" role="alert">
      This account uses the same name as {contactName(lookalike)}, whom you've verified, but it's a different account. Check the
      address before trusting it.
    </p>
  {/if}
  {#if contact?.identityWarning}
    <p class="banner" role="alert">{contact.identityWarning} Compare safety codes again before sending anything sensitive.</p>
  {/if}

  <div class="scroll" bind:this={scroller}>
    {#if conv.messages.length === 0}
      <div class="first">
        <p>This conversation is end-to-end encrypted. Only {contact ? contactName(contact, conv.relayId) : 'they'} can open your letters.</p>
        {#if !verified}<button class="linkish" onclick={openVerify}>Compare safety codes first</button>{/if}
      </div>
    {/if}
    {#each days as day}
      <h3 class="day">{day.label}</h3>
      <ol class="messages">
        {#each day.items as m (m.id)}
          <li class="msg {m.from}" class:pending={m.state === 'sending'}>
            <div class="bubble">{m.text}</div>
            <div class="meta">
              <span class="tabular">{formatTime(m.at)}</span>
              {#if m.from === 'me' && m.state !== 'sent'}
                <span class:problem={m.state === 'failed'} class:queued={m.state === 'waiting'}>{stateLabel[m.state]}</span>
              {/if}
            </div>
            {#if m.state === 'waiting'}
              <div class="detail">
                {m.detail ? `${m.detail} ` : ''}Stillpost will keep trying{m.nextTry ? `, next ${formatTime(m.nextTry)}` : ''}.
                <button class="linkish" onclick={() => retry(conv.id, m.id)}>Try now</button>
              </div>
            {:else if m.detail && m.state === 'failed'}
              <div class="detail">
                {m.detail}
                <button class="linkish" onclick={() => retry(conv.id, m.id)}>Try again</button>
              </div>
            {/if}
          </li>
        {/each}
      </ol>
    {/each}
  </div>

  <form class="composer" onsubmit={submit}>
    <label class="visually-hidden" for="draft">Letter</label>
    <textarea id="draft" name="draft" bind:value={draft} onkeydown={onKey} rows="1" placeholder="Write a letter"></textarea>
    <button class="btn" disabled={!draft.trim()}>Send</button>
  </form>
</div>

<dialog bind:this={contactDialog}>
  {#if contact}
    <div class="contact">
      <div class="contact-head">
        <Avatar id={conv.contactId} url={profile?.avatarUrl} size={88} />
        <div class="contact-names">
          <h2><bdi>{contactName(contact, conv.relayId)}</bdi></h2>
          {#if contact.nickname && profile?.text.name}<p class="muted small">Calls themself <bdi>{profile.text.name}</bdi></p>{/if}
          <p class="contact-addr">{address}</p>
          {#if profile?.text.pronouns || profile?.text.location}
            <p class="muted small">
              {#if profile.text.pronouns}<bdi>{profile.text.pronouns}</bdi>{/if}{#if profile.text.pronouns && profile.text.location}<span class="sep" aria-hidden="true">·</span>{/if}{#if profile.text.location}<bdi>{profile.text.location}</bdi>{/if}
            </p>
          {/if}
        </div>
      </div>

      {#if profile?.text.description}<p class="bio"><bdi>{profile.text.description}</bdi></p>{/if}

      {#if profileLinks.length}
        <ul class="links">
          {#each profileLinks as l (l.key)}
            <li>
              <span class="link-label">{l.label}</span>
              <a href={l.href(l.value)} target="_blank" rel="noopener noreferrer nofollow"><bdi>{l.show(l.value)}</bdi></a>
            </li>
          {/each}
        </ul>
      {/if}

      {#if profile}
        <p class="claim">
          Name, picture and links are published by this person and signed with their key, but nobody has checked them. Who
          they really are rests on the safety code.
        </p>
      {:else}
        <p class="claim">This person hasn't published a profile on {relay?.host}.</p>
      {/if}

      <form class="nick" onsubmit={saveName}>
        <label for="nickname" class="nick-label">Your name for them</label>
        <div class="nick-row">
          <input id="nickname" name="nickname" class="field" bind:value={nameDraft} placeholder={profile?.text.name ?? 'Only you will see this'} autocomplete="off" />
          <button class="btn quiet small-btn" disabled={(nameDraft.trim() || undefined) === contact.nickname}>Save</button>
        </div>
        <p class="muted small">Overrides their published name everywhere on this device.</p>
      </form>

      <div class="row">
        <button class="btn quiet" onclick={() => { contactDialog?.close(); openVerify() }}>
          {verified ? 'View safety code' : 'Compare safety codes'}
        </button>
        <button class="btn quiet" onclick={() => contactDialog?.close()}>Close</button>
      </div>
    </div>
  {/if}
</dialog>

<dialog bind:this={verifyDialog}>
  <div class="verify">
    <h2>Compare safety codes</h2>
    <div class="pair">
      <figure>
        <Postmark id={app.vault.identity?.account_id ?? ''} size={64} />
        <figcaption>You</figcaption>
      </figure>
      <svg class="link" viewBox="0 0 40 8" aria-hidden="true"><path d="M0 4h40" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 3" /></svg>
      <figure>
        <Postmark id={conv.contactId} size={64} />
        <figcaption>{contact ? contactName(contact, conv.relayId) : ''}</figcaption>
      </figure>
    </div>
    <div class="code tabular" aria-label="Safety code">
      {#each code.split(' ') as g}<span>{g}</span>{/each}
    </div>
    <p class="muted">
      Read these 60 digits to each other in person or on a call you trust. Your postmarks should match too. If every
      group is the same on both screens, nobody is between you.
    </p>
    <div class="row">
      {#if verified}
        <button class="btn quiet" onclick={async () => { await unverify(conv.contactId); verifyDialog?.close() }}>Remove verification</button>
      {:else}
        <button class="btn patina" onclick={async () => { await markVerified(conv.contactId); verifyDialog?.close() }}>They match. Mark verified</button>
      {/if}
      <button class="btn quiet" onclick={() => verifyDialog?.close()}>Close</button>
    </div>
  </div>
</dialog>

<style>
  .conv {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.8rem 1.25rem;
    border-bottom: 1px solid var(--rule);
  }
  .back {
    display: none;
    border: none;
    background: none;
    padding: 0.3rem;
    margin-left: -0.4rem;
    cursor: pointer;
    border-radius: var(--radius-s);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    border: none;
    background: none;
    padding: 0.2rem 0.4rem 0.2rem 0.2rem;
    margin-left: -0.2rem;
    border-radius: 999px;
    cursor: pointer;
    text-align: left;
  }
  .who:hover {
    background: var(--fog);
  }
  .who-text {
    min-width: 0;
    display: grid;
  }
  .name {
    font-size: var(--t-md);
    font-weight: 650;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .contact {
    padding: clamp(1.25rem, 4vw, 2rem);
    display: grid;
    gap: 1.1rem;
  }
  .contact-head {
    display: flex;
    gap: 1.1rem;
    align-items: center;
  }
  .contact-names {
    min-width: 0;
    display: grid;
    gap: 0.15rem;
  }
  .contact-names h2 {
    font-size: var(--t-lg);
    font-weight: 650;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .contact-addr {
    font-size: var(--t-sm);
    font-weight: 600;
    word-break: break-all;
  }
  .small {
    font-size: var(--t-sm);
  }
  .sep {
    margin: 0 0.4em;
  }
  .bio {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
  .links {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0;
    border-top: 1px solid var(--rule);
  }
  .links li {
    display: flex;
    gap: 1rem;
    justify-content: space-between;
    align-items: baseline;
    padding: 0.55rem 0;
    border-bottom: 1px solid var(--rule);
    font-size: var(--t-sm);
  }
  .link-label {
    color: var(--graphite);
    flex: none;
  }
  .links a {
    color: var(--ink);
    font-weight: 600;
    text-underline-offset: 0.2em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .claim {
    font-size: var(--t-xs);
    color: var(--graphite);
    line-height: 1.45;
    padding: 0.7rem 0.8rem;
    border-radius: var(--radius-s);
    background: var(--fog);
  }
  .nick {
    display: grid;
    gap: 0.4rem;
  }
  .nick-label {
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .nick-row {
    display: flex;
    gap: 0.5rem;
  }
  .nick-row .field {
    flex: 1;
    min-height: 2.5rem;
  }
  .small-btn {
    min-height: 2.5rem;
    padding: 0 1rem;
  }
  .addr {
    font-size: var(--t-xs);
    color: var(--graphite);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trust {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.35rem 0.8rem;
    border-radius: 999px;
    border: 1px solid var(--rule-strong);
    background: none;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--graphite);
    cursor: pointer;
  }
  .trust.verified {
    border-color: transparent;
    background: var(--patina-wash);
    color: var(--patina);
  }
  .trust.warning {
    border-color: transparent;
    background: var(--wax-wash);
    color: var(--wax);
  }
  .banner {
    margin: 0;
    padding: 0.6rem 1.25rem;
    background: var(--wax-wash);
    color: var(--wax);
    font-size: var(--t-sm);
    font-weight: 550;
  }

  .scroll {
    flex: 1;
    overflow-y: auto;
    padding: 1rem clamp(1rem, 4vw, 3rem) 1.5rem;
    min-height: 0;
  }
  .first {
    max-width: 26rem;
    margin: 3rem auto 1rem;
    text-align: center;
    color: var(--graphite);
    display: grid;
    gap: 0.5rem;
    justify-items: center;
  }
  .day {
    margin: 1.4rem 0 0.8rem;
    text-align: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--graphite);
  }
  .messages {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.5rem;
  }
  .msg {
    display: grid;
    max-width: min(34rem, 78%);
    gap: 0.2rem;
  }
  .msg.me {
    justify-self: end;
    justify-items: end;
  }
  .msg.them {
    justify-self: start;
  }
  .bubble {
    padding: 0.6rem 0.9rem;
    border-radius: 16px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.45;
  }
  .them .bubble {
    background: var(--bubble);
    border-bottom-left-radius: 5px;
  }
  .me .bubble {
    background: var(--ink);
    color: var(--on-ink);
    border-bottom-right-radius: 5px;
  }
  .pending .bubble {
    opacity: 0.6;
  }
  .meta {
    display: flex;
    gap: 0.5rem;
    font-size: var(--t-xs);
    color: var(--graphite);
    padding: 0 0.3rem;
  }
  .problem {
    color: var(--wax);
    font-weight: 600;
  }
  .queued {
    font-weight: 600;
  }
  .detail {
    max-width: 24rem;
    font-size: var(--t-xs);
    color: var(--graphite);
    text-align: right;
    padding: 0 0.3rem;
  }
  .linkish {
    border: none;
    background: none;
    padding: 0;
    color: var(--ink);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 0.2em;
    cursor: pointer;
    font-size: inherit;
  }

  .composer {
    display: flex;
    align-items: flex-end;
    gap: 0.6rem;
    padding: 0.8rem 1.25rem 1rem;
    border-top: 1px solid var(--rule);
  }
  textarea {
    flex: 1;
    resize: none;
    field-sizing: content;
    max-height: 10rem;
    min-height: 2.5rem;
    padding: 0.55rem 0.9rem;
    border: 1px solid var(--rule-strong);
    border-radius: 20px;
    background: var(--fog);
    line-height: 1.45;
  }
  textarea::placeholder {
    color: var(--graphite);
  }

  .verify {
    padding: clamp(1.25rem, 4vw, 2rem);
    display: grid;
    gap: 1.25rem;
  }
  .verify h2 {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .pair {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
  }
  .pair figure {
    margin: 0;
    display: grid;
    justify-items: center;
    gap: 0.4rem;
    max-width: 8rem;
  }
  .pair figcaption {
    font-size: var(--t-sm);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 8rem;
  }
  .link {
    width: 2.5rem;
    color: var(--rule-strong);
  }
  .code {
    display: grid;
    grid-template-columns: repeat(4, auto);
    justify-content: center;
    gap: 0.5rem 1.4rem;
    padding: 1.1rem;
    border-radius: var(--radius-s);
    background: var(--fog);
    font-size: var(--t-lg);
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
  }

  @media (max-width: 760px) {
    .back {
      display: grid;
    }
    .head {
      padding: 0.7rem 1rem;
    }
    .code {
      grid-template-columns: repeat(3, auto);
      font-size: var(--t-md);
    }
  }
</style>
