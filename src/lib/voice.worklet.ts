// Local noise gate (runs in the AudioWorklet thread, on this device only).
//
// Noise floor by minimum statistics: the lowest short-term level over the
// last 2.4 s, kept as twelve 0.2 s sub-window minima. It follows a changed
// background within ~2 s and ignores speech, which always dips between
// syllables inside that window. Sound that stays near the floor is lowered
// by 22 dB (not muted, so the line never sounds dead); anything clearly
// above it passes. A short hold and smoothed attack/release keep word
// onsets and tails intact.

declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

const SUB = 0.2 // seconds per sub-window
const SUBS = 12 // 2.4 s of history
const BIAS = 1.6 // a minimum underestimates the mean noise level
const OPEN = 2.5 // open when this far above the (bias-corrected) floor
const CLOSED_GAIN = 0.08 // −22 dB
const HOLD = 0.18

class NoiseGate extends AudioWorkletProcessor {
  private minima: number[] = []
  private subMin = Infinity
  private subElapsed = 0
  private gain = 1
  private hold = 0
  private enabled = true

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      if (typeof e.data?.enabled === 'boolean') this.enabled = e.data.enabled
    }
  }

  private floor(): number {
    let m = this.subMin
    for (const x of this.minima) m = Math.min(m, x)
    return Number.isFinite(m) ? Math.max(m, 1e-5) * BIAS : 1e-5
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]
    const output = outputs[0]
    if (!input || input.length === 0) return true
    const ch = input[0]
    let sum = 0
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i]
    const rms = Math.sqrt(sum / ch.length)
    const block = ch.length / sampleRate

    // Digital silence (no signal at all) says nothing about the room.
    if (rms > 1e-6) this.subMin = Math.min(this.subMin, rms)
    this.subElapsed += block
    if (this.subElapsed >= SUB) {
      if (Number.isFinite(this.subMin)) this.minima.push(this.subMin)
      if (this.minima.length > SUBS) this.minima.shift()
      this.subMin = Infinity
      this.subElapsed = 0
    }

    const floor = this.floor()
    const open = rms > floor * OPEN
    this.hold = open ? HOLD : Math.max(0, this.hold - block)
    const target = !this.enabled || open || this.hold > 0 ? 1 : CLOSED_GAIN
    const tau = target > this.gain ? 0.005 : 0.12 // fast attack, slow release
    const k = 1 - Math.exp(-block / tau)
    const start = this.gain
    const end = start + (target - start) * k
    for (let c = 0; c < output.length; c++) {
      const src = input[c] ?? ch
      const dst = output[c]
      for (let i = 0; i < dst.length; i++) dst[i] = src[i] * (start + ((end - start) * i) / dst.length)
    }
    this.gain = end
    return true
  }
}

registerProcessor('stillpost-noise-gate', NoiseGate)
