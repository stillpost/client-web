<script lang="ts">
  import { app, relayById, addressOf, contactName, strangerName, profileOf, memberName, startConversation, createGroup, markRead, eraseEverything, removeRelay, deleteAccount, pushState, pushEnable, pushDisable, deleteConversation, identity, deepLink, runDiagnostics, listDevices, revokeDevice, refreshManifest, refreshDescriptor, type DeviceRow, type PushState } from './app.svelte'
  import { exportContainer, openContainerFile, applyPayload, groupCount, recoveryPhrase, type RestoreMode } from './backup'
  import { saveVault } from './vault'
  import { createPack, uploadPack, deletePack } from './packs.svelte'
  import ContextMenu from './ContextMenu.svelte'
  import type { Relay } from './types'
  import { APP_VERSION } from './version'
  import Postmark from './Postmark.svelte'
  import ShareCode from './ShareCode.svelte'
  import Avatar from './Avatar.svelte'
  import ProfileEditor from './ProfileEditor.svelte'
  import Fingerprint from './Fingerprint.svelte'
  import ProtocolBadges from './ProtocolBadges.svelte'
  import RelaySetup from './RelaySetup.svelte'
  import AddDevice from './AddDevice.svelte'
  import ConversationView from './ConversationView.svelte'
  import GroupView from './GroupView.svelte'
  import GroupMark from './GroupMark.svelte'
  import CallScreen from './CallScreen.svelte'
  import { plainPreview } from './markdown'
  import { formatWhen } from './time'
  import { now } from './core'
