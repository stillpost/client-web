// Local voice cleanup for calls and voice notes. Everything here runs on
// this device before encryption; nothing about the audio leaves it.
//
//   mic → browser DSP (echo cancellation, noise suppression, gain control)
//       → high-pass filter (removes rumble below 85 Hz)
//       → adaptive noise gate (AudioWorklet)
//       → encoder
import gateUrl from './voice.worklet.ts?worker&url'

export interface CleanVoice {
  stream: MediaStream
  setEnabled(on: boolean): void
  close(): void
}

export const browserDsp = (on: boolean): MediaTrackConstraints => ({
  echoCancellation: true, // always on: without it, the far side hears itself
  noiseSuppression: on,
  autoGainControl: on,
})

/** Wraps a microphone stream with the local cleanup chain. Falls back to the
 * untouched stream if Web Audio is unavailable. */
export async function cleanVoice(raw: MediaStream): Promise<CleanVoice> {
  const track = raw.getAudioTracks()[0]
  if (!track || typeof AudioWorkletNode === 'undefined') {
    return { stream: raw, setEnabled: () => {}, close: () => {} }
  }
  const ctx = new AudioContext({ latencyHint: 'interactive' })
  await ctx.audioWorklet.addModule(gateUrl)
  const src = ctx.createMediaStreamSource(new MediaStream([track]))
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 85
  hp.Q.value = 0.7
  const gate = new AudioWorkletNode(ctx, 'stillpost-noise-gate')
  const dst = ctx.createMediaStreamDestination()
  src.connect(hp).connect(gate).connect(dst)
  const out = new MediaStream([...dst.stream.getAudioTracks(), ...raw.getVideoTracks()])
  return {
    stream: out,
    setEnabled(on) {
      gate.port.postMessage({ enabled: on })
      hp.frequency.value = on ? 85 : 10
      void track.applyConstraints(browserDsp(on)).catch(() => {})
    },
    close() {
      void ctx.close()
    },
  }
}
