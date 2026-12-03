# Contributing to the Stillpost web client

The web client is a Svelte 5 + TypeScript single-page app that embeds the
Rust protocol core as WebAssembly. It is the reference client for SPT/1.

## Ground rules

- **The core owns the protocol.** Any decision about sealing, parsing,
  verification, or key handling belongs in
  [stillpost/protocol](https://github.com/stillpost/protocol), not in the
  UI layer. The client calls the core's JSON API; it never re-implements
  wire rules.
- **The strict CSP is a feature.** `index.html` ships a Content Security
  Policy with no third-party code, no analytics, no remote scripts. Do not
  loosen it, do not add a dependency that loads code from another origin,
  and do not fetch any network resource a profile or message names without
  an explicit user action.
- **Backwards compatibility is a hard rule.** New message kinds must be
  additive: an older client that receives one must ignore it gracefully,
  never crash and never render garbage. New vault fields get defaults and
  a migration, never a destructive rewrite.

## Developing

```sh
bun install
bun run dev        # vite dev server
bun run check      # svelte-check
bun test           # SFrame RFC vectors, Markdown safety
bun run build
```

The core's WebAssembly bundle is rebuilt with
`scripts/build-wasm.sh` from the protocol repository and committed under
`src/wasm/`.

## Pull requests

1. Fork, branch, make the change.
2. `bun run check` and `bun test` must pass, and `bun run build` must
   succeed.
3. Keep pull requests atomic: one behavioural change per PR.

## Reporting vulnerabilities

Do not open a public issue. Use GitHub's private vulnerability reporting
on this repository (Security tab → Report a vulnerability). See SECURITY.md.
