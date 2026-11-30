// Rendering safety and behaviour for letters. Run: node test/markdown.test.ts
import assert from 'node:assert/strict'
import { plainPreview, renderMarkdown } from '../src/lib/markdown.ts'

const hostile = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[click](javascript:alert(1))',
  '[click](JaVaScRiPt:alert(1))',
  '[x](data:text/html;base64,PHNjcmlwdD4=)',
  '<javascript:alert(1)>',
  '![pixel](https://tracker.example/p.png)',
  '```js"><script>alert(1)</script>\nlet a = 1\n```',
  '```\n</code></pre><script>alert(1)</script>\n```',
  '<a href="https://ok.example" onclick="alert(1)">x</a>',
  '<svg onload=alert(1)>',
  '[a](https://ok.example "title\\" onmouseover=\\"alert(1)")',
]
for (const src of hostile) {
  const html = renderMarkdown(src)
  assert.ok(!/<script/i.test(html), `script tag from ${src}: ${html}`)
  assert.ok(!/<(img|svg|iframe|object|embed)\b/i.test(html), `active element from ${src}: ${html}`)
  // Handler attributes only matter inside real tags (escaped text is inert).
  assert.ok(!/<[a-z][^>]*\son\w+\s*=/i.test(html), `event handler from ${src}: ${html}`)
  assert.ok(!/href="(javascript|data|vbscript):/i.test(html), `dangerous href from ${src}: ${html}`)
}

// Images never load: the reference stays visible as text.
assert.match(renderMarkdown('![pixel](https://tracker.example/p.png)'), /pixel/)
assert.ok(!renderMarkdown('![pixel](https://tracker.example/p.png)').includes('src='))

// Links are explicit, open safely, and show their destination.
const link = renderMarkdown('see https://example.org/docs and [the spec](https://example.org/spec)')
assert.match(link, /<a href="https:\/\/example\.org\/docs" target="_blank" rel="noopener noreferrer nofollow" title="https:\/\/example\.org\/docs">/)
assert.match(link, /title="https:\/\/example\.org\/spec"/)
assert.ok(!renderMarkdown('mail me at example.org').includes('<a'), 'bare domains are not linkified')

// Formatting, line breaks, and highlighted code.
const rich = renderMarkdown('**bold** _it_ `code`\nnext line\n\n- one\n- two\n\n```rust\nfn main() { let x = 42; }\n```')
assert.match(rich, /<strong>bold<\/strong>/)
assert.match(rich, /<em>it<\/em>/)
assert.match(rich, /<br>/)
assert.match(rich, /<li>one<\/li>/)
assert.match(rich, /<figcaption><span>Rust<\/span>/)
assert.match(rich, /<span class="hljs-keyword">fn<\/span>/)
assert.match(rich, /<span class="hljs-number">42<\/span>/)

assert.equal(plainPreview('**Hello** _there_, see [docs](https://x.y)\n```py\nprint(1)\n```'), 'Hello there, see docs print(1)')
assert.equal(plainPreview('call `chunks_for` and ICE_SERVERS, *not* snake_case'), 'call chunks_for and ICE_SERVERS, not snake_case')
assert.equal(plainPreview('| Op | Code |\n|---|---|\n| SUBSCRIBE | 11 |'), 'Op Code SUBSCRIBE 11')
console.log(`markdown: ${hostile.length} hostile inputs neutralised; links, formatting and highlighting behave`)
