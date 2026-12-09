<script lang="ts">
  // The recovery phrase, entered one word per box (SPT/1.1 §8.7 / §4.1):
  // 24 boxes, space or Enter advances, a paste of a whole phrase
  // distributes across the boxes from the focused one. Parsing rules
  // match the core: case-insensitive, whitespace-separated.
  let { oninput }: { oninput?: (words: string[]) => void } = $props()

  const N = 24
  let words = $state<string[]>(Array<string>(N).fill(''))
  let inputs: HTMLInputElement[] = $state([])
  let active = $state(0)

  function emit() {
    oninput?.(words.map((w) => w.trim().toLowerCase()).filter((w) => w !== ''))
  }

  function focusAt(i: number) {
    inputs[Math.min(i, N - 1)]?.focus()
  }

  function distribute(text: string, from: number): number {
    const parts = text.trim().toLowerCase().split(/\s+/).filter((w) => w !== '')
    let i = from
    for (const w of parts) {
      if (i >= N) break
      words[i] = w
      i++
    }
    emit()
    return Math.min(i, N - 1)
  }

  function onPaste(e: ClipboardEvent, i: number) {
    const text = e.clipboardData?.getData('text') ?? ''
    if (!/\s/.test(text.trim())) return // a single word: let the input handle it
    e.preventDefault()
    focusAt(distribute(text, i))
  }

  function onKeydown(e: KeyboardEvent, i: number) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      if (words[i].trim() !== '') focusAt(i + 1)
      return
    }
    if (e.key === 'Backspace' && words[i] === '' && i > 0) {
      e.preventDefault()
      focusAt(i - 1)
    }
  }

  function onInput(i: number) {
    const v = words[i]
    if (v.includes(' ')) {
      // A paste handled by the input itself, or two words typed fast.
      focusAt(distribute(v, i))
      return
    }
    // A completed word (any separator typed is gone already) advances on
    // its own only when the next box is empty and this word is plausible
    // — plain typing should just flow.
    emit()
  }
</script>

<div class="boxes" role="group" aria-label="Recovery phrase, one word per box">
  {#each words as w, i (i)}
    <input
      class="box"
      type="text"
      inputmode="text"
      autocomplete="off"
      autocapitalize="none"
      spellcheck="false"
      aria-label="Word {i + 1} of {N}"
      placeholder={String(i + 1)}
      bind:value={words[i]}
      bind:this={inputs[i]}
      class:filled={w.trim() !== ''}
      onpaste={(e) => onPaste(e, i)}
      onkeydown={(e) => onKeydown(e, i)}
      oninput={() => onInput(i)}
      onfocus={() => (active = i)}
    />
  {/each}
</div>

<style>
  .boxes {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 7px;
  }
  .box {
    width: 100%;
    min-width: 0;
    text-align: center;
    font-family: var(--mono);
    font-size: 0.78rem;
    padding: 7px 2px;
    border-radius: 8px;
    border: 1px solid var(--rule, #ccc);
    background: var(--sheet, #fff);
    color: var(--ink, inherit);
    outline: none;
  }
  .box::placeholder {
    color: var(--surface2, #bbb);
    font-size: 0.66rem;
  }
  .box:focus {
    border-color: var(--focus, #7287fd);
    box-shadow: 0 0 0 2px var(--accent-wash, rgb(30 102 245 / 0.1));
  }
  .box.filled {
    border-color: rgb(from var(--patina) r g b / 0.5);
  }
  @media (max-width: 560px) {
    .boxes {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
</style>
