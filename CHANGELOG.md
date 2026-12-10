# Changelog

## Unreleased

- No changes yet.

## 0.4.1 — 2026-12-10

Stillcode scanning and read state that follows you, plus the Stillpost Protocol 1.1 slices for last-resort delivery, DNS discovery, padding, the primary relay and capability badges.

- Scanner: focuses at the centre when you press Start, then refocuses on a
  found ring; locates the ring, crops and upscales, averages frames, zooms
  where the camera allows it, shows read progress as a percentage with a
  growing green border, and accepts once the code is legible.
- Read state follows you: read positions travel with the history to a new
  device and converge while devices are online, so adding a device no
  longer shows every conversation as unread.
- Show QR works again (the SVG needed an explicit width); Stillcode and the
  QR sit on a light card on dark themes.
- The app version is 0.4.1 and the in-app "what's new" lists it.

- Favicon follows the light/dark scheme on mobile too: PNG favicons per scheme (for browsers that ignore the SVG's media query) and a monochrome icon for Android's themed app icons.

- Dark (Mocha) Open Graph image; PWA manifest colours follow the new logo.

- New logo, wordmark, icons (favicon, PWA, maskable, touch icon) and Open
  Graph image, all from `protocol/assets/logo`.
- Stillcode: addresses, device-pairing links and safety codes are shown as
  a Stillcode by default, with "Show QR instead" (and a QR when the text is
  too long). The camera scanners read both. Identity postmarks are now Seal
  Code chips of the account's fingerprint. Safety-code scanning uses the
  shared scanner (works without `BarcodeDetector`).

- Capability 1 shows as `ACCOUNT_SYNC` (was `NOTE_TO_SELF_SYNC`): the relay
  slot holds the account's encrypted container, not just your own letters.

- §7 last-resort delivery: every device publishes one flagged prekey
  (24 h validity, rotated at half-life, rotated-out keys retained for the
  letters' window), never consumes it on open, and shows the receiver-side
  reduced-secrecy notice from its own prekey. Maintenance runs only
  against relays advertising capability 2.
- Fixes: manifest refresh/revocation threw (`MANIFEST_VALIDITY` was
  undefined); descriptor refresh never ran (wrong shape); sticker packs
  used an unimported `identity`; the manifest is refreshed before the
  first fetch so a lapsed account recovers (§6.3); §13 reverse-only DNS
  records are refused without the forward record.
- Relay pane shows the SPT/1.1 badge group again: a stored descriptor
  from before the capability framework heals on the next sync (its
  timestamp could not be trusted), and opening the pane asks for a fresh
  descriptor, so the advertised capabilities appear without a reload.

- §9 Primary relay: contacts' designated-relay hint is read, verified,
  and honoured; the descriptor refreshes every 6 hours and a changed
  identity refuses the relay outright.
- §10 Metadata padding rides in the core: letters and attachment last
  chunks land on the published bucket ladder on send; received chunks
  are stripped before reassembly. No user-visible change.
- §12 Relay services: the storage row (quota probe with graceful
  fallback), stream resume tokens across reconnects, and
  rate-limit backoff capped at 5 minutes.
- §2.4 Capability badges as version groups: what the relay advertises
  (SPT/1, SPT/1.1 with its capabilities, click to expand) against what
  this client uses, registry terms only.
- §13 DNS discovery: `_spt1.` TXT records route an identity host to its
  endpoint and are re-verified against the descriptor; DoH resolvers
  race with a timeout so lookup failure is always the plain 1.0
  fallback.
- Fix: the badge group button crashed rendering (`class:wire` with no
  binding), freezing any pane that showed badges on stale content.
- Fix: the app version stamped 0.2.7 through the Boletus slices; it is
  0.4.0 and follows the release ladder again.

## 0.4.0 — 2026-12-09

SPT/1.1 §8 Note-to-Self sync.

- Device management: list your devices, revoke one (with a disclosure of what the relay
  drops from its queue), refresh the device manifest on a cadence, and a last-resort
  delivery disclosure.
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
