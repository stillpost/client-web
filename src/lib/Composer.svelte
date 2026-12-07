<script lang="ts">
  // Message composer: text, files (picker, paste, drop), and voice notes.
  // Files are staged with an optional caption before anything is sent.
  import { formatSize } from './attachments'
  import { compressImage, compressible, asFile, type Compressed } from './compress'
  import { browserDsp, cleanVoice } from './voice'
  import { app, sendSticker, sharePackTo } from './app.svelte'
  import { itemUrl } from './packs.svelte'
  const stickerUrl = itemUrl

  let {
    placeholder,
    onText,
    onFiles,
    onVoice,
    disabled = false,
    reply = null,
    onCancelReply,
    onTyping,
    edit,
    onCancelEdit,
    convId,
  }: {
    placeholder: string
    onText: (text: string) => void
    onFiles: (files: File[], caption: string) => void
    onVoice: (blob: Blob) => void
    disabled?: boolean
    reply?: { name: string; text: string } | null
    onCancelReply?: () => void
    onTyping?: () => void
    edit?: { name: string; text: string } | null
    onCancelEdit?: () => void
    convId?: string
  } = $props()

  let draft = $state('')
  // Editing seeds the composer with the letter's current text.
  $effect(() => { if (edit) draft = edit.text })
  let staged = $state<{ file: File; url?: string; compress?: boolean; compressed?: Compressed; busy?: boolean }[]>([])
  // The global preference: when on, images stage with compression already
  // chosen. Per-file the user can still toggle each one; the chip shows
  // the original and the compressed size side by side. Read at attach time:
  // localStorage is not reactive, and the preference changes in Settings.
  const autoCompress = () => typeof localStorage !== 'undefined' && localStorage.getItem('sp-compress') === 'on'
  let picker = $state<HTMLInputElement>()
  let dragging = $state(false)

  // Pack picker: stickers send as attachment letters, emoji insert shortcodes.
  let showPacks = $state(false)
  function insertShortcode(name: string) {
    draft = (draft ? draft.replace(/\s*$/, '') + ' ' : '') + `:${name}: `
  }

  // Voice recording.
  let rec = $state<MediaRecorder | null>(null)
  let recStart = $state(0)
  let recNow = $state(0)
  let recError = $state('')
  let ticker: ReturnType<typeof setInterval> | null = null
  let parts: Blob[] = []
  let cancelled = false

  export function addFiles(files: FileList | File[]) {
    for (const f of files) {
      const compress = compressible(f)
      staged.push({ file: f, url: f.type.startsWith('image/') || f.type.startsWith('video/') ? URL.createObjectURL(f) : undefined, compress: compress ? autoCompress() : undefined })
      if (compress) void measure(staged.length - 1)
    }
  }

  /** Sizes an image both ways ahead of sending, so the choice is informed:
   * the chip shows 1.8 MB → 240 KB before the letter goes anywhere. */
  async function measure(i: number) {
    const s = staged[i]
    if (!s?.compress) return
    s.busy = true
    try {
      s.compressed = (await compressImage(s.file)) ?? undefined
    } finally {
      s.busy = false
    }
  }

  function toggleCompress(i: number) {
    const s = staged[i]
    if (s.compress === undefined) return
    s.compress = !s.compress
    if (s.compress && !s.compressed) void measure(i)
  }

  function unstage(i: number) {
    if (staged[i].url) URL.revokeObjectURL(staged[i].url!)
    staged.splice(i, 1)
  }

  function submit(e?: Event) {
    e?.preventDefault()
    if (staged.length) {
      onFiles(
        staged.map((s) => (s.compress && s.compressed ? asFile(s.compressed, s.file) : s.file)),
        draft,
      )
      for (const s of staged) if (s.url) URL.revokeObjectURL(s.url!)
      staged = []
      draft = ''
      return
    }
    if (!draft.trim()) return
    const t = draft
    draft = ''
    onText(t)
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length) {
      e.preventDefault()
      addFiles(files)
    }
  }

  async function startVoice() {
    recError = ''
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: browserDsp(true) })
      const clean = await cleanVoice(stream) // local noise reduction before recording
      // Prefer AAC in an mp4 container: it is the one format Chrome,
      // Edge and Safari all record and every client plays. Firefox
      // falls back to webm/opus, as before.
      const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t))
      const r = new MediaRecorder(clean.stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined)
      parts = []
      cancelled = false
      r.ondataavailable = (ev) => ev.data.size && parts.push(ev.data)
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        clean.close()
        if (ticker) clearInterval(ticker)
        const blob = new Blob(parts, { type: (r.mimeType || 'audio/webm').split(';')[0] })
        rec = null
        if (!cancelled && blob.size > 0 && recNow - recStart > 600) onVoice(blob)
      }
      r.start(250)
      rec = r
      recStart = recNow = Date.now()
      ticker = setInterval(() => (recNow = Date.now()), 200)
    } catch {
      recError = 'Stillpost can’t use the microphone. Allow it in the browser to record voice notes.'
    }
  }

  function stopVoice(send: boolean) {
    cancelled = !send
    rec?.stop()
  }

  const elapsed = $derived(Math.max(0, Math.floor((recNow - recStart) / 1000)))
