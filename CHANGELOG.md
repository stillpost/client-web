# Changelog

## Unreleased

- SPT/1.1 groundwork (the Boletus continuation):
  - State-version ladder: a vault written by a newer minor is refused
    loudly; an older one migrates silently.
  - SPT-012 backup: export as an encrypted `.spbc` container under a
    passphrase; restore with merge or replace; the 24-word recovery
    phrase is derived from the root seed on demand, shown once, and
    never stored. Replaces the PBKDF2 export format (audit #17).
  - About pane: relay-services citation line.
- Security headers via `vercel.json`; group-member control-character
  and bidi validation.

## 0.2.1

- Audio routing in calls: pick the sound output and the microphone,
  WhatsApp-style.
- Accounts survive a wiped relay: the client probes its own handle and
  re-registers with the keys it holds.
- Self-chat ("You"), replies with quote blocks, context menus on messages
  and conversations.
- One letter, one ID across devices: no more duplicates on the second
  device.
- Changelog-driven update prompt; stale bundle pruning.
