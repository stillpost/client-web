<script lang="ts">
  import { attachmentUrl, attachmentStreamUrl, fetchAttachment } from './app.svelte'
  import { formatDuration, formatSize, thumbUrl } from './attachments'
  import type { AttachmentRef } from './types'

  let { a, convId, msgId, mine }: { a: AttachmentRef; convId: string; msgId: string; mine: boolean } = $props()

  let url = $state<string | undefined>()
  let playing = $state(false)
  let box = $state<HTMLDialogElement>()
  let audio = $state<HTMLAudioElement>()
  let t = $state(0)
  let dur = $state(0)

  const m = $derived(a.manifest)
  const thumb = $derived(thumbUrl(m))
  const busy = $derived(a.status === 'preparing' || a.status === 'uploading' || a.status === 'downloading')
  const pct = $derived(Math.round((a.progress ?? 0) * 100))
  const ext = $derived(((m.name ?? '').split('.').pop() ?? '').slice(0, 4).toUpperCase() || 'FILE')
  // Box ratio from the manifest, so the bubble doesn't jump on load.
  const ratio = $derived(m.width && m.height ? Math.min(Math.max(m.width / m.height, 0.5), 2) : 4 / 3)
  const busyLabel = $derived(a.status === 'preparing' ? 'Encrypting' : a.status === 'uploading' ? 'Sending' : 'Fetching')

  $effect(() => {
    void a.status
    attachmentUrl(a).then((u) => (url = u))
  })

  async function get() {
    if (a.status === 'remote' || a.status === 'failed') await fetchAttachment(convId, msgId)
  }

  /** Set when the player streams chunk by chunk instead of from a full download. */
  let streamSrc = $state<string | undefined>()

  async function play() {
    // Stream when a service worker is available: playback starts at once and
    // only the chunks being watched are fetched (§14.8). Otherwise download first.
    if (a.kind === 'video' && !streamSrc) streamSrc = await attachmentStreamUrl(a)
    if (streamSrc) {
      playing = true
      return
    }
    if (!url) await get()
    if (a.status === 'ready' || mine) playing = true
  }

  async function toggleAudio() {
    if (!url) {
      await get()
      await new Promise((r) => setTimeout(r, 0))
    }
    if (!audio) return
    if (audio.paused) await audio.play()
    else audio.pause()
  }

</script>

