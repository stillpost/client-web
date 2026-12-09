# Changelog

## Unreleased

- SPT/1.1 §10 metadata padding rides in the core: letters and attachment
  last chunks land on the published bucket ladder on send; received
  chunks are stripped before reassembly. No user-visible change.
- §9 Primary relay (`SPECIFICATION-1.1.md`) — reading and honouring the
  contact's designated relay; spec drafted, implementation pending.

## 0.4.0 — 2026-12-09

SPT/1.1 §8 Note-to-Self sync.

- Note-to-Self sync: the account's container syncs to the relay's
  one-slot store (debounced, at most one write a minute); a fresh
  install recovers the whole account from the 24-word recovery phrase
  plus the relay address.
- Recovery phrase entry as 24 separate boxes (paste distributes the
  words one per box).
- Capability badges show client use as check/cross icon chips instead
  of prose.

## 0.3.0 — 2026-12-08

SPT/1.1 Slices 0–2.

- State-version ladder: a vault written by a newer minor is refused
  loudly; an older one migrates silently.
- SPT-012 backup: export as an encrypted `.spbc` container under a
  passphrase; restore with merge or replace; the 24-word recovery
  phrase is derived from the root seed on demand, shown once, and
  never stored. Replaces the PBKDF2 export format (audit #17).
- Device management: list devices, revoke with queue-drop disclosure,
  manifest refresh with cadence, last-resort disclosure.
- Protocol badges in registry terms in relay-add, the relay pane and
  About; the About pane cites client facts only, relay facts live in
  the relay panes.
- The public relay directory points at stillpost.dev.
- Security headers via `vercel.json`; group-member control-character
  and bidi validation; automatic Vercel deploys on green main.

## 0.2.1 — 2026-12-03

- Audio routing in calls: pick the sound output and the microphone,
  WhatsApp-style.
- Accounts survive a wiped relay: the client probes its own handle and
  re-registers with the keys it holds.
- Self-chat ("You"), replies with quote blocks, context menus on messages
  and conversations.
- One letter, one ID across devices: no more duplicates on the second
  device.
- Changelog-driven update prompt; stale bundle pruning.

## 0.2.0

The full-featured web client at first release.

- Post-quantum encrypted letters with attachments and voice notes
- One-to-one and group calls (mesh of up to 8) in the browser
- Chosen handles, profiles, groups (sender keys), sticker packs
- Device pairing and mirroring; safety-code verification

## 0.1.0

The first web client: Svelte over the WASM core — chosen handles,
sender-bundle fetch, letters end to end.
