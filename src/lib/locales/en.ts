// English strings. The fallback bundle: every key resolves here before a
// component ever shows a bare key. Strings migrate into this file as
// components touch them - not in one big bang.
export const en: Record<string, string> = {
  // Seeded with the strings the scaffolding's first consumers need; the
  // map grows as call sites adopt t().
  'relay.directory.label': 'Or start on a public relay',
  'relay.directory.note': 'These are run by others. Whichever you pick, its fingerprint is shown before you trust it.',
}