{#snippet ring()}
  <span class="ring" role="progressbar" aria-valuenow={pct} aria-valuemin="0" aria-valuemax="100" aria-label={busyLabel}>
    <svg viewBox="0 0 36 36" width="44" height="44" aria-hidden="true">
      <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="3" />
      <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"
        stroke-dasharray="97.4" stroke-dashoffset={97.4 * (1 - (a.progress ?? 0))} transform="rotate(-90 18 18)" />
    </svg>
    <span class="pct tabular">{pct}%</span>
  </span>
{/snippet}

{#if a.kind === 'image' && m.sticker}
  <!-- Stickers render bare: no chrome, no size pill, a fixed display size. -->
  <button class="sticker" onclick={() => (url ? box?.showModal() : get())} aria-label={url ? `Open ${m.name}` : `Fetch sticker`}>
    {#if url}
      <img src={url} alt={m.name} />
    {:else if thumb}
      <img src={thumb} alt="" class="blur" />
    {:else}
      <span class="veil"><span class="pill">↓</span></span>
    {/if}
    {#if busy}<span class="veil">{@render ring()}</span>{/if}
  </button>
{:else if a.kind === 'image'}
  <button class="media" style:aspect-ratio={ratio} onclick={() => (url ? box?.showModal() : get())} aria-label={url ? `Open ${m.name}` : `Fetch ${m.name}, ${formatSize(m.size)}`}>
    {#if url}
      <img src={url} alt={m.name} />
    {:else if thumb}
      <img src={thumb} alt="" class="blur" />
    {/if}
    {#if busy}
      <span class="veil">{@render ring()}</span>
    {:else if !url}
      <span class="veil"><span class="pill">↓ {formatSize(m.size)}</span></span>
    {/if}
  </button>
{:else if a.kind === 'video'}
  {#if playing && (streamSrc || url)}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video class="video" src={streamSrc ?? url} controls autoplay playsinline style:aspect-ratio={ratio}></video>
  {:else}
    <button class="media" style:aspect-ratio={ratio} onclick={play} aria-label="Play {m.name}">
      {#if thumb}<img src={thumb} alt="" />{/if}
      <span class="veil">
        {#if busy}
          {@render ring()}
        {:else}
          <span class="play" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg></span>
        {/if}
      </span>
      <span class="corner tabular">{formatDuration(m.duration_ms)}{m.duration_ms ? ' · ' : ''}{formatSize(m.size)}</span>
    </button>
  {/if}
{:else if a.kind === 'audio' || a.kind === 'voice'}
  <div class="audio" class:mine>
    <button class="round" onclick={toggleAudio} disabled={busy} aria-label={audio && !audio.paused ? 'Pause' : 'Play'}>
      {#if busy}
        <span class="mini tabular">{pct}%</span>
      {:else if audio && !audio.paused}
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /></svg>
      {:else}
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
      {/if}
    </button>
    <div class="track">
      <input type="range" min="0" max={dur || (m.duration_ms ?? 0) / 1000 || 1} step="0.01" value={t} aria-label="Position"
        oninput={(e) => audio && (audio.currentTime = +e.currentTarget.value)} disabled={!url} />
      <span class="times tabular">
        {a.kind === 'voice' ? 'Voice note' : m.name} · {formatDuration((audio && !audio.paused) || t ? t * 1000 : (m.duration_ms ?? dur * 1000))}
      </span>
    </div>
    {#if url}
      <audio bind:this={audio} src={url} preload="metadata" ontimeupdate={() => (t = audio!.currentTime)} onloadedmetadata={() => (dur = Number.isFinite(audio!.duration) ? audio!.duration : 0)} onended={() => (t = 0)}></audio>
    {/if}
  </div>
{:else}
  <div class="file" class:mine>
    <span class="tile tabular" aria-hidden="true">{ext}</span>
    <span class="file-text">
      <span class="fname">{m.name}</span>
      <span class="fmeta tabular">{busy ? `${busyLabel} · ${pct}%` : formatSize(m.size)}</span>
    </span>
    {#if url}
      <a class="dl-icon" href={url} download={m.name} aria-label="Save {m.name}" title="Save">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </a>
    {:else if !busy}
      <button class="dl-icon" onclick={get} aria-label="Fetch {m.name}, {formatSize(m.size)}" title="Fetch">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /><path d="M12 4v6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.45" /></svg>
      </button>
    {/if}
  </div>
{/if}

{#if a.status === 'failed' && a.error && !mine}
  <p class="err">{a.error} {#if !mine}<button class="linkish" onclick={get}>Try again</button>{/if}</p>
{/if}

<dialog bind:this={box} class="lightbox" onclick={(e) => e.target === box && box?.close()}>
  {#if url}
    <img src={url} alt={m.name} />
    <div class="lb-bar">
      <span>{m.name} · {formatSize(m.size)}</span>
      <span class="lb-actions">
        <a class="btn quiet small" href={url} download={m.name}>Save</a>
        <button class="btn quiet small" onclick={() => box?.close()}>Close</button>
      </span>
    </div>
  {/if}
</dialog>

<style>
  .sticker {
    display: block;
    width: 128px;
    max-width: 40vw;
    padding: 0;
    border: none;
    background: none;
    cursor: zoom-in;
  }
  .sticker img {
    display: block;
    width: 100%;
    height: auto;
  }
  .media {
    position: relative;
    display: block;
    width: min(20rem, 62vw);
    max-height: 22rem;
    padding: 0;
    border: none;
    border-radius: 14px;
    overflow: hidden;
    background: var(--bubble);
    cursor: pointer;
  }
  .media img,
  .video {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .video {
    width: min(26rem, 70vw);
    border-radius: 14px;
    background: #000;
  }
  .blur {
    filter: blur(10px);
    transform: scale(1.08);
  }
  .veil {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgb(0 0 0 / 0.18);
    color: #fff;
  }
  .pill {
    padding: 0.35rem 0.8rem;
    border-radius: 999px;
    background: rgb(0 0 0 / 0.55);
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .play {
    display: grid;
    place-items: center;
    width: 3.4rem;
    height: 3.4rem;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.55);
    padding-left: 3px;
  }
  .corner {
    position: absolute;
    right: 0.5rem;
    bottom: 0.5rem;
    padding: 0.15rem 0.5rem;
    border-radius: 999px;
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    font-size: var(--t-xs);
    font-weight: 600;
  }
  .ring {
    position: relative;
    display: grid;
    place-items: center;
  }
  .ring svg circle:last-child {
    transition: stroke-dashoffset 0.2s;
  }
  .pct {
    position: absolute;
    font-size: 0.625rem;
    font-weight: 700;
  }
  .audio {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    width: min(18rem, 64vw);
    padding: 0.55rem 0.8rem 0.55rem 0.55rem;
    border-radius: 16px;
    background: var(--bubble);
  }
  .audio.mine,
  .file.mine {
    background: var(--ink);
    color: var(--on-ink);
  }
  .round {
    flex: none;
    width: 2.4rem;
    height: 2.4rem;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: none;
    background: currentColor;
    cursor: pointer;
    padding-left: 2px;
  }
  .round svg,
  .round .mini {
    color: var(--sheet);
  }
  .mine .round svg,
  .mine .round .mini {
    color: var(--ink);
  }
  .mini {
    font-size: 0.6rem;
    font-weight: 700;
  }
  .track {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 0.15rem;
  }
  .track input {
    width: 100%;
    accent-color: currentColor;
    height: 1rem;
  }
  .times {
    font-size: var(--t-xs);
    opacity: 0.75;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    width: min(20rem, 66vw);
    padding: 0.6rem 0.7rem;
    border-radius: 16px;
    background: var(--bubble);
  }
  .tile {
    flex: none;
    width: 2.6rem;
    height: 3.1rem;
    display: grid;
    place-items: center;
    border-radius: 6px;
    border: 1.5px solid currentColor;
    font-size: 0.625rem;
    font-weight: 700;
    opacity: 0.85;
  }
  .file-text {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .fname {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fmeta {
    font-size: var(--t-xs);
    opacity: 0.75;
  }
  /* The fetch/save affordance is an icon, not a labelled button: the file
     row is already self-describing. Fetch (hollow arrow) invites; save
     (solid arrow, filled disc) completes. Both are 2.4rem targets. */
  .dl-icon {
    flex: none;
    width: 2.4rem;
    height: 2.4rem;
    display: grid;
    place-items: center;
    border: 1px solid var(--rule-strong);
    border-radius: 999px;
    background: none;
    color: inherit;
    cursor: pointer;
    transition: background 120ms var(--ease), border-color 120ms var(--ease), transform 120ms var(--ease);
  }
  .dl-icon:hover {
    background: var(--accent-wash);
    border-color: var(--accent);
    color: var(--accent);
    transform: translateY(1px);
  }
  a.dl-icon {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  a.dl-icon:hover {
    background: var(--accent);
    color: #fff;
    filter: brightness(1.08);
  }
  .small {
    min-height: 2rem;
    padding: 0 0.8rem;
    font-size: var(--t-sm);
    color: inherit;
    border-color: currentColor;
  }
  .err {
    max-width: 20rem;
    font-size: var(--t-xs);
    color: var(--wax);
    font-weight: 600;
  }
  .linkish {
    border: none;
    background: none;
    padding: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
  .lightbox {
    max-width: 96vw;
    max-height: 96vh;
    padding: 0;
    background: #0b0d18;
    border: none;
    border-radius: 12px;
    overflow: hidden;
  }
  .lightbox img {
    display: block;
    max-width: 96vw;
    max-height: calc(96vh - 3.5rem);
    object-fit: contain;
    margin: 0 auto;
  }
  .lb-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    padding: 0.6rem 0.9rem;
    color: #e4e6ee;
    font-size: var(--t-sm);
  }
  .lb-actions {
    display: flex;
    gap: 0.5rem;
  }
</style>
