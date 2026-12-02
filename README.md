# Stillpost Web Client

The Stillpost browser client: end-to-end encrypted letters, attachments,
voice notes, groups, and calls, running entirely in the browser. The Svelte
app holds the keys and the vault; the [relay](https://github.com/stillpost/relay)
only ever sees ciphertext. The cryptography lives in the
[protocol core](https://github.com/stillpost/protocol), compiled to
WebAssembly and loaded from `src/wasm/`.

## Layout

- `src/lib/` — the app: vault and sync, calls, attachments, the interface.
- `src/wasm/` — the compiled protocol core (generated; rebuild with
  `scripts/build-wasm.sh`).
- `public/` — service worker, manifest, changelog.
- `test/` — unit tests for the SFrame codec and markdown rendering.
- `deploy/` — container build and nginx config for self-hosting.

## Develop

Requires [bun](https://bun.sh) (or npm), and for a fresh protocol build
Rust with the `wasm32-unknown-unknown` target plus `wasm-bindgen-cli`:

```sh
bun install
bun run dev          # http://localhost:5173
```

The WASM in `src/wasm/` is committed, so a checkout builds as-is. To
rebuild it from a protocol checkout sitting beside this one:

```sh
scripts/build-wasm.sh
```

## Test and ship

```sh
bun run test         # SFrame vectors and markdown checks
bun run build        # production bundle in dist/
npx svelte-check --tsconfig ./tsconfig.app.json
```

Deploy the `dist/` folder to any static host; the service worker and
manifest make it installable as a PWA. `deploy/` has the container build
for self-hosting behind nginx.

## Licence

Apache License 2.0. See `LICENSE` and `NOTICE`.