</script>

<svelte:window ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); dragging = true } }} ondragleave={(e) => { if (!e.relatedTarget) dragging = false }}
  ondrop={(e) => { dragging = false; if (e.dataTransfer?.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files) } }} />

<div class="wrap">
  {#if dragging}<div class="drop" aria-hidden="true">Drop to attach</div>{/if}
  {#if reply}
    <div class="replying">
      <span class="r-name">Replying to {reply.name}</span>
      <span class="r-text">{reply.text || '(attachment)'}</span>
      {#if onCancelReply}<button type="button" class="x" onclick={onCancelReply} aria-label="Cancel reply">×</button>{/if}
    </div>
  {:else if edit}
    <div class="replying">
      <span class="r-name">Editing letter</span>
      <span class="r-text">{edit.text || '(attachment)'}</span>
      {#if onCancelEdit}<button type="button" class="x" onclick={onCancelEdit} aria-label="Cancel edit">×</button>{/if}
    </div>
  {/if}
  {#if staged.length}
    <ul class="staged" aria-label="Files to send">
      {#each staged as s, i (s.file)}
        <li>
          {#if s.url && s.file.type.startsWith('image/')}
            <img src={s.url} alt="" />
          {:else if s.url}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video src={s.url} muted preload="metadata"></video>
          {:else}
            <span class="doc tabular">{(s.file.name.split('.').pop() ?? '').slice(0, 4).toUpperCase() || 'FILE'}</span>
          {/if}
          <span class="sname">{s.file.name}</span>
          {#if s.compress !== undefined}
            <button type="button" class="compress" class:on={s.compress} onclick={() => toggleCompress(i)} disabled={s.busy} aria-pressed={s.compress} title={s.compress ? 'Sending the smaller copy' : 'Sending the original'}>
              {#if s.busy}
                Shrinking…
              {:else if s.compress && s.compressed}
                <span class="tabular">{formatSize(s.file.size)} → {formatSize(s.compressed.blob.size)}</span>
              {:else}
                Compress
              {/if}
            </button>
          {/if}
          <span class="ssize tabular">{formatSize(s.compress && s.compressed ? s.compressed.blob.size : s.file.size)}</span>
          <button type="button" class="x" onclick={() => unstage(i)} aria-label="Remove {s.file.name}">×</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if recError}<p class="rec-error" role="alert">{recError}</p>{/if}
  <form class="composer" onsubmit={submit}>
    {#if rec}
      <button type="button" class="icon" onclick={() => stopVoice(false)} aria-label="Discard recording">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /></svg>
      </button>
      <div class="recording" role="status"><span class="dot" aria-hidden="true"></span>Recording <span class="tabular">{Math.floor(elapsed / 60)}:{(elapsed % 60).toString().padStart(2, '0')}</span></div>
      <button type="button" class="btn" onclick={() => stopVoice(true)}>Send voice note</button>
    {:else}
      <button type="button" class="icon" onclick={() => picker?.click()} aria-label="Attach files" title="Attach files" {disabled}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 11.5l-7.8 7.8a5 5 0 01-7.1-7.1l8.5-8.5a3.3 3.3 0 014.7 4.7l-8.5 8.5a1.7 1.7 0 01-2.4-2.4l7.8-7.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
      </button>
      <input bind:this={picker} type="file" multiple class="visually-hidden" tabindex="-1" aria-hidden="true" onchange={(e) => { if (e.currentTarget.files) addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
      {#if convId}
        <div class="pack-wrap">
          <button type="button" class="icon" onclick={() => (showPacks = !showPacks)} aria-label="Stickers and emoji" title="Stickers and emoji" aria-expanded={showPacks} {disabled}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M8.5 10h.01M15.5 10h.01M8.5 14.5s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
          </button>
          {#if showPacks}
            <div class="pack-pop" role="dialog" aria-label="Packs">
              {#if !app.vault.packs.length}
                <p class="muted small">No packs yet. Add them under Settings → Sticker packs, or ask a contact to share one.</p>
              {/if}
              {#each app.vault.packs as pack (pack.id)}
                <div class="pack-block">
                  <div class="pack-head">
                    <span class="pack-name">{pack.name}</span>
                    <button type="button" class="btn quiet small-btn" onclick={() => { void sharePackTo(convId, pack.id); showPacks = false }}>Share</button>
                  </div>
                  <div class="pack-grid">
                    {#each pack.items as item (item.name + item.manifest.digest)}
                      {#if item.role === 'sticker'}
                        <button type="button" class="pack-item" title="Send sticker" onclick={() => { void sendSticker(convId, pack.id, item.name); showPacks = false }}>
                          <img src={stickerUrl(item)} alt={item.name} loading="lazy" />
                        </button>
                      {:else}
                        <button type="button" class="pack-item emoji-pick" title="Insert :{item.name}:" onclick={() => insertShortcode(item.name)}>
                          <img src={stickerUrl(item)} alt={item.name} loading="lazy" />
                        </button>
                      {/if}
                    {/each}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
      <label class="visually-hidden" for="draft">Letter</label>
      <textarea id="draft" name="draft" bind:value={draft} onkeydown={onKey} onpaste={onPaste} oninput={onTyping} rows="1" placeholder={staged.length ? 'Add a caption' : placeholder} {disabled}></textarea>
      {#if draft.trim() || staged.length}
        <button class="btn" {disabled}>Send</button>
      {:else}
        <button type="button" class="icon mic" onclick={startVoice} aria-label="Record a voice note" title="Record a voice note" {disabled}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
        </button>
      {/if}
    {/if}
  </form>
</div>

<style>
  .wrap {
    position: relative;
    /* The airmail stripe: the one loud thing in the app. It marks the flap
     * of the envelope being written on. */
    border-top: none;
  }
  .wrap::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 5px;
    background: var(--airmail);
  }
  .drop {
    position: fixed;
    inset: 1rem;
    z-index: 20;
    display: grid;
    place-items: center;
    border: 2px dashed var(--ink);
    border-radius: 18px;
    background: color-mix(in srgb, var(--sheet) 85%, transparent);
    font-size: var(--t-lg);
    font-weight: 650;
    pointer-events: none;
  }
  /* The letter being replied to, above the input. */
  .replying {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin: 0 0.9rem 0.5rem;
    padding: 0.4rem 0.7rem;
    border-left: 3px solid var(--patina);
    border-radius: 6px;
    background: var(--fog);
    min-width: 0;
  }
  .r-name {
    font-size: var(--t-xs);
    font-weight: 650;
    color: var(--patina);
    white-space: nowrap;
  }
  .r-text {
    flex: 1;
    min-width: 0;
    font-size: var(--t-xs);
    color: var(--graphite);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .replying .x {
    border: none;
    background: none;
    font-size: 1.1rem;
    line-height: 1;
    color: var(--graphite);
    cursor: pointer;
    padding: 0.1rem 0.35rem;
    border-radius: 6px;
  }
  .replying .x:hover {
    color: var(--ink);
    background: var(--sheet);
  }
  .staged {
    list-style: none;
    margin: 0;
    padding: 0.75rem 1.25rem 0;
    display: flex;
    gap: 0.6rem;
    overflow-x: auto;
  }
  .staged li {
    position: relative;
    flex: none;
    width: 7.5rem;
    display: grid;
    gap: 0.2rem;
  }
  .staged img,
  .staged video,
  .doc {
    width: 7.5rem;
    height: 5.5rem;
    object-fit: cover;
    border-radius: 10px;
    background: var(--bubble);
  }
  .doc {
    display: grid;
    place-items: center;
    font-weight: 700;
    color: var(--graphite);
  }
  .sname {
    font-size: var(--t-xs);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ssize {
    font-size: var(--t-xs);
    color: var(--graphite);
  }
  .compress {
    border: 1px solid var(--rule);
    border-radius: 999px;
    background: none;
    color: var(--graphite);
    font-size: var(--t-xs);
    padding: 0.1rem 0.5rem;
    cursor: pointer;
    white-space: nowrap;
  }
  .compress.on {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-wash);
  }
  .compress:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .x {
    position: absolute;
    top: 0.25rem;
    right: 0.25rem;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    border: none;
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    cursor: pointer;
    line-height: 1;
  }
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 0.5rem;
    padding: 0.8rem 1.25rem 1rem;
  }
  .icon {
    flex: none;
    width: 2.5rem;
    height: 2.5rem;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: none;
    background: none;
    color: var(--graphite);
    cursor: pointer;
  }
  .icon:hover {
    color: var(--ink);
    background: var(--fog);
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
  .recording {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.5rem;
    padding: 0 0.9rem;
    border-radius: 20px;
    background: var(--wax-wash);
    color: var(--wax);
    font-weight: 600;
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--wax);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
  .rec-error {
    padding: 0.6rem 1.25rem 0;
    font-size: var(--t-sm);
    color: var(--wax);
    font-weight: 600;
  }
</style>
