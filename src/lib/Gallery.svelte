<script lang="ts">
  // Media gallery: every attachment this conversation has carried, newest
  // first, as a grid of thumbnails. Tapping a tile fetches the ciphertext
  // (if it is not already local) and opens it full size; Save hands the
  // object URL to the browser's own download flow, exactly like the
  // in-conversation attachment card does.
  import type { Conversation } from './types'
  import { attachmentUrl, fetchAttachment } from './app.svelte'
  import { formatSize, thumbUrl } from './attachments'

  let { conv }: { conv: Conversation } = $props()

  let box = $state<HTMLDialogElement>()
  let selected = $state<string>()
  let url = $state<string>()
  let busy = $state(false)

  const items = $derived(
    [...conv.messages].filter((m) => m.attachment && !m.retracted).reverse()
  )
  const sel = $derived(items.find((m) => m.id === selected))
  const m = $derived(sel?.attachment?.manifest)
  const isImage = $derived(!!m?.media_type?.startsWith('image/') || m?.kind === 'image')
  const isVideo = $derived(!!m?.media_type?.startsWith('video/') || m?.kind === 'video')
  const isAudio = $derived(!!m?.media_type?.startsWith('audio/') || m?.kind === 'audio')

  function show() {
    selected = undefined
    url = undefined
    box?.showModal()
  }

  async function pick(id: string) {
    selected = id
    url = undefined
    const a = items.find((x) => x.id === id)?.attachment
    if (!a) return
    busy = true
    try {
      if (a.status === 'remote' || a.status === 'failed') await fetchAttachment(conv.id, id)
      url = await attachmentUrl(a)
    } finally {
      busy = false
    }
  }

  function close() {
    box?.close()
  }
</script>

<button class="icon-btn" onclick={show} disabled={items.length === 0} aria-label="Media gallery" title="Media gallery">
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" /><circle cx="9" cy="10" r="1.8" fill="currentColor" /><path d="M4.5 17.5l4.7-4.2 3.2 2.9 3.4-3.4 3.7 4.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
</button>

<dialog bind:this={box} class="gallery" onclick={(e) => { if (e.target === e.currentTarget) close() }}>
  {#if !selected}
    {#if items.length === 0}
      <p class="muted">No attachments yet.</p>
    {:else}
      <ul class="gallery-grid">
        {#each items as msg (msg.id)}
          {@const a = msg.attachment!}
          {@const t = thumbUrl(a.manifest)}
          <li>
            <button onclick={() => pick(msg.id)} aria-label={a.manifest.name}>
              {#if t}
                <img src={t} alt={a.manifest.name} loading="lazy" />
              {:else if a.manifest.media_type?.startsWith('audio/') || a.manifest.kind === 'audio'}
                <span class="ph" aria-hidden="true">♪</span>
              {:else}
                <span class="ph" aria-hidden="true">📄</span>
              {/if}
              <span class="cap"><bdi>{a.manifest.name}</bdi><span class="muted small tabular">{formatSize(a.manifest.size)}</span></span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if sel}
    <div class="lightbox">
      <header>
        <bdi>{m?.name}</bdi>
        <span class="muted small tabular">{m ? formatSize(m.size) : ''}</span>
        <button class="icon-btn" onclick={close} aria-label="Close gallery">✕</button>
      </header>
      {#if busy && !url}
        <p class="muted">Fetching…</p>
      {:else if url && isVideo}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={url} controls autoplay playsinline></video>
      {:else if url && isAudio}
        <audio src={url} controls autoplay></audio>
      {:else if url && isImage}
        <img src={url} alt={m?.name ?? ''} />
      {:else if url}
        <p class="file-line"><bdi>{m?.name}</bdi></p>
      {:else}
        <p class="muted">Not available.</p>
      {/if}
      <div class="row">
        {#if url}<a class="btn quiet" href={url} download={m?.name}>Save</a>{/if}
        <button class="btn quiet" onclick={() => (selected = undefined)}>Back to grid</button>
      </div>
    </div>
  {/if}
</dialog>

<style>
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
    background: var(--patina-wash);
  }
  .icon-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
</style>
