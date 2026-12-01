<script lang="ts">
  import { tick } from 'svelte'
  import {
    app, relayById, markRead, profileOf, memberName, isAdmin, unreachable,
    sendGroup, retryGroup, addToGroup, removeFromGroup, setAdmin, renameGroup, deleteGroupLocally, sendFile,
  } from './app.svelte'
  import type { Conversation } from './types'
  import Avatar from './Avatar.svelte'
  import Composer from './Composer.svelte'
  import AttachmentView from './AttachmentView.svelte'
  import { renderMarkdown, onMarkdownClick } from './markdown'
  import GroupMark from './GroupMark.svelte'
  import { calls, startGroupCall, GROUP_CALL_MAX } from './calls.svelte'
  import { dayLabel, formatTime } from './time'

  let { conv, onBack }: { conv: Conversation; onBack: () => void } = $props()

  let scroller = $state<HTMLDivElement>()
  let membersDialog = $state<HTMLDialogElement>()
  let addAddress = $state('')
  let addError = $state('')
  let busy = $state(false)
  let nameDraft = $state('')
  let confirmDelete = $state(false)

  const group = $derived(app.vault.groups[conv.groupId!])
  const me = $derived(app.vault.identity?.account_id ?? '')
  const admin = $derived(group ? isAdmin(group) : false)
  const cannotReach = $derived(group ? unreachable(group) : [])
  const memberOf = (account?: string) => group?.state.members.find((m) => m.account_id === account)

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

  async function sendFiles(files: File[], caption: string) {
    for (const [i, f] of files.entries()) await sendFile(conv.id, f, { caption: i === 0 ? caption : '' })
  }

  let callError = $state('')
  const tooBig = $derived(!!group && group.state.members.length > GROUP_CALL_MAX)
  async function call(video: boolean) {
    callError = ''
    try {
      await startGroupCall(conv.groupId!, video)
    } catch (e) {
      callError = e instanceof Error ? e.message : String(e)
    }
  }

  function openMembers() {
    nameDraft = group?.state.name ?? ''
    addError = ''
    confirmDelete = false
    membersDialog?.showModal()
  }

  async function act(fn: () => Promise<unknown>) {
    busy = true
    addError = ''
    try {
      await fn()
    } catch (err) {
      addError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  async function add(e: SubmitEvent) {
    e.preventDefault()
    if (!addAddress.trim() || !group) return
    await act(async () => {
      await addToGroup(group.id, addAddress)
      addAddress = ''
    })
  }

  // Consecutive letters from one sender share a name label.
  const showSender = (items: typeof conv.messages, i: number) =>
    items[i].from === 'them' && (i === 0 || items[i - 1].sender !== items[i].sender || items[i - 1].from !== 'them')
</script>

{#if group}
  <div class="conv">
    <header class="head">
      <button class="back" onclick={onBack} aria-label="Back to letters">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
      <button class="who" onclick={openMembers} title="Members">
        <GroupMark {group} size={44} />
        <span class="who-text">
          <span class="name"><bdi>{group.state.name}</bdi></span>
          <span class="sub">{group.state.members.length} members{group.removed ? ' · you were removed' : ''}</span>
        </span>
      </button>
      {#if !group.removed}
        {@const why = tooBig ? `Group calls are limited to ${GROUP_CALL_MAX} people` : ''}
        <button class="icon-btn" onclick={() => call(false)} disabled={!!calls.current || tooBig} aria-label="Group voice call" title={why || 'Group voice call'}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.6 3.5l2.6 3.3-1.6 2.1a12 12 0 006.5 6.5l2.1-1.6 3.3 2.6-1.5 3.1C10.6 19.7 4.3 13.4 3.5 6.1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
        </button>
        <button class="icon-btn" onclick={() => call(true)} disabled={!!calls.current || tooBig} aria-label="Group video call" title={why || 'Group video call'}>
          <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><rect x="3" y="6.5" width="12.5" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M16.5 10.5l4.5-3v9l-4.5-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
        </button>
      {/if}
      <button class="trust" onclick={openMembers}>Members</button>
    </header>

    {#if callError}
      <p class="banner" role="alert">{callError}</p>
    {/if}

    {#if cannotReach.length && !group.removed}
      <p class="banner" role="status">
        You can't reach {cannotReach.map((m) => memberName(m)).join(', ')}: they're on
        {[...new Set(cannotReach.map((m) => m.host))].join(', ')}, where you have no account. Add that relay to write to them.
      </p>
    {/if}

    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="scroll" bind:this={scroller} onclick={onMarkdownClick}>
      {#each days as day}
        <h3 class="day">{day.label}</h3>
        <ol class="messages">
          {#each day.items as m, i (m.id)}
            {#if m.from === 'event'}
              <li class="event"><span>{m.text}</span></li>
            {:else}
              {@const who = memberOf(m.sender)}
              <li class="msg {m.from}" class:pending={m.state === 'sending'}>
                {#if showSender(day.items, i)}
                  <span class="sender">
                    <Avatar id={m.sender ?? ''} url={profileOf(app.vault.contacts[m.sender ?? ''], who?.server_id)?.avatarUrl} size={18} stamp={false} />
                    <bdi>{memberName(who, m.sender)}</bdi>
                    {#if !app.vault.contacts[m.sender ?? '']?.verifiedAt}<span class="unv" title="Not verified">not verified</span>{/if}
                  </span>
                {/if}
                {#if m.attachment}<AttachmentView a={m.attachment} convId={conv.id} msgId={m.id} mine={m.from === 'me'} />{/if}
                {#if m.text || !m.attachment}<div class="bubble md">{@html renderMarkdown(m.text)}</div>{/if}
                <div class="meta">
                  <span class="tabular">{formatTime(m.at)}</span>
                  {#if m.from === 'me' && m.state === 'sending'}<span>Sending…</span>{/if}
                  {#if m.from === 'me' && m.state === 'failed'}<span class="problem">Not sent</span>{/if}
                  {#if m.from === 'me' && m.state === 'waiting'}<span class="queued">Queued</span>{/if}
                </div>
                {#if m.detail && m.from === 'me'}
                  <div class="detail">
                    {m.detail}
                    {#if m.state === 'waiting'}Stillpost will keep trying.{/if}
                    {#if m.state === 'failed' || m.state === 'waiting'}<button class="linkish" onclick={() => retryGroup(conv.id, m.id)}>{m.state === 'waiting' ? 'Try now' : 'Try again'}</button>{/if}
                  </div>
                {/if}
              </li>
            {/if}
          {/each}
        </ol>
      {/each}
    </div>

    {#if group.removed}
      <p class="closed">You're no longer in this group.</p>
    {:else}
    <Composer placeholder={`Write to ${group.state.name}`} onText={(t) => sendGroup(conv.id, t)} onFiles={sendFiles} onVoice={(b) => sendFile(conv.id, b, { name: 'Voice note', voice: true })} />
    {/if}
  </div>

  <dialog bind:this={membersDialog}>
    <div class="sheet">
      <div class="sheet-head">
        <GroupMark {group} size={56} />
        {#if admin && !group.removed}
          <form class="rename" onsubmit={(e) => { e.preventDefault(); act(() => renameGroup(group.id, nameDraft)) }}>
            <label for="gname" class="visually-hidden">Group name</label>
            <input id="gname" name="gname" class="field" bind:value={nameDraft} maxlength="64" />
            <button class="btn quiet small" disabled={busy || !nameDraft.trim() || nameDraft.trim() === group.state.name}>Rename</button>
          </form>
        {:else}
          <h2><bdi>{group.state.name}</bdi></h2>
        {/if}
      </div>

      <p class="note">
        Letters are encrypted on this device once, then sent to every member's devices. Anyone listed here can read new
        letters. Check that you know each of them.
      </p>

      <ul class="members">
        {#each group.state.members as m (m.account_id)}
          {@const c = app.vault.contacts[m.account_id]}
          <li>
            <Avatar id={m.account_id} url={profileOf(c, m.server_id)?.avatarUrl} size={36} />
            <span class="m-text">
              <span class="m-name"><bdi>{memberName(m)}</bdi>{#if m.role === 1}<span class="role">admin</span>{/if}</span>
              {#if memberName(m) !== `${m.username}@${m.host}`}<span class="m-addr">{m.username}@{m.host}</span>{/if}
            </span>
            {#if m.account_id !== me}
              {#if c?.verifiedAt}
                <span class="state ok">Verified</span>
              {:else if !relayById(m.server_id)?.account}
                <span class="state warn" title="No account on {m.host}">Can't reach</span>
              {:else}
                <span class="state">Not verified</span>
              {/if}
              {#if admin && !group.removed}
                <span class="m-actions">
                  <button class="linkish" disabled={busy} onclick={() => act(() => setAdmin(group.id, m.account_id, m.role !== 1))}>{m.role === 1 ? 'Unmake admin' : 'Make admin'}</button>
                  <button class="linkish danger-text" disabled={busy} onclick={() => act(() => removeFromGroup(group.id, m.account_id))}>Remove</button>
                </span>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>

      {#if admin && !group.removed}
        <form class="add" onsubmit={add}>
          <label for="gadd" class="label">Add someone</label>
          <div class="add-row">
            <input id="gadd" name="gadd" class="field" bind:value={addAddress} placeholder="name@{relayById(group.relayId)?.host}" spellcheck="false" autocomplete="off" />
            <button class="btn quiet small" disabled={busy || !addAddress.trim()}>{busy ? 'Working…' : 'Add'}</button>
          </div>
          <p class="note">They'll see everyone in the group, and only letters sent after they join.</p>
        </form>
      {/if}
      {#if addError}<p class="error" role="alert">{addError}</p>{/if}

      <div class="row">
        <button class="btn quiet" onclick={() => membersDialog?.close()}>Close</button>
        {#if !confirmDelete}
          <button class="btn danger" onclick={() => (confirmDelete = true)}>Delete from this device…</button>
        {:else}
          <button class="btn danger" onclick={async () => { membersDialog?.close(); await deleteGroupLocally(group.id) }}>Delete group and its letters</button>
        {/if}
      </div>
    </div>
  </dialog>
{/if}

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
  .back {
    display: none;
    border: none;
    background: none;
    padding: 0.3rem;
    margin-left: -0.4rem;
    cursor: pointer;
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
  .sub {
    font-size: var(--t-xs);
    color: var(--graphite);
  }
  .trust {
    flex: none;
    padding: 0.35rem 0.8rem;
    border-radius: 999px;
    border: 1px solid var(--rule-strong);
    background: none;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--graphite);
    cursor: pointer;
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
  .event {
    justify-self: center;
    max-width: 30rem;
    text-align: center;
    font-size: var(--t-xs);
    color: var(--graphite);
    padding: 0.2rem 0;
  }
  .event span {
    display: inline-block;
    padding: 0.35rem 0.8rem;
    border-radius: 999px;
    border: 1px solid var(--rule);
    line-height: 1.45;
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
  .sender {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.4rem;
    padding: 0 0.3rem;
    font-size: var(--t-xs);
    font-weight: 650;
  }
  .unv {
    font-weight: 500;
    color: var(--graphite);
  }
  .bubble {
    padding: 0.6rem 0.9rem;
    border-radius: 16px;
    overflow-wrap: anywhere;
    line-height: 1.45;
    min-width: 0;
  }
  .them .bubble {
    background: var(--bubble);
    border-top-left-radius: 5px;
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
  .danger-text {
    color: var(--wax);
  }
  .closed {
    padding: 1rem 1.25rem;
    border-top: 1px solid var(--rule);
    color: var(--graphite);
    text-align: center;
  }
  .sheet {
    padding: clamp(1.25rem, 4vw, 2rem);
    display: grid;
    gap: 1.1rem;
  }
  .sheet-head {
    display: flex;
    align-items: center;
    gap: 1rem;
  }
  .sheet-head h2 {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .rename {
    flex: 1;
    display: flex;
    gap: 0.5rem;
  }
  .rename .field {
    flex: 1;
    font-weight: 650;
    font-size: var(--t-md);
  }
  .note {
    font-size: var(--t-xs);
    color: var(--graphite);
    line-height: 1.45;
  }
  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    border-top: 1px solid var(--rule);
    max-height: 22rem;
    overflow-y: auto;
  }
  .members li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem 0.75rem;
    padding: 0.65rem 0;
    border-bottom: 1px solid var(--rule);
  }
  .m-text {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .m-name {
    font-weight: 600;
    display: flex;
    align-items: center;
    gap: 0.45rem;
  }
  .role {
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 0.05rem 0.45rem;
    border-radius: 999px;
    border: 1px solid var(--rule-strong);
    color: var(--graphite);
  }
  .m-addr {
    font-size: var(--t-xs);
    color: var(--graphite);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--graphite);
  }
  .state.ok {
    color: var(--patina);
  }
  .state.warn {
    color: var(--wax);
  }
  .m-actions {
    flex-basis: 100%;
    display: flex;
    gap: 1rem;
    padding-left: calc(36px + 0.75rem);
    font-size: var(--t-xs);
  }
  .add {
    display: grid;
    gap: 0.4rem;
  }
  .label {
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .add-row {
    display: flex;
    gap: 0.5rem;
  }
  .add-row .field {
    flex: 1;
  }
  .small {
    min-height: 2.5rem;
    padding: 0 1rem;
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
  }
</style>
