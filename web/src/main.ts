import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { registerStreamWorker } from './lib/stream'
import { watchUpdates } from './lib/update.svelte'

const app = mount(App, {
  target: document.getElementById('app')!,
})

void registerStreamWorker()
void watchUpdates()

export default app