import { formatSize } from './attachments'

  let addDialog = $state<HTMLDialogElement>()
  let relayDialog = $state<HTMLDialogElement>()
  let profileDialog = $state<HTMLDialogElement>()
  let profileKey = $state(0)
  let groupDialog = $state<HTMLDialogElement>()
  let convMenu = $state<{ x: number; y: number; id: string } | null>(null)
  let convMenuOpen = $state(false)
  let gName = $state('')
  let gInput = $state('')
  let gMembers = $state<string[]>([])
  let gError = $state('')
  let gBusy = $state(false)
  let setupKey = $state(0)
  let setupResume = $state<string | null>(null)
  let pairDialog = $state<HTMLDialogElement>()
  let pairKey = $state(0)
  let to = $state('')
  // An address link (#to=…) lands here: prefill the start field and
  // focus it, like a native client opening a stillpost:// link.
  $effect(() => {
    if (!deepLink.to) return
    to = deepLink.to
    deepLink.to = null
    document.getElementById('to')?.focus()
  })
  let toError = $state('')
  let toBusy = $state(false)
  let copied = $state(false)
  let confirmErase = $state(false)
  // Compression preference: off by default (opt-in), stored per device.
  // The format applies to generic files; photos always re-encode to WebP.
  let shrinkPhotos = $state(typeof localStorage !== 'undefined' && localStorage.getItem('sp-compress') === 'on')
  function setShrinkPhotos(on: boolean) {
    shrinkPhotos = on
    try { localStorage.setItem('sp-compress', on ? 'on' : 'off') } catch { /* private mode: per-file choice still works */ }
  }
  let compFormat = $state(typeof localStorage !== 'undefined' && localStorage.getItem('sp-comp-format') || 'auto')
  function setCompFormat(v: string) {
    compFormat = v
    try { localStorage.setItem('sp-comp-format', v) } catch { /* private mode */ }
  }
  // SPT-012 backup container: export data under a passphrase; restore
  // merges or replaces this device's data (the container carries data, not
  // identity — the recovery phrase below is the identity). The phrase is
  // derived from the root seed on demand and never stored.
  let backupPass = $state('')
  let backupPass2 = $state('')
  let backupBusy = $state(false)
  let backupError = $state('')
  let backupFile = $state<File | null>(null)
  let backupInput = $state<HTMLInputElement>()
  let restoreMode = $state<RestoreMode>('merge')
  let phraseShown = $state('')

  async function downloadBackup() {
    backupError = ''
    if (!backupPass) { backupError = 'Choose a passphrase first.'; return }
    if (backupPass !== backupPass2) { backupError = 'The two passphrases don\'t match.'; return }
    backupBusy = true
    try {
      const blob = await exportContainer($state.snapshot(app.vault), backupPass)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `stillpost-backup-${new Date().toISOString().slice(0, 10)}.spbc`
      a.click()
      URL.revokeObjectURL(a.href)
      backupPass = ''
      backupPass2 = ''
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e)
    } finally {
      backupBusy = false
    }
  }

  async function restoreBackup() {
    backupError = ''
    if (!backupFile) { backupError = 'Choose a backup file first.'; return }
    if (!backupPass) { backupError = 'Enter the backup\'s passphrase.'; return }
    backupBusy = true
    try {
      const { payload } = await openContainerFile(backupFile, backupPass)
      const vault = applyPayload($state.snapshot(app.vault), payload, restoreMode)
      await saveVault(vault)
      location.reload()
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e)
      backupBusy = false
    }
  }

  async function revealPhrase() {
    backupError = ''
    try {
      phraseShown = await recoveryPhrase($state.snapshot(app.vault))
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e)
    }
  }
  let push = $state<PushState>('unsupported')
  let pushBusy = $state(false)

  // Pack creation: pick images, name it, upload every item to the relay.
  let packName = $state('')
  let packRole = $state<'sticker' | 'emoji'>('sticker')
  let packFiles = $state<HTMLInputElement>()
  let packPicked = $state<File[]>([])
  let packBusy = $state(false)
  let packError = $state('')
  async function makePack() {
    if (!relay || packBusy || !packPicked.length) return
    packBusy = true
    packError = ''
    try {
      const pack = await createPack(packName, packPicked, packRole)
      if (!pack) {
        packError = 'No usable images — stickers stay under 512 KB, emoji under 64 KB.'
      } else {
        await uploadPack(await identity(), relay, pack)
        packName = ''
        packPicked = []
      }
    } catch (e) {
      packError = e instanceof Error ? e.message : String(e)
    } finally {
      packBusy = false
    }
  }
  let pushError = $state('')

  const relay = $derived(relayById(app.selectedRelay))
  let showArchived = $state(false)
  const archivedCount = $derived(
    Object.values(app.vault.conversations).filter((c) => c.relayId === app.selectedRelay && c.archivedAt).length,
  )
  const conversations = $derived(
    Object.values(app.vault.conversations)
      .filter((c) => c.relayId === app.selectedRelay && (!!c.archivedAt === showArchived))
      .sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || b.updatedAt - a.updatedAt),
  )
  const open = $derived(app.selectedConversation ? app.vault.conversations[app.selectedConversation] : null)
  let query = $state('')
  /** Local search over this relay's letters: newest matches first. */
  const results = $derived.by(() => {
    const q = query.trim().toLowerCase()
    if (!q) return null
    type Conv = (typeof conversations)[number]
    const out: { conv: Conv; m: Conv['messages'][number] }[] = []
    for (const c of conversations) {
      const ct = app.vault.contacts[c.contactId]
      const name = c.groupId ? (app.vault.groups[c.groupId]?.state.name ?? '') : ct ? contactName(ct, c.relayId) : strangerName(c.contactId)
      if (name.toLowerCase().includes(q)) out.push({ conv: c, m: c.messages[c.messages.length - 1] })
      for (const m of c.messages) {
        if (m.retracted || !m.text) continue
        if (m.text.toLowerCase().includes(q)) out.push({ conv: c, m })
      }
    }
    return out.slice(-60).reverse()
  })
  const unreadByRelay = $derived.by(() => {
    const m: Record<string, number> = {}
    for (const c of Object.values(app.vault.conversations)) m[c.relayId] = (m[c.relayId] ?? 0) + c.unread
    return m
  })

  function openAdd(resume: string | null = null) {
    setupResume = resume
    setupKey++
    addDialog?.showModal()
  }

  function openNewGroup() {
    gName = ''
    gInput = ''
    gMembers = []
    gError = ''
    groupDialog?.showModal()
  }

  function addMemberChip(e?: Event) {
    e?.preventDefault()
    const v = gInput.trim().replace(/,$/, '')
    if (!v) return
    const full = v.includes('@') || !relay ? v : `${v}@${relay.host}`
    if (!gMembers.includes(full)) gMembers = [...gMembers, full]
    gInput = ''
  }

  async function makeGroup(e: SubmitEvent) {
    e.preventDefault()
    if (!relay) return
    if (gInput.trim()) addMemberChip()
    gBusy = true
    gError = ''
    try {
      await createGroup(relay.id, gName, gMembers)
      groupDialog?.close()
    } catch (err) {
      gError = err instanceof Error ? err.message : String(err)
    } finally {
      gBusy = false
    }
  }

  function editProfile() {
    relayDialog?.close()
    profileKey++
    profileDialog?.showModal()
  }

  async function refreshPush() {
    push = relay ? await pushState(relay.id) : 'unsupported'
    pushError = ''
  }

  // Settings: a category list beside a pane (Element-style). Null means
  // "show the list" on narrow screens; the pane falls back to Profile.
  let setCat = $state<string | null>(null)
  /// Diagnostics state (§ reachability probe).
  let diagAddress = $state('')
  let diagOut = $state('')
  let diagBusy = $state(false)
  let confirmDelAcct = $state(false)
  let delBusy = $state(false)
  let storageUsed = $state<string | null>(null)
  let swState = $state('Checking…')

  async function runDiag(relay: Relay) {
    diagBusy = true
    diagOut = ''
    try {
      diagOut = await runDiagnostics(relay.id, diagAddress || addressOf(relay))
    } catch (e) {
      diagOut = `failed: ${e}`
    } finally {
      diagBusy = false
    }
  }
  $effect(() => {
    // About-pane facts, read once when the pane is shown. The storage
    // estimate is the browser's own number; the service worker state is
    // read from the registration, not guessed.
    void (async () => {
      try {
        const est = await navigator.storage?.estimate?.()
        if (est?.usage != null) storageUsed = formatSize(est.usage)
      } catch { /* not supported: leave the placeholder */ }
      try {
        const reg = await navigator.serviceWorker?.getRegistration?.()
        swState = reg?.active ? 'Active' : reg?.installing ? 'Installing' : 'None'
      } catch { swState = 'None' }
    })()
  })
  const cat = $derived(setCat ?? 'profile')
  async function doDeleteAccount() {
    if (!relay) return
    delBusy = true
    try {
      await deleteAccount(relay.id)
      confirmDelAcct = false
      relayDialog?.close()
    } finally {
      delBusy = false
    }
  }

  function openRelayDetails() {
    void refreshPush()
    setCat = null
    relayDialog?.showModal()
    // §2.2: the Relay pane states what the descriptor advertises, so ask for
    // a fresh descriptor when the pane opens. A stored descriptor that
    // predates the capability framework would otherwise show SPT/1 alone.
    if (relay) void refreshDescriptor(relay, true)
  }

  async function togglePush() {
    if (!relay || pushBusy) return
    pushBusy = true
    pushError = ''
    try {
      if (push === 'on') await pushDisable(relay.id)
      else await pushEnable(relay.id)
      push = await pushState(relay.id)
    } catch (e) {
      pushError = e instanceof Error ? e.message : String(e)
    } finally {
      pushBusy = false
    }
  }

  function openAddDevice() {
    relayDialog?.close()
    pairKey++
    pairDialog?.showModal()
  }

  // Devices pane: the directory's view of this account's devices, read
  // when the pane opens (a LOOKUP consumes a prekey, so not on a timer).
  let devices = $state<DeviceRow[] | null>(null)
  let devicesBusy = $state(false)
  let devicesError = $state('')
  let revokeBusy = $state<string | null>(null)
  let confirmRevoke = $state<string | null>(null)
  let revokedNote = $state('')
  let refreshBusy = $state(false)
  let refreshNote = $state('')

  async function loadDevices() {
    if (!relay) return
    devicesBusy = true
    devicesError = ''
    try {
      devices = await listDevices(relay.id)
    } catch (e) {
      devicesError = e instanceof Error ? e.message : String(e)
    } finally {
      devicesBusy = false
    }
  }

  function shortId(d: string) {
    return d.slice(0, 8) + '…'
  }

  async function doRevoke(deviceId: string) {
    if (!relay) return
    revokeBusy = deviceId
    try {
      const dropped = await revokeDevice(relay.id, deviceId)
      revokedNote = dropped > 0
        ? `Device revoked. ${dropped} queued message${dropped === 1 ? ' was' : 's were'} discarded — they were sealed to the revoked device's keys.`
        : 'Device revoked. No queued messages had to be discarded.'
      confirmRevoke = null
      await loadDevices()
    } catch (e) {
      devicesError = e instanceof Error ? e.message : String(e)
    } finally {
      revokeBusy = null
    }
  }

  async function doRefreshManifest() {
    if (!relay) return
    refreshBusy = true
    refreshNote = ''
    try {
      refreshNote = (await refreshManifest(relay.id))
        ? 'Manifest refreshed at a new epoch.'
        : 'The relay refused the refresh — it will retry on the next sync.'
    } catch (e) {
      refreshNote = e instanceof Error ? e.message : String(e)
    } finally {
      refreshBusy = false
    }
  }

  function pick(id: string) {
    app.selectedRelay = id
    app.selectedConversation = null
  }

  async function write(e: SubmitEvent) {
    e.preventDefault()
    toError = ''
    let address = to.trim()
    if (!address) return
    if (!address.includes('@') && relay) address = `${address}@${relay.host}`
    toBusy = true
    try {
      await startConversation(address)
      to = ''
    } catch (err) {
      toError = err instanceof Error ? err.message : String(err)
    } finally {
      toBusy = false
    }
  }

  async function copyAddress() {
    if (!relay?.account) return
    await navigator.clipboard.writeText(addressOf(relay))
    copied = true
    setTimeout(() => (copied = false), 1600)
  }

  function preview(c: (typeof conversations)[number]): string {
    const last = c.messages[c.messages.length - 1]
    if (!last) return 'No letters yet'
    if (last.from === 'event') return last.text
    if (last.attachment) {
      const a = last.attachment
      const label = a.kind === 'image' ? 'Photo' : a.kind === 'video' ? 'Video' : a.kind === 'voice' ? 'Voice note' : a.kind === 'audio' ? 'Audio' : (a.manifest.name ?? 'File')
      const body = last.text ? `${label} · ${plainPreview(last.text)}` : label
      if (c.groupId && last.from === 'them') {
        const g = app.vault.groups[c.groupId]
        return `${memberName(g?.state.members.find((m) => m.account_id === last.sender), last.sender)}: ${body}`
      }
      return (last.from === 'me' ? 'You: ' : '') + body
    }
    if (c.groupId && last.from === 'them') {
      const g = app.vault.groups[c.groupId]
      return `${memberName(g?.state.members.find((m) => m.account_id === last.sender), last.sender)}: ${plainPreview(last.text)}`
    }
    return (last.from === 'me' ? 'You: ' : '') + plainPreview(last.text)
  }
