import { svelte } from '@sveltejs/vite-plugin-svelte'
import { readFileSync, writeFileSync } from 'node:fs'
import { defineConfig } from 'vite'

// The service worker is served verbatim from public/, so it can't import the
// app's version. The build stamps it in: the worker compares the freshest
// changelog against the release it ships with to word its wake-up honestly.
const APP_VERSION = readFileSync('src/lib/version.ts', 'utf8').match(/APP_VERSION = '([^']+)'/)?.[1] ?? ''

const stampSwVersion = () => ({
  name: 'stamp-sw-version',
  closeBundle() {
    const p = 'dist/sw.js'
    try {
      writeFileSync(p, readFileSync(p, 'utf8').replace(/__APP_VERSION__/g, APP_VERSION))
    } catch {
      /* dev server without a dist: nothing to stamp */
    }
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte(), stampSwVersion()],
})
