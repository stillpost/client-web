<script lang="ts">
  import { tick } from 'svelte'
  import { app, relayById, contactName, strangerName, profileOf, lookalikeOf, send, retry, markRead, markVerified, unverify, safetyCode, setNickname, sendFile, isTyping, sendTyping, sendEdit, sendRetract, deleteMessageLocally, forwardMessage, toggleReaction, reactionPicks, myAccount } from './app.svelte'
  import type { Conversation, Message } from './types'
  import Postmark from './Postmark.svelte'
  import Avatar from './Avatar.svelte'
  import Composer from './Composer.svelte'
  import ContextMenu from './ContextMenu.svelte'
  import { calls, startCall } from './calls.svelte'
  import AttachmentView from './AttachmentView.svelte'
  import Gallery from './Gallery.svelte'
  import { renderMarkdown, onMarkdownClick } from './markdown'
  import { qrWithMark } from './qr'
  import { dayLabel, formatTime, formatWhen } from './time'
  import { now } from './core'

  let { conv, onBack }: { conv: Conversation; onBack: () => void } = $props()

  let scroller = $state<HTMLDivElement>()
  let verifyDialog = $state<HTMLDialogElement>()
  let code = $state('')
  // Verification QR: show my code as a QR for the other person to scan, or
  // scan theirs. A matching scan means the same 60 digits sit on both
  // screens, so transcription mistakes can't create a false match.
  let showQr = $state(false)
  let scanning = $state(false)
  let scanNote = $state('')
  let scanVideo = $state<HTMLVideoElement>()
  let scanStream: MediaStream | null = null
  const VERIFY_PREFIX = 'stillpost:verify:'
  const verifyLink = $derived(code ? `${VERIFY_PREFIX}${code.replace(/ /g, '')}` : '')
  let contactDialog = $state<HTMLDialogElement>()
  let fwdDialog = $state<HTMLDialogElement>()
  let nameDraft = $state('')
  // The payload outlives the open flag: a Svelte 5 {#if} branch can
  // re-evaluate its props as it tears down, and a nulled payload would
  // crash there.
  let menu = $state<{ x: number; y: number; id: string } | null>(null)
  let menuOpen = $state(false)
  // Selection mode: tap toggles, the header bar acts on everything picked.
  let selMode = $state(false)
  let selIds = $state<string[]>([])
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  const selAll = $derived(selIds.map((id) => conv.messages.find((m) => m.id === id)).filter((m): m is Message => !!m && !m.retracted))
  const selAllMine = $derived(selAll.length > 0 && selAll.every((m) => m.from === 'me'))
  let reply = $state<Message | null>(null)
  let editing = $state<Message | null>(null)
  let forwarding = $state<Message | null>(null)
  let confirmBlock = $state(false)

  const contact = $derived(app.vault.contacts[conv.contactId])
  const relay = $derived(relayById(conv.relayId))
  const address = $derived(relay && contact ? `${contact.addresses[relay.id]}@${relay.host}` : '')
  const verified = $derived(!!contact?.verifiedAt && !contact?.identityWarning)
  const profile = $derived(profileOf(contact, conv.relayId))
  const lookalike = $derived(contact ? lookalikeOf(contact, conv.relayId) : undefined)
  // Typing notices age out on their own; this clock makes the header let
  // go of them when they do.
  let typingClock = $state(0)
  $effect(() => {
    const t = setInterval(() => (typingClock += 1), 1000)
    return () => clearInterval(t)
  })
  const typingNow = $derived(!!contact && isTyping(contact.accountId) && typingClock >= 0)

  function toggleSel(id: string) {
    selIds = selIds.includes(id) ? selIds.filter((x) => x !== id) : [...selIds, id]
    if (selIds.length === 0) selMode = false
  }
  function exitSel() {
    selMode = false
    selIds = []
  }
  async function selDelete() {
    for (const id of selIds) await deleteMessageLocally(conv.id, id)
    exitSel()
  }
  function selWithdraw() {
    for (const id of selIds) void sendRetract(conv.id, id)
    exitSel()
  }
  function selCopy() {
    const text = selAll.filter((m) => m.text).map((m) => m.text).join('\n\n')
    void navigator.clipboard.writeText(text)
    exitSel()
  }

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

  // Group consecutive messages by day for date headings, and by sender
  // within a short window so runs from one person read as one block.
  // Only a window of the newest letters renders; older ones load on
  // demand at the top, so a years-long conversation opens fast.
  const GROUP_WINDOW = 5 * 60
  const PAGE = 60
  let windowSize = $state(PAGE)
  const visible = $derived(conv.messages.slice(Math.max(0, conv.messages.length - windowSize)))
  const hiddenCount = $derived(Math.max(0, conv.messages.length - visible.length))
  async function loadEarlier() {
    const el = scroller
    const before = el ? el.scrollHeight - el.scrollTop : 0
    windowSize += PAGE
    await tick()
    if (el) el.scrollTop = el.scrollHeight - before // stay anchored on the same letters
  }
  const days = $derived.by(() => {
    type Item = { m: (typeof conv.messages)[number]; first: boolean; last: boolean }
    const out: { label: string; items: Item[] }[] = []
    let prev: (typeof conv.messages)[number] | null = null
    for (const m of visible) {
      const label = dayLabel(m.at)
      let day = out[out.length - 1]
      if (!day || day.label !== label) {
        day = { label, items: [] }
        out.push(day)
        prev = null // a group never crosses midnight
      }
      const continues = !!(prev && prev.from === m.from && m.at - prev.at < GROUP_WINDOW)
      // The previous message ends its run exactly when this one doesn't
      // continue it.
      if (day.items.length) day.items[day.items.length - 1].last = !continues
      day.items.push({ m, first: !continues, last: true })
      prev = m
    }
    return out
  })

  $effect(() => {
    void conv.messages.length
    markRead(conv.id)
    tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }))
  })

  async function sendFiles(files: File[], caption: string) {
    for (const [i, f] of files.entries()) await sendFile(conv.id, f, { caption: i === 0 ? caption : '' })
  }

  async function openVerify() {
    code = await safetyCode(conv.contactId)
    showQr = false
    stopVerifyScan()
    scanNote = ''
    verifyDialog?.showModal()
  }

  async function startVerifyScan() {
    scanning = true
    scanNote = ''
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      await new Promise((r) => setTimeout(r, 60)) // let the <video> mount
      if (scanVideo) {
        scanVideo.srcObject = scanStream
        await scanVideo.play()
      }
      const det = new (window as any).BarcodeDetector({ formats: ['qr_code'] })
      const tick = async () => {
        if (!scanning || !scanVideo) return
        try {
          const found = await det.detect(scanVideo)
          const raw = found[0]?.rawValue as string | undefined
          if (raw) return onVerifyScan(raw)
        } catch {
          /* transient decoder hiccups are normal between frames */
        }
        setTimeout(tick, 250)
      }
      void tick()
    } catch (e) {
      stopVerifyScan()
      scanNote = e instanceof Error && e.name === 'NotAllowedError' ? 'Camera access was declined.' : 'No camera available on this device.'
    }
  }

  function stopVerifyScan() {
    scanning = false
    scanStream?.getTracks().forEach((t) => t.stop())
    scanStream = null
  }

  async function onVerifyScan(raw: string) {
    const theirs = raw.startsWith(VERIFY_PREFIX) ? raw.slice(VERIFY_PREFIX.length) : raw.trim()
    if (theirs !== code.replace(/ /g, '')) {
      scanNote = "The codes don't match. Do not verify this contact."
      return
    }
    stopVerifyScan()
    scanNote = 'Codes match. Marked verified.'
    await markVerified(conv.contactId)
  }

  let callError = $state('')
  async function call(video: boolean) {
    callError = ''
    try {
      await startCall(conv.relayId, conv.contactId, video)
    } catch (e) {
      callError = e instanceof Error ? e.message : String(e)
    }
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
        <span class="name"><bdi>{contact ? contactName(contact, conv.relayId) : strangerName(conv.contactId)}</bdi></span>
        {#if typingNow}<span class="addr typing">typing…</span>{:else if contact && contactName(contact, conv.relayId) !== address}<span class="addr">{address}</span>{/if}
      </span>
    </button>
    <button class="icon-btn" onclick={() => call(false)} disabled={!!calls.current} aria-label="Voice call" title="Voice call">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
    </button>
    <Gallery {conv} />
    <button class="icon-btn" onclick={() => call(true)} disabled={!!calls.current} aria-label="Video call" title="Video call">
      <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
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

  {#if selMode}
    <div class="selbar" role="toolbar" aria-label="Selected letters">
      <button class="icon-btn" onclick={exitSel} aria-label="Cancel selection">✕</button>
      <span class="sel-count">{selIds.length} selected</span>
      <button class="btn quiet small-btn" onclick={selCopy} disabled={!selAll.some((m) => m.text)}>Copy</button>
      <button class="btn quiet small-btn" onclick={selDelete}>Delete for me</button>
      {#if selAllMine}<button class="btn danger small-btn" onclick={selWithdraw}>Withdraw</button>{/if}
    </div>
  {/if}
  {#if callError}
    <p class="banner" role="alert">{callError}</p>
  {/if}
  {#if lookalike && !contact?.identityWarning}
    <p class="banner" role="alert">
      This account uses the same name as {contactName(lookalike)}, whom you've verified, but it's a different account. Check the
      address before trusting it.
    </p>
  {/if}
  {#if contact?.identityWarning}
    <p class="banner" role="alert">{contact.identityWarning} Compare safety codes again before sending anything sensitive.</p>
  {/if}

  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="scroll" bind:this={scroller} onclick={onMarkdownClick}>
    {#if hiddenCount > 0}
      <button class="load-earlier" onclick={loadEarlier}>
        Load {Math.min(PAGE, hiddenCount)} earlier letter{Math.min(PAGE, hiddenCount) === 1 ? '' : 's'}
        {#if hiddenCount > PAGE}<span class="muted small"> · {hiddenCount} older still</span>{/if}
      </button>
    {/if}
    {#if conv.messages.length === 0}
      <div class="intro">
        <p>This conversation is end-to-end encrypted. Only {contact ? contactName(contact, conv.relayId) : 'they'} can open your letters.</p>
        {#if !verified}<button class="linkish" onclick={openVerify}>Compare safety codes first</button>{/if}
      </div>
    {/if}
    {#each days as day}
      <h3 class="day">{day.label}</h3>
      <ol class="messages">
        {#each day.items as it (it.m.id)}
          {@const m = it.m}
          {#if m.from === 'event'}
            <li class="event"><span>{m.text} · {formatTime(m.at)}</span></li>
          {:else}
            <li class="msg {m.from}" class:pending={m.state === 'sending'} class:first={it.first} class:last={it.last} class:picked={selMode && selIds.includes(m.id)}
              id="m-{m.id}"
              oncontextmenu={(e) => { e.preventDefault(); menu = { x: e.clientX, y: e.clientY, id: m.id }; menuOpen = true }}
              ontouchstart={(e) => {
                if (e.touches.length !== 1) return
                const x = e.touches[0].clientX, y = e.touches[0].clientY, id = m.id
                pressTimer = setTimeout(() => {
                  if (selMode) return
                  if (navigator.vibrate) navigator.vibrate(10)
                  menu = { x, y, id }
                  menuOpen = true
                }, 480)
              }}
              ontouchmove={() => clearTimeout(pressTimer)}
              ontouchend={(e) => {
                clearTimeout(pressTimer)
                if (selMode) { e.preventDefault(); toggleSel(m.id) }
              }}
              onclick={(e) => { if (selMode) { e.preventDefault(); e.stopPropagation(); toggleSel(m.id) } }}
            >
              {#if m.from === 'them'}
                <span class="ava" aria-hidden="true">
                  {#if it.last}<Avatar id={conv.contactId} url={profile?.avatarUrl} size={26} />{/if}
                </span>
              {/if}
              <div class="stack">
                {#if m.attachment}<AttachmentView a={m.attachment} convId={conv.id} msgId={m.id} mine={m.from === 'me'} />{/if}
                {#if m.replyTo}
                  {@const quoted = conv.messages.find((x) => x.id === m.replyTo)}
                  <button class="quote" type="button" onclick={() => document.getElementById(`m-${m.replyTo}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>
                    <span class="q-name">{quoted ? (quoted.from === 'me' ? 'You' : contactName(contact, conv.relayId)) : 'Earlier letter'}</span>
                    <span class="q-text">{quoted ? (quoted.text || '(attachment)') : 'No longer on this device'}</span>
                  </button>
                {/if}
                {#if m.retracted}
                  <div class="bubble retracted">Letter withdrawn</div>
                {:else if m.packShare}
                  <div class="bubble pack-note">Shared the pack <b>{m.packShare.name}</b> <span class="muted">({m.packShare.count} item{m.packShare.count === 1 ? '' : 's'})</span> — added to your stickers.</div>
                {:else if m.text || !m.attachment}
                  <div class="bubble md">
                    {@html renderMarkdown(m.text)}
                    <span class="time tabular">
                      {formatTime(m.at)}
                      {#if m.editedAt}<span class="edited">edited</span>{/if}
                      {#if m.from === 'me'}
                        {#if m.state === 'sent' && m.readAt}
                          <svg viewBox="0 0 17 13" width="15" height="12" aria-label="Read"><path d="M1.5 7l3 3 6-6.5M7.5 9l3 3 6-6.5" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
                        {:else if m.state === 'sent'}
                          <svg viewBox="0 0 16 16" width="12" height="12" aria-label="Sent"><path d="M3 8.5l3 3 7-8" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
                        {:else if m.state === 'sending' || m.state === 'waiting'}
                          <svg viewBox="0 0 16 16" width="12" height="12" aria-label="Sending"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.6" fill="none" /><path d="M8 5v3.5l2.4 1.6" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" /></svg>
                        {:else if m.state === 'failed'}
                          <svg viewBox="0 0 16 16" width="12" height="12" aria-label="Not sent"><path d="M8 3.5v5.5M8 12.2v.3" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
                        {/if}
                      {/if}
                    </span>
                  </div>
                {:else}
                  <div class="meta">
                    <span class="tabular">{formatTime(m.at)}</span>
                    {#if m.from === 'me' && m.state !== 'sent'}
                      <span class:problem={m.state === 'failed'} class:queued={m.state === 'waiting'}>{stateLabel[m.state]}</span>
                    {/if}
                  </div>
                {/if}
                {#if m.reactions && Object.keys(m.reactions).length > 0 && !m.retracted}
                  <div class="reacts">
                    {#each Object.entries(m.reactions) as [emoji, who] (emoji)}
                      <button class="react" class:mine={who.includes(myAccount())} onclick={() => void toggleReaction(conv.id, m.id, emoji)} title={who.length > 1 ? `${who.length} reacted` : 'You reacted'}>{emoji}{#if who.length > 1}<span class="tabular">{who.length}</span>{/if}</button>
                    {/each}
                  </div>
                {/if}
                {#if m.degraded && m.state === 'sent'}
                  <div class="detail">Sent through a recipient device's last-resort prekey — its one-time keys were all used up. Delivery is still end-to-end encrypted.</div>
                {:else if m.degraded && m.state === 'received'}
                  <!-- SPT/1.1 §7.3: the notice is the recipient's own
                  knowledge (this device's flagged prekey opened it), not
                  the sender's claim — so it cannot be suppressed. -->
                  <div class="detail">Delivered through this device's last-resort prekey — its one-time keys were all used up, so this letter is readable by whoever held that key while it was valid. Delivery is still end-to-end encrypted.</div>
                {/if}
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
              </div>
            </li>
          {/if}
        {/each}
      </ol>
    {/each}
  </div>
  <Composer convId={conv.id} placeholder="Write a letter" reply={reply ? { name: reply.from === 'me' ? 'You' : contactName(contact, conv.relayId), text: reply.text } : null} onCancelReply={() => (reply = null)} edit={editing ? { name: 'You', text: editing.text } : null} onCancelEdit={() => (editing = null)} onText={(t) => { if (editing) { void sendEdit(conv.id, editing.id, t); editing = null } else { void send(conv.id, t, reply?.id); reply = null } }} onFiles={sendFiles} onVoice={(b) => sendFile(conv.id, b, { name: 'Voice note', voice: true })} onTyping={() => sendTyping(conv.id)} />
</div>

{#if menuOpen && menu}
  {@const m = menu as { x: number; y: number; id: string }}
  {@const target = conv.messages.find((x) => x.id === m.id)}
  <ContextMenu
    x={m.x}
    y={m.y}
    items={[
      ...(!target?.retracted ? [{ row: reactionPicks.map((emoji: string) => ({
        label: emoji,
        picked: target?.reactions?.[emoji]?.includes(myAccount()),
        run: () => { if (target) void toggleReaction(conv.id, target.id, emoji) },
      })) }] : []),
      { sep: true },
      { label: 'Reply', run: () => { if (target) reply = target } },
      { label: 'Copy text', run: () => void navigator.clipboard.writeText(target?.text ?? '') },
      { label: 'Select', run: () => { if (target) { selMode = true; selIds = [target.id] } } },
      { label: 'Forward', run: () => { if (target && !target.retracted) { forwarding = target; fwdDialog?.showModal() } } },
      ...(target?.from === 'me' && !target.retracted && !target.attachment
        ? [{ label: 'Edit', run: () => { if (target) editing = target } }]
        : []),
      ...(target?.from === 'me' && !target.retracted
        ? [{ label: 'Withdraw for everyone', run: () => { if (target) void sendRetract(conv.id, target.id) } }]
        : []),
      ...(target ? [{ label: 'Delete for me', run: () => { if (target) void deleteMessageLocally(conv.id, target.id) } }] : []),
    ]}
    onClose={() => (menuOpen = false)}
  />
{/if}

<dialog bind:this={fwdDialog}>
  <div class="fwd">
    <h2>Forward to</h2>
    <ul class="fwd-list">
      {#each Object.values(app.vault.conversations).filter((c) => c.id !== conv.id && (c.contactId || c.groupId)) as c (c.id)}
        {@const name = c.groupId ? app.vault.groups[c.groupId]?.state.name ?? 'Group' : contact ? contactName(app.vault.contacts[c.contactId], c.relayId) : ''}
        <li><button type="button" onclick={() => { if (forwarding) void forwardMessage(conv.id, forwarding.id, c.id); forwarding = null; fwdDialog?.close() }}><bdi>{name || c.id}</bdi></button></li>
      {/each}
    </ul>
    <div class="row"><button class="btn quiet" onclick={() => { forwarding = null; fwdDialog?.close() }}>Cancel</button></div>
  </div>
</dialog>

<dialog bind:this={contactDialog}>
  {#if contact}
    <div class="contact">
      <div class="contact-head">
        <Avatar id={conv.contactId} url={profile?.avatarUrl} size={88} />
        <div class="contact-names">
          <h2><bdi>{contactName(contact, conv.relayId)}</bdi></h2>
          {#if contact.nickname && profile?.text.name}<p class="muted small">Calls themself <bdi>{profile.text.name}</bdi></p>{/if}
          <p class="contact-addr">{address}</p>
          {#if contact.primaryRelay && contact.primaryRelay.serverId !== conv.relayId}
            <p class="muted small">They prefer <b>{contact.primaryRelay.host}</b>{app.vault.relays.some((r) => r.id === contact.primaryRelay!.serverId && r.account) ? ' — you share that relay' : ''}. You're writing via {relayById(conv.relayId)?.host ?? 'this relay'}.</p>
          {/if}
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
        <p class="muted small">Overuses their published name everywhere on this device.</p>
      </form>

      <div class="row">
        <button class="btn quiet" onclick={() => { contactDialog?.close(); openVerify() }}>
          {verified ? 'View safety code' : 'Compare safety codes'}
        </button>
        <button class="btn quiet" onclick={() => contactDialog?.close()}>Close</button>
      </div>
      {#if !contact.self}
        <div class="row block-row">
          {#if contact.blockedAt}
            <button class="btn quiet" onclick={() => { delete contact.blockedAt }}>Unblock</button>
            <p class="muted small">Blocked since {formatWhen(contact.blockedAt, true)}. Their letters are dropped on arrival and never shown.</p>
          {:else if confirmBlock}
            <button class="btn danger" onclick={() => { contact.blockedAt = now(); confirmBlock = false }}>Block for real</button>
            <button class="btn quiet" onclick={() => (confirmBlock = false)}>Cancel</button>
            <p class="muted small">Their letters will be dropped on arrival and never shown. They can still write to the relay; you just won't see any of it.</p>
          {:else}
            <button class="btn danger" onclick={() => (confirmBlock = true)}>Block…</button>
          {/if}
        </div>
      {/if}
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
    {#if scanNote}<p class="scan-note" class:bad={scanNote.includes("don't match")} role="status">{scanNote}</p>{/if}
    <div class="qr-row">
      {#if showQr}
        <div class="qr">{@html qrWithMark(verifyLink, { pixelSize: 5, border: 2 })}</div>
      {/if}
      {#if scanning}
        <video class="scan-video" bind:this={scanVideo} muted playsinline></video>
      {/if}
    </div>
    <div class="row">
      {#if !verified}
        <button class="btn quiet" onclick={() => (showQr = !showQr)}>{showQr ? 'Hide my QR' : 'Show my code as QR'}</button>
        {#if !scanning}
          <button class="btn quiet" onclick={startVerifyScan}>Scan their code</button>
        {:else}
          <button class="btn quiet" onclick={stopVerifyScan}>Stop scanning</button>
        {/if}
      {/if}
      {#if verified}
        <button class="btn quiet" onclick={async () => { await unverify(conv.contactId); verifyDialog?.close() }}>Remove verification</button>
      {:else}
        <button class="btn patina" onclick={async () => { await markVerified(conv.contactId); verifyDialog?.close() }}>They match. Mark verified</button>
      {/if}
      <button class="btn quiet" onclick={() => { stopVerifyScan(); verifyDialog?.close() }}>Close</button>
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
  .addr.typing {
    color: var(--patina);
    font-weight: 600;
  }
  .icon-btn {
    flex: none;
    width: 2.4rem;
    height: 2.4rem;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: none;
    background: none;
    color: var(--graphite);
    cursor: pointer;
  }
  .icon-btn:hover:not(:disabled) {
    color: var(--ink);
    background: var(--fog);
  }
  .icon-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .event {
    justify-self: center;
    font-size: var(--t-xs);
    color: var(--graphite);
  }
  .event span {
    display: inline-block;
    padding: 0.35rem 0.8rem;
    border-radius: 999px;
    border: 1px solid var(--rule);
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
    display: flex;
    flex-direction: column;
  }
  /* Letters pile on the counter's near edge, not the far one. */
  .scroll > :first-child {
    margin-top: auto;
  }
  .load-earlier {
    justify-self: center;
    margin: 0.4rem 0 0.6rem;
    padding: 0.35rem 0.9rem;
    border: 1px solid var(--rule-strong);
    border-radius: 999px;
    background: var(--surface);
    color: var(--graphite);
    font: inherit;
    font-size: var(--t-sm);
    cursor: pointer;
  }
  .load-earlier:hover {
    color: var(--ink);
    border-color: var(--ink);
  }
  .intro {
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
    display: flex;
    align-items: center;
    gap: 0.9rem;
    text-align: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--graphite);
  }
  /* The date sits between two perforation lines, like the edge of a stamp. */
  .day::before,
  .day::after {
    content: '';
    flex: 1;
    border-top: 2px dotted var(--rule-strong);
  }
  .messages {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .msg {
    display: flex;
    align-items: flex-end;
    gap: 0.45rem;
    max-width: min(34rem, 82%);
    /* Long-press belongs to the context menu, not the text layer. On
       touch, selecting a letter means selecting the letter; copying is a
       menu action. */
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .msg.picked .bubble {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .selbar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.75rem;
    border-bottom: 1px solid var(--rule);
    background: var(--surface);
  }
  .sel-count {
    flex: 1;
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .msg:not(.first) {
    margin-top: -0.22rem; /* a run from one sender reads as one block */
  }
  .msg.me {
    align-self: flex-end;
    justify-content: flex-end;
  }
  .msg.them {
    align-self: flex-start;
  }
  .ava {
    flex: none;
    width: 1.75rem;
    align-self: flex-end;
    display: grid;
  }
  .stack {
    display: grid;
    gap: 0.15rem;
    min-width: 0;
    max-width: 100%;
  }
  /* The quoted letter a reply carries. */
  .quote {
    display: grid;
    gap: 0.1rem;
    padding: 0.3rem 0.6rem;
    border-left: 3px solid var(--patina);
    border-radius: 6px;
    background: color-mix(in srgb, var(--fog) 60%, transparent);
    text-align: left;
    cursor: pointer;
  }
  .me .quote {
    border-left-color: color-mix(in srgb, var(--on-ink) 55%, transparent);
    background: color-mix(in srgb, var(--on-ink) 12%, transparent);
  }
  .q-name {
    font-size: var(--t-xs);
    font-weight: 650;
    color: var(--patina);
  }
  .me .q-name {
    color: inherit;
    opacity: 0.85;
  }
  .q-text {
    font-size: var(--t-xs);
    opacity: 0.8;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .bubble {
    position: relative;
    padding: 0.55rem 0.9rem 0.45rem;
    border-radius: 16px;
    overflow-wrap: anywhere;
    line-height: 1.45;
    min-width: 0;
  }
  .bubble :global(> p:first-child) {
    margin-top: 0;
  }
  .bubble :global(> p:last-child) {
    margin-bottom: 0;
  }
  .time {
    /* In flow, right-aligned: the bubble can never shrink below the clock,
     * so a short letter can't wrap it or lay it over the text. */
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
    margin-top: 0.1rem;
    font-size: var(--t-xs);
    white-space: nowrap; /* a short letter must not squeeze the clock */
    opacity: 0.72;
  }
  .them .time {
    color: var(--graphite);
  }
  .them .bubble {
    background: var(--bubble);
    border-bottom-left-radius: 5px;
  }
  .me .bubble {
    background: var(--accent);
    color: var(--on-accent);
    border-bottom-right-radius: 5px;
  }
  .me .time {
    color: var(--on-accent);
    opacity: 0.8;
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
  .msg.me .meta {
    justify-content: flex-end;
  }
  .problem {
    color: var(--wax);
    font-weight: 600;
  }
  .retracted {
    color: var(--graphite);
    font-style: italic;
    background: var(--fog);
  }
  .edited {
    font-size: var(--t-xs);
    opacity: 0.8;
    margin-right: 0.15rem;
  }
  .fwd {
    padding: clamp(1.25rem, 4vw, 2rem);
    display: grid;
    gap: 1rem;
    min-width: 16rem;
  }
  .fwd h2 {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .fwd-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.15rem;
    max-height: 50vh;
    overflow-y: auto;
  }
  .fwd-list button {
    width: 100%;
    text-align: left;
    padding: 0.55rem 0.7rem;
    border: none;
    background: none;
    border-radius: var(--radius-s);
    cursor: pointer;
    font: inherit;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fwd-list button:hover {
    background: var(--fog);
  }
  .queued {
    font-weight: 600;
  }
  .reacts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    margin: 0.15rem 0 0.1rem;
  }
  .react {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--bg);
    font-size: 0.85rem;
    cursor: pointer;
  }
  .react.mine {
    border-color: var(--accent);
    background: var(--accent-soft, color-mix(in oklab, var(--accent) 12%, var(--bg)));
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