</script>

<div class="shell" class:reading={!!open}>
  <nav class="rail" aria-label="Relays">
    {#each app.vault.relays as r (r.id)}
      <button
        class="relay"
        class:active={r.id === app.selectedRelay}
        onclick={() => pick(r.id)}
        title={r.host}
        aria-label="{r.host}{unreadByRelay[r.id] ? `, ${unreadByRelay[r.id]} unread` : ''}"
        aria-current={r.id === app.selectedRelay ? 'true' : undefined}
      >
        <Postmark id={r.id} size={40} />
        {#if unreadByRelay[r.id]}<span class="badge">{unreadByRelay[r.id]}</span>{/if}
      </button>
    {/each}
    <button class="add" onclick={() => openAdd()} aria-label="Add a relay" title="Add a relay">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
    </button>
  </nav>

  <section class="list" aria-label="Letters">
    {#if relay}
      <header class="list-head">
        <button class="relay-name" onclick={openRelayDetails}>
          <span class="host">{relay.host}</span>
          <span class="sub">
            {#if relay.brokenPin}<span class="warn">Relay identity changed</span>
            {:else if relay.syncError}<span class="warn">Can't reach relay</span>
            {:else if relay.account}Relay details
            {:else}No account yet{/if}
          </span>
        </button>
        <button class="icon-btn gear" onclick={openRelayDetails} aria-label="Settings" title="Settings">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </header>

      {#if relay.account}
        <form class="write" onsubmit={write}>
          <label class="visually-hidden" for="to">Write to an address</label>
          <div class="write-row">
            <input id="to" name="to" class="field" bind:value={to} placeholder="Write to name@{relay.host}" spellcheck="false" autocomplete="off" />
            <button type="button" class="new-group" onclick={openNewGroup} title="New group" aria-label="New group">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="9" cy="9" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M3.5 18.5c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><path d="M18 8v6M15 11h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
            </button>
          </div>
          {#if toError}<p class="error" role="alert">{toError}</p>{/if}
          {#if toBusy}<p class="muted small">Looking up keys…</p>{/if}
        </form>

        {#if conversations.length > 0 && !showArchived}
          <label class="visually-hidden" for="conv-search">Search letters</label>
          <input id="conv-search" class="field search" type="search" bind:value={query} placeholder="Search letters" autocomplete="off" />
        {/if}

        {#if archivedCount > 0 || showArchived}
          <button class="archived-row" onclick={() => (showArchived = !showArchived)}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="4" rx="1" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M5.5 8.5v9a2 2 0 002 2h9a2 2 0 002-2v-9" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M10 12.5h4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
            <span>{showArchived ? 'Back to letters' : 'Archived'}</span>
            {#if archivedCount && !showArchived}<span class="arch-count tabular">{archivedCount}</span>{/if}
            {#if showArchived}<span class="arch-count tabular">{conversations.length}</span>{/if}
          </button>
        {/if}

        {#if results}
          <ul class="convs">
            {#each results as r (r.conv.id + r.m.id)}
              {@const ct = app.vault.contacts[r.conv.contactId]}
              <li>
                <button class="conv" onclick={() => { app.selectedConversation = r.conv.id; markRead(r.conv.id); query = '' }}>
                  <span class="conv-main">
                    <span class="conv-top">
                      <span class="name"><bdi>{r.conv.groupId ? (app.vault.groups[r.conv.groupId]?.state.name ?? 'Group') : ct ? contactName(ct, r.conv.relayId) : strangerName(r.conv.contactId)}</bdi></span>
                      <span class="when tabular">{formatWhen(r.m.at)}</span>
                    </span>
                    <span class="conv-bottom"><span class="preview">{r.m.text.slice(0, 80)}</span></span>
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        {:else if conversations.length === 0}
          <div class="empty">
            <p>No letters on {relay.host} yet.</p>
            <p class="muted">Write to someone by their address, or share yours:</p>
            <button class="mine" onclick={copyAddress}>
              <span>{addressOf(relay)}</span>
              <span class="copy">{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        {:else}
          <ul class="convs">
            {#each conversations as c (c.id)}
              {@const contact = app.vault.contacts[c.contactId]}
              <li>
                <button
                  class="conv"
                  class:active={c.id === app.selectedConversation}
                  class:pinned={!!c.pinned}
                  onclick={() => {
                    app.selectedConversation = c.id
                    markRead(c.id)
                  }}
                  oncontextmenu={(e) => { e.preventDefault(); convMenu = { x: e.clientX, y: e.clientY, id: c.id }; convMenuOpen = true }}
                >
                  {#if c.groupId && app.vault.groups[c.groupId]}
                    <GroupMark group={app.vault.groups[c.groupId]} size={40} />
                  {:else}
                    <Avatar id={c.contactId} url={profileOf(contact, c.relayId)?.avatarUrl} size={40} />
                  {/if}
                  <span class="conv-main">
                    <span class="conv-top">
                      <span class="name"><bdi>{c.groupId ? (app.vault.groups[c.groupId]?.state.name ?? 'Group') : contact ? contactName(contact, c.relayId) : strangerName(c.contactId)}</bdi></span>
                      <span class="when tabular">{formatWhen(c.updatedAt)}</span>
                    </span>
                    <span class="conv-bottom">
                      {#if contact?.identityWarning}<span class="flag" title={contact.identityWarning}>Identity changed</span>{/if}
                      <span class="preview" class:unread={c.unread > 0}>{preview(c)}</span>
                      {#if c.unread}<span class="dot" aria-label="{c.unread} unread"></span>{/if}
                    </span>
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <div class="empty">
          <p>You trust this relay but haven't made an account on it yet.</p>
          <button class="btn" onclick={() => openAdd(relay.id)}>Create account</button>
        </div>
      {/if}
    {/if}
  </section>

  <section class="main">
    {#if open}
      {#if open.groupId}
        {#key open.id}<GroupView conv={open} onBack={() => (app.selectedConversation = null)} />{/key}
      {:else}
        {#key open.id}<ConversationView conv={open} onBack={() => (app.selectedConversation = null)} />{/key}
      {/if}
    {:else}
      <div class="placeholder">
        <p>Choose a letter, or write to someone by their address.</p>
      </div>
    {/if}
  </section>
</div>

<CallScreen />

<dialog bind:this={addDialog} onclose={() => (setupResume = null)}>
  <div class="dialog-body">
    {#key setupKey}
      <RelaySetup startAt={setupResume} onDone={() => addDialog?.close()} />
    {/key}
  </div>
</dialog>

<dialog class="set-dlg" bind:this={relayDialog} onclose={() => (confirmErase = false)}>
  {#if relay}
    <div class="dialog-body settings" class:showing-pane={setCat !== null}>
      <aside class="set-nav">
        <button class="sheet-x set-x" aria-label="Close settings" onclick={() => relayDialog?.close()}>✕</button>
        <div class="identity">
          <Postmark id={relay.id} size={44} />
          <div>
            <h2>{relay.host}</h2>
            <p class="muted small">Trusted {formatWhen(relay.trustedAt, true)}</p>
          </div>
        </div>
        {#if relay.account}
          <nav class="set-list" aria-label="Settings sections">
            <button class="set-item" class:on={cat === 'profile'} onclick={() => (setCat = 'profile')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="8" r="3.4" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M5 19c.8-3.6 3.6-5.4 7-5.4s6.2 1.8 7 5.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
              Profile
            </button>
            <button class="set-item" class:on={cat === 'devices'} onclick={() => (setCat = 'devices')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="5" width="13" height="9.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M7 18h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><rect x="16.5" y="9" width="4.5" height="9" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7" /></svg>
              Devices
            </button>
            <button class="set-item" class:on={cat === 'notifications'} onclick={() => (setCat = 'notifications')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 16v-5a6 6 0 0112 0v5l1.6 2.4H4.4z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /><path d="M10 21h4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
              Notifications
            </button>
            <button class="set-item" class:on={cat === 'stickers'} onclick={() => (setCat = 'stickers')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><circle cx="9" cy="10" r="1" fill="currentColor" /><circle cx="15" cy="10" r="1" fill="currentColor" /></svg>
              Stickers &amp; emoji
            </button>
            <button class="set-item" class:on={cat === 'preferences'} onclick={() => (setCat = 'preferences')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 8h10M18 8h2M4 16h2M10 16h10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><circle cx="16" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.7" /><circle cx="8" cy="16" r="2" fill="none" stroke="currentColor" stroke-width="1.7" /></svg>
              Preferences
            </button>
            <button class="set-item" class:on={cat === 'blocked'} onclick={() => (setCat = 'blocked')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M5.8 5.8l12.4 12.4" stroke="currentColor" stroke-width="1.7" /></svg>
              Blocked
            </button>
            <button class="set-item" class:on={cat === 'backup'} onclick={() => (setCat = 'backup')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /><path d="M5 17.5V19a1.5 1.5 0 001.5 1.5h11A1.5 1.5 0 0019 19v-1.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
              Backup
            </button>
            <button class="set-item" class:on={cat === 'relay'} onclick={() => (setCat = 'relay')}
              ><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="4" y="4.5" width="16" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7" /><rect x="4" y="13.5" width="16" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7" /><circle cx="7.5" cy="7.5" r="0.9" fill="currentColor" /><circle cx="7.5" cy="16.5" r="0.9" fill="currentColor" /></svg>
              Relay
            </button>
            <button class="set-item" class:on={cat === 'diagnostics'} onclick={() => (setCat = 'diagnostics')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M10.5 3.5a5 5 0 015 5c0 1.2-.4 2.3-1.1 3.1l5 5-1.8 1.8-5-5a5 5 0 11-2.1-9.9z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /></svg>
              Diagnostics
            </button>
            <button class="set-item" class:on={cat === 'about'} onclick={() => (setCat = 'about')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M12 11v5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><circle cx="12" cy="8" r="1" fill="currentColor" /></svg>
              About
            </button>
            <button class="set-item danger" class:on={cat === 'danger'} onclick={() => (setCat = 'danger')}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4L2.8 20h18.4z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /><path d="M12 10.5v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><circle cx="12" cy="17.2" r="0.9" fill="currentColor" /></svg>
              Danger zone
            </button>
          </nav>
        {/if}
      </aside>
      <div class="set-pane">
        <button class="set-back" onclick={() => (setCat = null)}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
          Settings
        </button>
        {#if relay.account}
          {@const mine = relay.account.profile}
          {#if cat === 'profile'}
            <h3 class="set-title">Profile</h3>
            <div class="me">
              <Avatar id={app.vault.identity?.account_id ?? ''} url={mine?.avatarUrl} size={48} stamp={false} />
              <div class="me-text">
                <p class="me-name">{mine?.text.name ?? 'No public profile'}</p>
                <p class="muted small">{mine ? 'Visible to anyone who looks you up here' : 'You appear as your address only'}</p>
              </div>
              <button class="btn quiet small-btn" onclick={editProfile}>{mine ? 'Edit' : 'Set up'}</button>
            </div>
            <p class="label">Your address</p>
            <button class="mine" onclick={copyAddress}><span>{addressOf(relay)}</span><span class="copy">{copied ? 'Copied' : 'Copy'}</span></button>
            <details class="share-qr">
              <summary class="muted small">Show a code to scan</summary>
              <ShareCode text={`stillpost://${addressOf(relay)}`} size={200} pixelSize={4} label="Your address" />
              <p class="muted small">Scan it with another Stillpost. The Stillcode is Stillpost's own code, in the shape of the mark; the QR is for any camera app, and the plain address works everywhere.</p>
            </details>
          {:else if cat === 'devices'}
            <h3 class="set-title">Devices</h3>
            <button class="btn quiet" onclick={openAddDevice}>Add a device…</button>
            <p class="muted small">Pair another phone or computer with this account. The account keys travel to it end-to-end; the relay can't read them.</p>
            <div class="row">
              <button class="btn quiet" disabled={devicesBusy} onclick={loadDevices}>{devicesBusy ? 'Checking…' : devices ? 'Reload devices' : 'Show devices'}</button>
              <button class="btn quiet" disabled={refreshBusy} onclick={doRefreshManifest}>{refreshBusy ? 'Refreshing…' : 'Refresh manifest'}</button>
            </div>
            {#if refreshNote}<p class="muted small">{refreshNote}</p>{/if}
            {#if revokedNote}<p class="muted small">{revokedNote}</p>{/if}
            {#if devicesError}<p class="error" role="alert">{devicesError}</p>{/if}
            {#if devices}
              {#each devices as d (d.device_id)}
                <div class="pack-row">
                  <span>
                    <span class="mono">{shortId(d.device_id)}</span>
                    {#if d.mine}<span class="muted small"> · this device</span>{/if}
                    <span class="muted small"> · {d.status === 0 ? 'active' : d.status === 1 ? 'revoked' : 'expired'} · epoch {d.epoch}</span>
                  </span>
                  {#if !d.mine && d.status === 0}
                    {#if confirmRevoke === d.device_id}
                      <span class="row">
                        <button class="btn danger" disabled={revokeBusy !== null} onclick={() => doRevoke(d.device_id)}>Revoke for real</button>
                        <button class="btn quiet" onclick={() => (confirmRevoke = null)}>Cancel</button>
                      </span>
                    {:else}
                      <button class="btn danger" onclick={() => (confirmRevoke = d.device_id)}>Revoke…</button>
                    {/if}
                  {/if}
                </div>
              {/each}
              <p class="muted small">Revoking a device stops it from fetching new letters here and discards letters queued for it — they were sealed to its keys and would be unreadable anyway. The relay tells you how many were discarded.</p>
            {/if}
          {:else if cat === 'notifications'}
            <h3 class="set-title">Notifications</h3>
            {#if push === 'unsupported'}
              <p class="muted small">This browser or relay can't deliver wake-up pings. Letters still arrive whenever Stillpost is open.</p>
            {:else}
              <button class="btn quiet" disabled={pushBusy} onclick={togglePush}>
                {push === 'on' ? 'Turn off notifications' : push === 'denied' ? 'Notifications blocked in the browser' : 'Turn on notifications'}
              </button>
              <p class="muted small">The relay pings this device when mail is waiting. The ping says nothing about who wrote or what.</p>
            {/if}
            {#if pushError}<p class="error" role="alert">{pushError}</p>{/if}
          {:else if cat === 'stickers'}
            <h3 class="set-title">Stickers &amp; emoji</h3>
            {#if app.vault.packs.length}
              {#each app.vault.packs as pack (pack.id)}
                <div class="pack-row">
                  <span>{pack.name} <span class="muted small">· {pack.items.length} item{pack.items.length === 1 ? '' : 's'}</span></span>
                  <button class="btn quiet small-btn" onclick={() => deletePack(pack.id)}>Delete</button>
                </div>
              {/each}
            {:else}
              <p class="muted small">No packs yet. A pack is a set of stickers or custom emoji you share through letters; the images ride the same encrypted attachment path as everything else.</p>
            {/if}
            <form class="pack-form" onsubmit={(e) => { e.preventDefault(); void makePack() }}>
              <input class="field" bind:value={packName} placeholder="Pack name" maxlength="24" />
              <select class="field" bind:value={packRole}>
                <option value="sticker">Stickers</option>
                <option value="emoji">Emoji</option>
              </select>
              <input class="visually-hidden" type="file" accept="image/*" multiple bind:this={packFiles} onchange={(e) => { packPicked = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = '' }} />
              <button type="button" class="btn quiet" onclick={() => packFiles?.click()}>{packPicked.length ? `${packPicked.length} image${packPicked.length === 1 ? '' : 's'}` : 'Choose images'}</button>
              <button class="btn" disabled={!packName.trim() || !packPicked.length || packBusy}>{packBusy ? 'Uploading…' : 'Create pack'}</button>
            </form>
            {#if packError}<p class="error" role="alert">{packError}</p>{/if}
          {:else if cat === 'preferences'}
            <h3 class="set-title">Preferences</h3>
            <label class="pref">
              <input type="checkbox" checked={shrinkPhotos} onchange={(e) => setShrinkPhotos(e.currentTarget.checked)} />
              <span>Compress files before sending</span>
            </label>
            {#if shrinkPhotos}
              <label class="pref-format">
                <span class="label">Format</span>
                <select class="field" bind:value={compFormat} onchange={(e) => setCompFormat(e.currentTarget.value)}>
                  <option value="auto">Auto — smallest of the candidates</option>
                  <option value="gzip">gzip — fastest, widely compatible</option>
                  <option value="deflate">deflate — zlib stream</option>
                  <option value="deflate-raw">deflate-raw — no wrapper, often smallest</option>
                </select>
              </label>
            {/if}
            <p class="muted small">Photos are downscaled and re-encoded on this device, typically 3-10× smaller. Other documents are compressed in the chosen format when that gains anything - text and source shrink hard; media and already-compressed files pass through untouched. You can still choose per file in the composer.</p>
          {:else if cat === 'blocked'}
            <h3 class="set-title">Blocked</h3>
            {@const blocked = Object.values(app.vault.contacts).filter((c) => c.blockedAt)}
            {#if blocked.length === 0}
              <p class="muted small">Nobody is blocked. Blocked contacts' letters are dropped on arrival - never decrypted, never shown, never counted as unread.</p>
            {:else}
              {#each blocked as bc (bc.accountId)}
                <div class="pack-row">
                  <span><bdi>{bc.nickname ?? bc.accountId.slice(0, 12) + '…'}</bdi> <span class="muted small">· blocked {formatWhen(bc.blockedAt ?? 0, true)}</span></span>
                  <button class="btn quiet small-btn" onclick={() => { delete bc.blockedAt }}>Unblock</button>
                </div>
              {/each}
            {/if}
          {:else if cat === 'backup'}
            <h3 class="set-title">Backup</h3>
            <p class="muted small">
              Export your account data — contacts, groups, and conversation list — as an encrypted SPT-012 container.
              The file holds your data, not your identity: your identity is the recovery phrase below. Keep the file
              somewhere safe and the passphrase somewhere safer. Attachments are not included; files still on the relay
              re-download after a restore.
            </p>
            <div class="backup-grid">
              <div>
                <p class="label">Export</p>
                <input class="field" type="password" bind:value={backupPass} placeholder="Passphrase" autocomplete="new-password" />
                <input class="field" type="password" bind:value={backupPass2} placeholder="Repeat passphrase" autocomplete="new-password" />
                <button class="btn quiet" disabled={backupBusy} onclick={downloadBackup}>{backupBusy ? 'Encrypting…' : 'Download backup'}</button>
              </div>
              <div>
                <p class="label">Restore into this device</p>
                <input class="visually-hidden" type="file" accept=".spbc,application/octet-stream" bind:this={backupInput} onchange={(e) => (backupFile = e.currentTarget.files?.[0] ?? null)} />
                <button class="btn quiet small-btn" onclick={() => backupInput?.click()}>{backupFile ? backupFile.name : 'Choose backup file'}</button>
                <input class="field" type="password" bind:value={backupPass} placeholder="Backup passphrase" autocomplete="off" />
                {#if backupFile}
                  <label class="muted small">When the device already has data:
                    <select class="field" bind:value={restoreMode}>
                      <option value="merge">Merge — keep what is here, add what is missing</option>
                      <option value="replace">Replace — start from the backup's contents</option>
                    </select>
                  </label>
                  <button class="btn danger" disabled={backupBusy} onclick={restoreBackup}>{backupBusy ? 'Restoring…' : 'Restore'}</button>
                {/if}
              </div>
            </div>
            {#if backupError}<p class="error" role="alert">{backupError}</p>{/if}
            <p class="label">Recovery phrase</p>
            {#if phraseShown}
              <p class="mono" style="user-select: all; word-break: break-word;">{phraseShown}</p>
              <p class="muted small">This phrase IS your account. Anyone who reads it can become you; if you lose it and
                your devices, no one can recover the account. It is never stored — write it down now.</p>
              <button class="btn quiet small-btn" onclick={() => (phraseShown = '')}>Hide</button>
            {:else}
              <button class="btn quiet small-btn" onclick={revealPhrase}>Show my recovery phrase</button>
              <p class="muted small">24 words, derived from your account's root key. Shown once per reveal; never stored.</p>
            {/if}
          {:else if cat === 'relay'}
            <h3 class="set-title">Relay</h3>
            <p class="label">Fingerprint</p>
            <Fingerprint hex={relay.info.root_fingerprint} />
            <p class="label" style="margin-top:10px">Protocol</p>
            <ProtocolBadges caps={relay.info.capabilities} />
            <dl class="facts">
              <div><dt>One-time keys ready</dt><dd class="tabular">{relay.account.prekeys.length}</dd></div>
              <div><dt>Running</dt><dd class="tabular">{APP_VERSION}</dd></div>
              <div><dt>Last checked</dt><dd>{relay.lastSync ? formatWhen(relay.lastSync, true) : 'Not yet'}</dd></div>
              {#if relay.quota}
                <div><dt>Attachment storage</dt><dd class="tabular">{relay.quota.quota ? `${formatSize(relay.quota.used)} of ${formatSize(relay.quota.quota)}` : `${formatSize(relay.quota.used)} (no limit)`}</dd></div>
              {/if}
              {#if relay.rejected}<div><dt>Discarded letters</dt><dd class="tabular warn">{relay.rejected} failed verification</dd></div>{/if}
            </dl>
            {#if relay.brokenPin}<p class="error">{relay.brokenPin}</p>{:else if relay.syncError}<p class="error">{relay.syncError}</p>{/if}
          {:else if cat === 'diagnostics'}
            <h3 class="set-title">Diagnostics</h3>
            <p class="muted small">
              What the directory advertises for an address, which devices survive manifest verification, whether this
              browser's core can parse and seal to each device's prekey, and this device's own pool level. Read-only:
              nothing is sent, nothing changes.
            </p>
            <div class="row">
              <input
                id="diag-address"
                class="field"
                placeholder="name@{relay.host} — blank tests your own address"
                bind:value={diagAddress}
                spellcheck="false"
                autocomplete="off"
              />
              <button class="btn" disabled={diagBusy} onclick={() => runDiag(relay)}>{diagBusy ? 'Testing…' : 'Test address'}</button>
            </div>
            {#if diagOut}<pre class="diag-out">{diagOut}</pre>{/if}
          {:else if cat === 'about'}
            <h3 class="set-title">About</h3>
            <div class="about-head">
              <Postmark id={app.vault.relays[0]?.id ?? 'stillpost'} size={52} />
              <div>
                <p class="about-name">Stillpost</p>
                <p class="muted small">Letters only the recipient can open.</p>
              </div>
            </div>
            <dl class="facts">
              <div><dt>Version</dt><dd class="tabular">{APP_VERSION}</dd></div>
              <div><dt>Protocol</dt><dd class="tabular">SPT/1.1</dd></div>
              <div><dt>License</dt><dd><a class="about-link" href="https://github.com/stillpost/client-web/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Apache 2.0</a></dd></div>
            </dl>
            <div class="about-links">
              <a class="about-link" href="https://web.stillpost.dev" target="_blank" rel="noopener noreferrer">Website</a>
              <a class="about-link" href="https://github.com/stillpost/client-web" target="_blank" rel="noopener noreferrer">Source</a>
              <a class="about-link" href="/changelog.json" target="_blank" rel="noopener noreferrer">Changelog</a>
            </div>
            <p class="label">This device</p>
            <dl class="facts">
              <div><dt>Storage used</dt><dd class="tabular">{storageUsed ?? '…'}</dd></div>
              <div><dt>Service worker</dt><dd class="tabular">{swState}</dd></div>
              <div><dt>File compression</dt><dd class="tabular">{'CompressionStream' in globalThis ? 'Available' : 'Unavailable'}</dd></div>
              <div><dt>Relays trusted</dt><dd class="tabular">{app.vault.relays.length}</dd></div>
              <div><dt>Letters stored</dt><dd class="tabular">{Object.values(app.vault.conversations).reduce((n, c) => n + c.messages.length, 0)}</dd></div>
            </dl>
            <p class="muted small">
              Stillpost is end-to-end encrypted mail through relays you choose. The relay stores sealed envelopes and
              attachment chunks, and can read none of it. The client and the protocol core are open source under
              Apache 2.0.
            </p>
          {:else if cat === 'danger'}
            <h3 class="set-title danger-title">Danger zone</h3>
            {#if confirmDelAcct}
              <div class="row">
                <button class="btn danger" disabled={delBusy} onclick={doDeleteAccount}>{delBusy ? 'Deleting…' : 'Delete the account for real'}</button>
                <button class="btn quiet" onclick={() => (confirmDelAcct = false)}>Cancel</button>
              </div>
              <p class="muted small">
                This erases the account on {relay.host}: the address, its directory entry, every queued letter, and the
                attachment storage. The address becomes free for anyone to register. Letters already delivered to your
                other devices stay there. This cannot be undone.
              </p>
            {:else}
              <div class="row">
                <button class="btn danger" onclick={() => (confirmDelAcct = true)}>Delete account on this relay…</button>
              </div>
            {/if}
            <div class="row">
              {#if !confirmErase}
                <button class="btn danger" onclick={() => (confirmErase = true)}>Remove relay…</button>
              {:else}
                <button class="btn danger" onclick={async () => { relayDialog?.close(); await removeRelay(relay.id) }}>Remove relay and its letters</button>
              {/if}
            </div>
            <details class="erase">
              <summary>Erase this device</summary>
              <p class="muted small">Deletes every key, relay, and letter stored in this browser. Without a backup, the accounts can't be recovered.</p>
              <button class="btn danger" onclick={eraseEverything}>Erase everything on this device</button>
            </details>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</dialog>

<dialog bind:this={pairDialog}>
  <div class="dialog-body">
    {#key pairKey}
      {#if relay?.account}<AddDevice relayId={relay.id} onDone={() => pairDialog?.close()} />{/if}
    {/key}
  </div>
</dialog>

<dialog bind:this={groupDialog}>
  <form class="dialog-body newgroup" onsubmit={makeGroup}>
    <h2>New group</h2>
    <p class="muted small">
      Up to 256 people. Everyone you add sees who else is in it. You can reach people on relays where you have an account.
    </p>
    <label class="stack-label">
      <span class="label">Name</span>
      <input class="field" name="gname" bind:value={gName} maxlength="64" placeholder="Book club" autocomplete="off" />
    </label>
    <div class="stack-label">
      <label class="label" for="gmember">People</label>
      {#if gMembers.length}
        <ul class="chips">
          {#each gMembers as a (a)}
            <li><span>{a}</span><button type="button" aria-label="Remove {a}" onclick={() => (gMembers = gMembers.filter((x) => x !== a))}>×</button></li>
          {/each}
        </ul>
      {/if}
      <div class="chip-row">
        <input id="gmember" name="gmember" class="field" bind:value={gInput} placeholder="name@{relay?.host ?? 'relay'}" spellcheck="false" autocomplete="off"
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ',') addMemberChip(e) }} />
        <button type="button" class="btn quiet small-btn" onclick={() => addMemberChip()} disabled={!gInput.trim()}>Add</button>
      </div>
    </div>
    {#if gError}<p class="error" role="alert">{gError}</p>{/if}
    <div class="row">
      <button class="btn" disabled={gBusy || !gName.trim() || (gMembers.length === 0 && !gInput.trim())}>{gBusy ? 'Creating and sending keys…' : 'Create group'}</button>
      <button type="button" class="btn quiet" onclick={() => groupDialog?.close()}>Cancel</button>
    </div>
  </form>
</dialog>

<dialog bind:this={profileDialog}>
  <div class="dialog-body">
    {#key profileKey}
      {#if relay}<ProfileEditor relayId={relay.id} onDone={() => profileDialog?.close()} />{/if}
    {/key}
  </div>
</dialog>

{#if convMenuOpen && convMenu}
  {@const cm = convMenu as { x: number; y: number; id: string }}
  {@const conv = app.vault.conversations[cm.id]}
  <ContextMenu
    x={cm.x}
    y={cm.y}
    items={conv
      ? [
          { label: 'Open', run: () => (app.selectedConversation = conv.id) },
          ...(conv.unread ? [{ label: 'Mark as read', run: () => markRead(conv.id) }] : []),
          { sep: true },
          conv.pinned
            ? { label: 'Unpin', run: () => { delete conv.pinned } }
            : { label: 'Pin to top', run: () => { conv.pinned = now() } },
          conv.archivedAt
            ? { label: 'Unarchive', run: () => { delete conv.archivedAt } }
            : { label: 'Archive', run: () => { conv.archivedAt = now(); if (app.selectedConversation === conv.id) app.selectedConversation = null } },
          { sep: true },
          { label: 'Delete conversation', danger: true, run: () => void deleteConversation(conv.id) },
        ]
      : []}
    onClose={() => (convMenuOpen = false)}
  />
{/if}

<style>
  .write-row {
    display: flex;
    gap: 0.5rem;
  }
  .write-row .field {
    flex: 1;
    min-width: 0;
  }
  .new-group {
    flex: none;
    width: 2.5rem;
    display: grid;
    place-items: center;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: none;
    color: var(--graphite);
    cursor: pointer;
  }
  .new-group:hover {
    color: var(--ink);
    border-color: var(--ink);
  }
  .newgroup {
    display: grid;
    gap: 1.1rem;
  }
  .newgroup h2 {
    font-size: var(--t-lg);
    font-weight: 650;
  }
  .stack-label {
    display: grid;
    gap: 0.4rem;
  }
  .chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .chips li {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.25rem 0.35rem 0.25rem 0.7rem;
    border-radius: 999px;
    background: var(--fog);
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .chips button {
    border: none;
    background: none;
    width: 1.4rem;
    height: 1.4rem;
    border-radius: 50%;
    cursor: pointer;
    color: var(--graphite);
    font-size: 1rem;
    line-height: 1;
  }
  .chips button:hover {
    background: var(--rule);
    color: var(--ink);
  }
  .chip-row {
    display: flex;
    gap: 0.5rem;
  }
  .chip-row .field {
    flex: 1;
  }
  .me {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.85rem;
    padding: 0.8rem;
    border-radius: var(--radius-s);
    background: var(--fog);
  }
  .me-text {
    flex: 1;
    min-width: 0;
  }
  .me-name {
    font-weight: 650;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .small-btn {
    min-height: 2.1rem;
    padding: 0 0.85rem;
    font-size: var(--t-sm);
  }
  .shell {
    height: 100%;
    display: grid;
    grid-template-columns: 4.5rem minmax(17rem, 22rem) minmax(0, 1fr);
  }
  .rail {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    padding: 1rem 0;
    border-right: 1px solid var(--rule);
    overflow-y: auto;
  }
  .relay,
  .add {
    position: relative;
    display: grid;
    place-items: center;
    width: 3rem;
    height: 3rem;
    border-radius: 14px;
    border: 2px solid transparent;
    background: none;
    padding: 0;
    cursor: pointer;
  }
  .relay.active {
    border-color: var(--ink);
  }
  .relay:not(.active):hover {
    border-color: var(--rule-strong);
  }
  .add {
    color: var(--ink-soft);
    border: 1.5px dashed var(--surface2);
  }
  .add:hover {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-wash);
  }
  .badge {
    position: absolute;
    top: -0.3rem;
    right: -0.35rem;
    min-width: 1.15rem;
    height: 1.15rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--wax);
    color: #fff;
    font-size: 0.6875rem;
    font-weight: 700;
    line-height: 1.15rem;
  }

  .list {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--rule);
  }
  .list-head {
    padding: 0.9rem 1rem 0.5rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .gear {
    flex: none;
    width: 2.5rem;
    height: 2.5rem;
    display: grid;
    place-items: center;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-s);
    background: none;
    color: var(--graphite);
    cursor: pointer;
  }
  .gear:hover {
    color: var(--ink);
    border-color: var(--ink);
    background: var(--patina-wash);
  }
  .relay-name {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    border: none;
    background: none;
    padding: 0.2rem 0.3rem;
    margin-left: -0.3rem;
    border-radius: var(--radius-s);
    cursor: pointer;
    text-align: left;
  }
  .relay-name:hover {
    background: var(--sheet);
  }
  .host {
    font-size: var(--t-lg);
    font-weight: 650;
    letter-spacing: -0.01em;
    line-height: 1.2;
  }
  .sub {
    font-size: var(--t-sm);
    color: var(--graphite);
  }
  .warn {
    color: var(--wax);
  }
  .write {
    padding: 0.4rem 1rem 0.8rem;
    display: grid;
    gap: 0.4rem;
  }
  .write .field {
    min-height: 2.5rem;
    font-size: var(--t-base);
  }
  .small {
    font-size: var(--t-sm);
  }
  .convs {
    list-style: none;
    margin: 0;
    padding: 0 0.5rem 1rem;
    overflow-y: auto;
  }
  .search {
    /* The list column carries 0.5rem; the composer and the rows above
       and below indent to 1rem. Match them or the field hangs out. */
    margin: 0.5rem 1rem;
    width: auto;
  }
  .conv {
    width: 100%;
    display: flex;
    gap: 0.75rem;
    align-items: center;
    padding: 0.6rem 0.5rem;
    border: none;
    border-radius: 10px;
    background: none;
    cursor: pointer;
    text-align: left;
  }
  .conv.pinned .name::before {
    content: '';
    display: inline-block;
    width: 0.55rem;
    height: 0.55rem;
    margin-right: 0.3rem;
    border-radius: 999px;
    background: var(--accent);
    opacity: 0.75;
    vertical-align: 0.08rem;
  }
  .conv:hover {
    background: color-mix(in srgb, var(--sheet) 70%, transparent);
  }
  .conv.active {
    background: var(--sheet);
  }
  .conv-main {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 0.1rem;
  }
  .conv-top,
  .conv-bottom {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    min-width: 0;
  }
  .name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .when {
    font-size: var(--t-xs);
    color: var(--graphite);
    flex: none;
  }
  .preview {
    flex: 1;
    min-width: 0;
    font-size: var(--t-sm);
    color: var(--graphite);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .preview.unread {
    color: var(--ink);
    font-weight: 550;
  }
  .flag {
    flex: none;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--wax);
  }
  .dot {
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--ink);
    align-self: center;
  }
  .empty {
    padding: 1.5rem 1rem;
    display: grid;
    gap: 0.6rem;
    justify-items: start;
  }
  .mine {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    min-width: 0;
    padding: 0.65rem 0.8rem;
    border: 1px dashed var(--rule-strong);
    border-radius: var(--radius-s);
    background: none;
    cursor: pointer;
    text-align: left;
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .mine span:first-child {
    flex: 1;
    word-break: break-all;
  }
  .copy {
    color: var(--graphite);
    font-weight: 600;
    flex: none;
  }
  .mine:hover {
    border-style: solid;
  }

  .main {
    min-width: 0;
    min-height: 0;
    background: var(--sheet);
  }
  .placeholder {
    height: 100%;
    display: grid;
    place-items: center;
    color: var(--graphite);
    padding: 2rem;
    text-align: center;
  }

  .dialog-body {
    padding: clamp(1.25rem, 4vw, 2rem);
  }
  .identity {
    position: relative;
  }
  .sheet-x {
    position: absolute;
    top: 0;
    right: 0;
    width: 2rem;
    height: 2rem;
    border: none;
    border-radius: 8px;
    background: none;
    color: var(--graphite);
    font-size: 0.95rem;
    cursor: pointer;
  }
  .sheet-x:hover {
    color: var(--ink);
    background: var(--patina-wash);
  }
    .pref-format {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .pref-format .field {
    width: auto;
    min-width: 0;
    flex: 1;
  }
  .pref {
    display: flex;
    gap: 0.55rem;
    align-items: center;
    font-size: var(--t-base);
    cursor: pointer;
  }
  .pref input {
    width: 1.05rem;
    height: 1.05rem;
    accent-color: var(--accent);
  }
  .identity {
    display: flex;
    gap: 1rem;
    align-items: center;
  }
  .label {
    font-size: var(--t-sm);
    font-weight: 600;
    margin-bottom: 0.4rem;
  }
  .facts {
    margin: 0;
    display: grid;
    gap: 0.4rem;
  }
  .facts div {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding-bottom: 0.4rem;
    border-bottom: 1px solid var(--rule);
  }
  .facts dt {
    color: var(--graphite);
  }
  .facts dd {
    margin: 0;
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  .erase summary {
    cursor: pointer;
    color: var(--graphite);
    font-size: var(--t-sm);
  }
  .erase[open] {
    display: grid;
    gap: 0.6rem;
  }
  .set-title {
    margin: 0;
    font-size: var(--t-xs);
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--graphite);
  }
  /* Settings: category list beside a pane, Element-style. The global
     dialog cap (34rem) is for forms; a two-pane settings needs room. */
  dialog.set-dlg {
    max-width: min(56rem, calc(100vw - 2rem));
    max-height: min(42rem, calc(100dvh - 3rem));
  }
  .settings {
    position: relative; /* the ✕ anchors to the whole dialog */
    display: grid;
    grid-template-columns: 16rem minmax(0, 1fr);
    /* auto then minmax(0, 1fr): two stretching auto rows pushed the pane
       content to the vertical middle of a full-screen phone. */
    grid-template-rows: auto minmax(0, 1fr);
    align-content: start;
    gap: 0;
    padding: 0;
    width: 100%; /* the dialog owns the width; a fixed one overflowed by the border */
  }
  .set-nav {
    border-right: 1px solid var(--rule);
    padding: 1.2rem 0.9rem;
    display: grid;
    gap: 1rem;
    align-content: start;
    min-width: 0;
  }
  .set-nav .identity > div {
    min-width: 0;
  }
  .set-nav .identity h2,
  .set-nav .identity p {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .set-x {
    position: absolute;
    top: 0.9rem;
    right: 0.9rem;
    z-index: 1;
  }
  .backup-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.4rem;
    align-items: start;
  }
  .backup-grid > div {
    display: grid;
    gap: 0.55rem;
    align-content: start;
    min-width: 0;
  }
  .set-list {
    display: grid;
    gap: 0.15rem;
  }
  .set-item {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    width: 100%;
    border: none;
    background: none;
    text-align: left;
    padding: 0.5rem 0.6rem;
    border-radius: 8px;
    font: inherit;
    font-size: var(--t-sm);
    color: var(--ink);
    cursor: pointer;
  }
  .set-item svg {
    color: var(--graphite);
    flex: none;
  }
  .set-item:hover {
    background: var(--patina-wash);
  }
  .set-item.on {
    background: var(--accent-wash);
    color: var(--accent);
    font-weight: 600;
  }
  .set-item.on svg {
    color: var(--accent);
  }
  .set-item.danger {
    color: var(--wax);
  }
  .set-item.danger svg {
    color: var(--wax);
  }
  .set-item.danger.on {
    background: color-mix(in srgb, var(--wax) 12%, transparent);
  }
  .set-pane {
    padding: 3.4rem 1.6rem 1.4rem;
    overflow-y: auto;
    display: grid;
    /* minmax(0, 1fr), not auto: the address is one unbreakable word and
       an auto track would size to its max-content, pushing the pane past
       the dialog edge. */
    grid-template-columns: minmax(0, 1fr);
    gap: 0.55rem;
    align-content: start;
    min-width: 0;
  }
  .set-pane .set-title {
    margin-bottom: 0.2rem;
  }
  .set-title.danger-title {
    color: var(--wax);
  }
  .set-back {
    display: none;
  }
  .about-head {
    display: flex;
    align-items: center;
    gap: 0.85rem;
  }
  .about-name {
    font-size: var(--t-lg);
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .about-links {
    display: flex;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .about-link {
    color: var(--accent);
    text-decoration: none;
  }
  .about-link:hover {
    text-decoration: underline;
  }
  @media (max-width: 760px), (max-height: 540px) {
    /* Full-screen settings on phones: a page, not a floating card. A
       landscape phone is wide but short - the height clause catches it,
       or it would get the desktop modal floating mid-screen. */
    dialog.set-dlg {
      width: 100vw;
      max-width: none;
      height: 100dvh;
      max-height: none;
      border: none;
      border-radius: 0;
    }
    .settings {
      grid-template-columns: 1fr;
      height: 100%;
    }
    .set-nav {
      border-right: none;
      padding: 1rem 0.9rem 0.6rem;
    }
    .settings.showing-pane .set-list {
      display: none;
    }
    .settings.showing-pane .set-nav {
      padding-bottom: 0;
      border-bottom: 1px solid var(--rule);
    }
    .settings:not(.showing-pane) .set-pane {
      display: none;
    }
    .set-item {
      padding: 0.85rem 0.7rem;
      font-size: var(--t-base);
      position: relative;
    }
    .set-item::after {
      content: '';
      position: absolute;
      right: 0.9rem;
      top: 50%;
      width: 0.5rem;
      height: 0.5rem;
      border-top: 1.5px solid var(--graphite);
      border-right: 1.5px solid var(--graphite);
      transform: translateY(-50%) rotate(45deg);
      opacity: 0.7;
    }
    .set-pane {
      padding: 3rem 1.1rem 2rem;
      overflow-y: auto;
    }
    .backup-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .set-back {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      border: none;
      background: none;
      color: var(--graphite);
      font: inherit;
      font-size: var(--t-sm);
      cursor: pointer;
      padding: 0.2rem 0;
      justify-self: start;
    }
  }

  /* Narrow screens: rail across the top, one pane at a time. */
  @media (max-width: 760px) {
    .shell {
      grid-template-columns: 1fr;
      grid-template-rows: auto 1fr;
    }
    .rail {
      flex-direction: row;
      border-right: none;
      border-bottom: 1px solid var(--rule);
      padding: 0.6rem 1rem;
      overflow-x: auto;
    }
    .list {
      border-right: none;
    }
    .main {
      display: none;
    }
    .shell.reading .list,
    .shell.reading .rail {
      display: none;
    }
    .shell.reading {
      grid-template-rows: 1fr;
    }
    .shell.reading .main {
      display: block;
    }
  }
</style>
