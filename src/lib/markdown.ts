// Client-side Markdown and code highlighting for letters. Letters stay plain
// text on the wire; this is presentation only.
//
// Safety rules, because rendered output goes into the DOM:
// - raw HTML is never interpreted (markdown-it `html: false` escapes it);
// - no images: an image reference would fetch a remote resource (a tracking
//   pixel), so it renders as a plain link instead;
// - links only for http(s) and mailto, opened in a new context without a
//   referrer, and only when clicked.
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import markdown from 'highlight.js/lib/languages/markdown'
import php from 'highlight.js/lib/languages/php'
import plaintext from 'highlight.js/lib/languages/plaintext'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import shell from 'highlight.js/lib/languages/shell'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

const languages = { bash, c, cpp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, markdown, php, plaintext, python, ruby, rust, shell, sql, swift, typescript, xml, yaml }
for (const [name, lang] of Object.entries(languages)) hljs.registerLanguage(name, lang)
hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' })
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' })
hljs.registerAliases(['py'], { languageName: 'python' })
hljs.registerAliases(['rs'], { languageName: 'rust' })
hljs.registerAliases(['sh', 'zsh', 'console'], { languageName: 'bash' })
hljs.registerAliases(['html', 'svg'], { languageName: 'xml' })
hljs.registerAliases(['yml'], { languageName: 'yaml' })
hljs.registerAliases(['toml'], { languageName: 'ini' })
hljs.registerAliases(['md'], { languageName: 'markdown' })
hljs.registerAliases(['golang'], { languageName: 'go' })
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' })

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function highlight(code: string, lang: string): { html: string; label: string } {
  const name = lang.trim().toLowerCase().split(/\s+/)[0]
  if (name && hljs.getLanguage(name)) {
    return { html: hljs.highlight(code, { language: name, ignoreIllegals: true }).value, label: hljs.getLanguage(name)!.name ?? name }
  }
  // Unlabelled block: guess only when there is enough to go on.
  if (!name && code.length >= 24 && code.length < 20000) {
    const auto = hljs.highlightAuto(code)
    if (auto.language && auto.relevance >= 5) return { html: auto.value, label: hljs.getLanguage(auto.language)?.name ?? auto.language }
  }
  return { html: escape(code), label: name || 'Code' }
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false })
md.disable(['image'])
md.validateLink = (url: string) => /^(https?:|mailto:)/i.test(url.trim())
// Bare domains like "example.org" stay text; only explicit links become links.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const t = tokens[idx]
  const href = t.attrGet('href') ?? ''
  t.attrSet('target', '_blank')
  t.attrSet('rel', 'noopener noreferrer nofollow')
  t.attrSet('title', href) // the real destination is always visible on hover
  return self.renderToken(tokens, idx, options)
}

md.renderer.rules.fence = (tokens, idx) => {
  const t = tokens[idx]
  const { html, label } = highlight(t.content.replace(/\n$/, ''), t.info)
  return `<figure class="code"><figcaption><span>${escape(label)}</span><button type="button" class="copy-code" data-copy aria-label="Copy code">Copy</button></figcaption><pre><code class="hljs">${html}</code></pre></figure>`
}
md.renderer.rules.code_block = md.renderer.rules.fence

// Inline pack emoji: `:name:` becomes an <img> from the user's own installed
// packs, resolved to a local object URL. A core rule (not a text replace on
// the output) so code spans and fences are never touched; only plain text
// tokens are split. The name grammar is deliberately narrow, and the src is
// always a URL this device minted from a verified pack item, so the raw
// html_inline token carries nothing attacker-controlled.
//
// The emoji source is injected (setEmojiSource) rather than imported, so
// this module stays free of app state and testable in plain bun test.
const SHORTCODE = /:([a-z0-9_+-]{2,32}):/g
let emojiResolve: ((name: string) => string | undefined) | null = null
let emojiRev: () => number = () => 0

/** Wires the pack emoji resolver and its revision counter. Called once by
 * the packs module at startup. */
export function setEmojiSource(resolve: (name: string) => string | undefined, rev: () => number) {
  emojiResolve = resolve
  emojiRev = rev
}

md.core.ruler.push('stillpost_emoji', (state) => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const kids = block.children
    for (let j = 0; j < kids.length; j++) {
      const t = kids[j]
      if (t.type !== 'text') continue
      SHORTCODE.lastIndex = 0
      if (!SHORTCODE.test(t.content)) continue
      SHORTCODE.lastIndex = 0
      const parts = t.content.split(/(:[a-z0-9_+-]{2,32}:)/)
      const out = []
      for (const part of parts) {
        const m = /^:([a-z0-9_+-]{2,32}):$/.exec(part)
        const url = m && emojiResolve ? emojiResolve(m[1]) : undefined
        if (url) {
          const tok = new state.Token('html_inline', '', 0)
          tok.content = `<img class="emoji" src="${url}" alt="${part}" title="${part}">`
          out.push(tok)
        } else if (part === t.content) {
          out.push(t)
        } else {
          const tok = new state.Token('text', '', 0)
          tok.content = part
          out.push(tok)
        }
      }
      kids.splice(j, 1, ...out)
      j += out.length - 1
    }
  }
})

const cache = new Map<string, string>()
let cacheRev = -1

/** Markdown → safe HTML for a letter (memoised; invalidated when pack emoji
 * finish loading, since a letter's shortcode may resolve late). */
export function renderMarkdown(text: string): string {
  const rev = emojiRev()
  if (cacheRev !== rev) {
    cache.clear()
    cacheRev = rev
  }
  let out = cache.get(text)
  if (out === undefined) {
    out = md.render(text)
    if (cache.size > 2000) cache.clear()
    cache.set(text, out)
  }
  return out
}

/** One-line plain-text preview (conversation list). */
export function plainPreview(text: string): string {
  return text
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => code.split('\n')[0])
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, '') // table separator rows
    .replace(/\s*\|\s*/g, ' ') // table cells
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    // Emphasis markers only at word edges, so snake_case and A_B survive.
    .replace(/(^|[\s(])(\*\*|__|~~|\*|_)(?=\S)([\s\S]*?\S)\2(?=[\s).,!?:;]|$)/g, '$1$3')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Delegated click handler for code-block copy buttons. */
export async function onMarkdownClick(e: MouseEvent) {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]')
  if (!btn) return
  const code = btn.closest('figure')?.querySelector('code')?.textContent ?? ''
  try {
    await navigator.clipboard.writeText(code)
    btn.textContent = 'Copied'
    setTimeout(() => (btn.textContent = 'Copy'), 1400)
  } catch {
    btn.textContent = 'Copy failed'
  }
}
