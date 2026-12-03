# Security

## Status

Stillpost and the SPT/1 protocol have **not** had an independent
cryptographic or security review. Treat this client as early software for
evaluation. All cryptographic decisions live in the Rust core
([stillpost/protocol](https://github.com/stillpost/protocol)); this client
embeds it as WebAssembly and adds no cryptography of its own.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **private vulnerability
reporting** on this repository (Security tab → Report a vulnerability).

Include a description, the version or commit, and steps to reproduce. You
will get an acknowledgement within 7 days. We ask for 90 days before
public disclosure and will credit you unless you prefer not to be named.

## What is in scope

- The vault: how keys and conversation history are stored and encrypted at
  rest in the browser, and what survives a cleared storage.
- The service worker: update handling, push wake-ups, and the attachment
  range-request bridge (which must never hold decryption keys or cache
  responses).
- Message rendering: Markdown rendering without raw HTML, remote-image
  refusal, link handling, bidirectional-isolated display names.
- Calls: media handling, device selection, and the boundary between the
  page and the SFrame worker.
- Anything that would let a relay, a contact, or a web page learn content
  the protocol keeps end-to-end encrypted.

## Out of scope

- Compromised endpoints and malicious browsers.
- Side channels against specific hardware.
- The relay's own behaviour — see the
  [relay's security policy](https://github.com/stillpost/relay/blob/main/SECURITY.md).

## Known limits (by design, documented in the specification)

- The vault lives in the browser. Clearing site data deletes the account's
  keys; there is no server-side recovery, by design.
- Push notifications carry no content: they wake the service worker, which
  tells the app to fetch and decrypt.
- The relay sees who talks to whom, when, and message sizes — never
  content, file names, or media keys.
