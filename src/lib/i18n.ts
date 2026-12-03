// i18n scaffolding (§T4). The app speaks English today; this module gives
// every string a home and a lookup so translations can land locale by
// locale without touching the components that use them.
//
//   import { t } from './i18n'
//   t('settings.blocked.title', 'Blocked')
//
// The key is stable and greppable; the English text lives beside it as
// the fallback, so a missing translation degrades to English rather than
// to a bare key. Locale files under src/lib/locales/ export flat maps of
// key → string; the active locale is chosen once at boot from
// localStorage('sp-locale'), falling back to the browser's language when
// a matching locale exists.

import { en } from './locales/en'

export type Locale = { code: string; name: string }

/** Locales with at least partial coverage. English first, always. */
export const LOCALES: Locale[] = [{ code: 'en', name: 'English' }]

const bundles: Record<string, Record<string, string>> = { en }

let active = 'en'

/** Chooses the active locale: the saved preference if we ship it, else
 * the browser language's prefix if we ship that, else English. */
export function initLocale(): string {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('sp-locale') : null
  const browser = typeof navigator !== 'undefined' ? navigator.language.slice(0, 2) : 'en'
  active = saved && bundles[saved] ? saved : bundles[browser] ? browser : 'en'
  if (typeof document !== 'undefined') document.documentElement.lang = active
  return active
}

export function locale(): string {
  return active
}

export function setLocale(code: string) {
  if (!bundles[code]) return
  active = code
  try { localStorage.setItem('sp-locale', code) } catch { /* private mode */ }
  if (typeof document !== 'undefined') document.documentElement.lang = code
}

/** The one lookup. `text` is the English string: both the fallback and
 * the documentation of what the key means. `{name}`-style placeholders
 * are filled from `vars`. */
export function t(key: string, text: string, vars?: Record<string, string | number>): string {
  const s = bundles[active]?.[key] ?? bundles.en[key] ?? text
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`))
}
