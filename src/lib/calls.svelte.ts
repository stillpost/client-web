// One-to-one calls (specification §16): signalling in CALL_SIGNAL envelopes,
// media over WebRTC, every frame end-to-end encrypted with SFrame in a
// worker. The call secret lives only in memory for the call's lifetime.
import { app, callSupport, contactAddress, contactName, onCallSignal, relayById, type FetchItem } from './app.svelte'
import { core, now, Op } from './core'
import { control, RelayError } from './relay'
import type { Relay } from './types'
import { browserDsp, cleanVoice, type CleanVoice } from './voice'

const OFFER = 1, ANSWER = 2, HANGUP = 3, DECLINE = 4, BUSY = 5
const SIGNAL_TTL = 60
const RING_TIMEOUT_MS = 45_000
const ICE_GATHER_MS = 2500
const CALLER_KID = 1
const CALLEE_KID = 2

/** STUN/TURN from the relay itself (§16.7): no third party learns who
 * calls whom, and a TURN relay sees only SFrame ciphertext inside
 * DTLS-SRTP. Relays without the service give an empty list. */
async function relayIce(relay: Relay): Promise<RTCIceServer[]> {
  try {
    const out = await control<{ servers: { urls: string[]; username: string | null; credential: string | null }[] }>(
      await callSupport.identity(), relay.info, relay.url, Op.iceServers, {},
    )
    return out.servers.map((s) => ({ urls: s.urls, ...(s.username ? { username: s.username, credential: s.credential ?? '' } : {}) }))
  } catch {
    return []
  }
}

export type CallStatus = 'calling' | 'ringing' | 'connecting' | 'active' | 'ended'

export interface Call {
  id: string
  relayId: string
  contactId: string
  direction: 'out' | 'in'
  video: boolean
  status: CallStatus
  startedAt?: number
  endedReason?: string
  muted: boolean
  cameraOff: boolean
  /** Local voice cleanup (high-pass + noise gate + browser DSP). */
  noiseReduction: boolean
  e2ee: { encrypted: number; decrypted: number; failed: number }
  /** Which peer device(s) we are talking to. */
  peerDevices: string[]
  local?: MediaStream
  remote?: MediaStream
}

export const calls = $state({ current: null as Call | null })

// Non-reactive, secret-bearing state.
let secret: string | null = null
let pc: RTCPeerConnection | null = null
let worker: Worker | null = null
let ringTimer: ReturnType<typeof setTimeout> | null = null
let statsTimer: ReturnType<typeof setInterval> | null = null
let pendingOffer: { sdp: string; device: string } | null = null
let ringtone: { stop: () => void } | null = null
let voice: CleanVoice | null = null
let rawMedia: MediaStream | null = null

const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))

/** Which encoded-transform API to use. Chromium exposes both, but in
 * testing its RTCRtpScriptTransform never delivered received frames, so
 * createEncodedStreams is preferred wherever it exists; Safari and Firefox
 * use the standard RTCRtpScriptTransform. Either way every frame passes
 * through the SFrame worker. */
function useScriptTransform(): boolean {
  if ('createEncodedStreams' in RTCRtpSender.prototype) return false
  return 'RTCRtpScriptTransform' in window
}

function supported(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && ('RTCRtpScriptTransform' in window || 'createEncodedStreams' in RTCRtpSender.prototype)
}

async function send(relay: Relay, accountId: string, device: string, signal: Record<string, unknown>, prekey?: string) {
  const id = await callSupport.identity()
  const sealed = await core<{ envelope: string }>('seal_call', {
    identity: id,
    to: { account_id: accountId, device_id: device, prekey_spki: prekey ?? null, server_id: relay.id },
    signal: { call_id: calls.current!.id, secret, ...signal },
    now: now(),
    ttl: SIGNAL_TTL,
  })
  const res = await control<{ results: { status_name: string }[] }>(id, relay.info, relay.url, Op.send, { envelopes: [sealed.envelope] })
  if (res.results[0]?.status_name !== 'OK') throw new RelayError(res.results[0]?.status_name ?? 'FAILED', 'The call signal was refused.')
}

/** Encoded transforms: encrypt on every sender, decrypt on every receiver. */
function attachTransform(x: RTCRtpSender | RTCRtpReceiver, role: 'encrypt' | 'decrypt') {
  if (useScriptTransform()) {
    ;(x as any).transform = new (window as any).RTCRtpScriptTransform(worker, { role })
  } else {
    const { readable, writable } = (x as any).createEncodedStreams()
    worker!.postMessage({ type: 'streams', readable, writable, role }, [readable, writable])
  }
}

async function setupPeer(myKid: number, peerKid: number, video: boolean, iceServers: RTCIceServer[]) {
  worker = new Worker(new URL('./sframe.worker.ts', import.meta.url), { type: 'module' })
  const ready = new Promise<void>((r) => worker!.addEventListener('message', (e) => e.data.type === 'ready' && r(), { once: false }))
  worker.postMessage({ type: 'keys', secret: hexBytes(secret!), myKid, peerKid })
  await ready // keys in place before any frame can flow
  if (import.meta.env.DEV && (globalThis as any).__sframePassthrough) worker.postMessage({ type: 'passthrough' })
  worker.addEventListener('message', (e) => {
    if (e.data.type === 'stats' && calls.current) calls.current.e2ee = { encrypted: e.data.encrypted, decrypted: e.data.decrypted, failed: e.data.failed }
    if (e.data.type === 'stats' && import.meta.env.DEV) (globalThis as any).__sframeStats = e.data
  })
  rawMedia = await navigator.mediaDevices.getUserMedia({
    audio: browserDsp(true),
    video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
  })
  // The cleaned microphone is what gets encrypted and sent.
  voice = await cleanVoice(rawMedia)
  const local = voice.stream
  calls.current!.local = local
  pc = new RTCPeerConnection({ iceServers, encodedInsertableStreams: !useScriptTransform() } as RTCConfiguration)
  for (const t of local.getTracks()) attachTransform(pc.addTrack(t, local), 'encrypt')
  // Always offer to receive video, so either side can be a video caller.
  if (!video) attachTransform(pc.addTransceiver('video', { direction: 'recvonly' }).sender, 'encrypt')
  const remote = new MediaStream()
  calls.current!.remote = remote
  pc.ontrack = (e) => {
    attachTransform(e.receiver, 'decrypt')
    remote.addTrack(e.track)
    calls.current!.remote = new MediaStream(remote.getTracks())
  }
  pc.onconnectionstatechange = () => {
    const c = calls.current
    if (!c || !pc) return
    if (pc.connectionState === 'connected' && c.status !== 'active') {
      c.status = 'active'
      c.startedAt = Date.now()
    }
    if (pc.connectionState === 'failed') void hangup('Connection lost')
  }
  statsTimer = setInterval(() => worker?.postMessage({ type: 'stats' }), 1000)
}

/** Waits for ICE gathering so one signal carries every candidate. */
async function gathered(): Promise<string> {
  if (pc!.iceGatheringState !== 'complete') {
    await new Promise<void>((r) => {
      const t = setTimeout(r, ICE_GATHER_MS)
      pc!.addEventListener('icegatheringstatechange', () => pc!.iceGatheringState === 'complete' && (clearTimeout(t), r()))
    })
  }
  return pc!.localDescription!.sdp
}

export async function startCall(relayId: string, contactId: string, video: boolean) {
  if (calls.current) throw new Error('You are already in a call.')
  if (!supported()) throw new Error('This browser can’t encrypt call media end to end, so Stillpost won’t place the call.')
  const relay = relayById(relayId)
  const contact = app.vault.contacts[contactId]
  if (!relay?.account || !contact) throw new Error('Unknown contact.')
  const b = await callSupport.lookup(relay, contactAddress(contact, relayId))
  const devices = b.devices.filter((d) => d.prekey_spki)
  if (!devices.length) throw new RelayError('PREKEYS_EXHAUSTED', 'They have no fresh keys right now; try again shortly.')
  calls.current = {
    id: await core<string>('random_id', { len: 16 }), relayId, contactId, direction: 'out', video, status: 'calling',
    muted: false, cameraOff: false, noiseReduction: true, e2ee: { encrypted: 0, decrypted: 0, failed: 0 }, peerDevices: devices.map((d) => d.device_id),
  }
  secret = await core<string>('random_id', { len: 32 }) // fresh per call (§16.4)
  try {
    await setupPeer(CALLER_KID, CALLEE_KID, video, await relayIce(relay))
    await pc!.setLocalDescription(await pc!.createOffer())
    const sdp = await gathered()
    await Promise.all(devices.map((d) => send(relay, contactId, d.device_id, { type: OFFER, sdp, media: { audio: true, video } }, d.prekey_spki!)))
    ringTimer = setTimeout(() => void hangup('No answer'), RING_TIMEOUT_MS)
  } catch (e) {
    await teardown(e instanceof Error ? e.message : String(e))
    throw e
  }
}

export async function accept(withVideo: boolean) {
  const c = calls.current
  if (!c || c.direction !== 'in' || c.status !== 'ringing' || !pendingOffer) return
  ringtone?.stop()
  const relay = relayById(c.relayId)!
  c.status = 'connecting'
  c.video = withVideo
  try {
    await setupPeer(CALLEE_KID, CALLER_KID, withVideo, await relayIce(relay))
    await pc!.setRemoteDescription({ type: 'offer', sdp: pendingOffer.sdp })
    await pc!.setLocalDescription(await pc!.createAnswer())
    await send(relay, c.contactId, pendingOffer.device, { type: ANSWER, sdp: await gathered(), media: { audio: true, video: withVideo } })
    c.peerDevices = [pendingOffer.device]
  } catch (e) {
    await hangup(e instanceof Error ? e.message : String(e))
  }
}

export async function decline() {
  const c = calls.current
  if (!c || !pendingOffer) return
  const relay = relayById(c.relayId)
  if (relay) await send(relay, c.contactId, pendingOffer.device, { type: DECLINE }).catch(() => {})
  await teardown('Declined')
}

export async function hangup(reason = 'Ended') {
  const c = calls.current
  if (!c) return
  const relay = relayById(c.relayId)
  if (relay) await Promise.allSettled(c.peerDevices.map((d) => send(relay, c.contactId, d, { type: HANGUP })))
  await teardown(reason)
}

export function toggleMute() {
  const c = calls.current
  if (!c?.local) return
  c.muted = !c.muted
  for (const t of c.local.getAudioTracks()) t.enabled = !c.muted
}

export function toggleNoise() {
  const c = calls.current
  if (!c) return
  c.noiseReduction = !c.noiseReduction
  voice?.setEnabled(c.noiseReduction)
}

export function toggleCamera() {
  const c = calls.current
  if (!c?.local) return
  c.cameraOff = !c.cameraOff
  for (const t of c.local.getVideoTracks()) t.enabled = !c.cameraOff
}

/** Destroys keys, media and transport; records the call. */
async function teardown(reason: string) {
  const c = calls.current
  if (!c) return
  if (ringTimer) clearTimeout(ringTimer)
  if (statsTimer) clearInterval(statsTimer)
  ringtone?.stop()
  ringtone = null
  ringTimer = statsTimer = null
  c.local?.getTracks().forEach((t) => t.stop())
  rawMedia?.getTracks().forEach((t) => t.stop())
  voice?.close()
  voice = null
  rawMedia = null
  pc?.close()
  worker?.terminate() // the SFrame keys go with it
  pc = null
  worker = null
  secret = null
  pendingOffer = null
  const kind = c.video ? 'Video call' : 'Voice call'
  const secs = c.startedAt ? Math.round((Date.now() - c.startedAt) / 1000) : 0
  const length = secs ? ` · ${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, '0')}` : ''
  const record =
    c.startedAt ? `${kind}${length}`
    : c.direction === 'in' && reason !== 'Declined' ? `Missed ${kind.toLowerCase()}`
    : `${kind} · ${reason === 'Ended' ? 'cancelled' : reason.toLowerCase()}`
  callSupport.event(c.relayId, c.contactId, record)
  c.status = 'ended'
  c.endedReason = reason
  await callSupport.persist()
  setTimeout(() => {
    if (calls.current === c) calls.current = null
  }, 1800)
}

function ring() {
  try {
    const ctx = new AudioContext()
    const gain = ctx.createGain()
    gain.gain.value = 0
    gain.connect(ctx.destination)
    for (const f of [660, 880]) {
      const o = ctx.createOscillator()
      o.frequency.value = f
      o.connect(gain)
      o.start()
    }
    // Two short pulses every two seconds.
    let on = true
    const t = setInterval(() => {
      const n = ctx.currentTime
      gain.gain.setTargetAtTime(on ? 0.06 : 0, n, 0.02)
      on = !on
    }, 400)
    ringtone = { stop: () => (clearInterval(t), ctx.close()) }
  } catch {
    ringtone = null
  }
}

interface Signal {
  call_id: string
  type: number
  sdp: string | null
  media: { audio: boolean; video: boolean } | null
  secret: string | null
  sender_account_id: string
  sender_device_id: string
  prekey_ski: string | null
  expires_at: number
}

onCallSignal(async (relay: Relay, item: FetchItem) => {
  const id = await callSupport.identity()
  const known = calls.current && secret ? [{ call_id: calls.current.id, secret }] : []
  const sig = await core<Signal>('open_call', { identity: id, item, prekeys: relay.account?.prekeys ?? [], calls: known, now: now() })
  callSupport.consumePrekey(relay, sig.prekey_ski)
  const c = calls.current
  if (sig.type === OFFER) {
    if (sig.expires_at < now()) return
    if (c && c.id !== sig.call_id) {
      // Busy: answer under the new call's own secret, then forget it.
      const saved = { s: secret, c: calls.current }
      try {
        calls.current = { ...c, id: sig.call_id } as Call
        secret = sig.secret
        await send(relay, sig.sender_account_id, sig.sender_device_id, { type: BUSY })
      } finally {
        secret = saved.s
        calls.current = saved.c
      }
      callSupport.event(relay.id, sig.sender_account_id, `Missed ${sig.media?.video ? 'video' : 'voice'} call · you were on another call`)
      return
    }
    if (c) return // duplicate offer
    calls.current = {
      id: sig.call_id, relayId: relay.id, contactId: sig.sender_account_id, direction: 'in', video: !!sig.media?.video, status: 'ringing',
      muted: false, cameraOff: false, noiseReduction: true, e2ee: { encrypted: 0, decrypted: 0, failed: 0 }, peerDevices: [sig.sender_device_id],
    }
    secret = sig.secret
    pendingOffer = { sdp: sig.sdp ?? '', device: sig.sender_device_id }
    ring()
    ringTimer = setTimeout(() => void teardown('No answer'), RING_TIMEOUT_MS)
    return
  }
  if (!c || c.id !== sig.call_id || sig.sender_account_id !== c.contactId) return
  if (sig.type === ANSWER && c.direction === 'out' && c.status === 'calling') {
    if (ringTimer) clearTimeout(ringTimer)
    c.status = 'connecting'
    // Other devices of the callee stop ringing.
    const others = c.peerDevices.filter((d) => d !== sig.sender_device_id)
    c.peerDevices = [sig.sender_device_id]
    const r = relayById(c.relayId)!
    void Promise.allSettled(others.map((d) => send(r, c.contactId, d, { type: HANGUP })))
    await pc!.setRemoteDescription({ type: 'answer', sdp: sig.sdp ?? '' })
  } else if (sig.type === DECLINE || sig.type === BUSY) {
    if (c.direction === 'out' && c.status === 'calling') {
      c.peerDevices = c.peerDevices.filter((d) => d !== sig.sender_device_id)
      if (!c.peerDevices.length) await teardown(sig.type === BUSY ? 'Busy' : 'Declined')
    }
  } else if (sig.type === HANGUP) {
    if (c.direction === 'in' && c.status === 'ringing' && sig.sender_device_id === pendingOffer?.device) await teardown('Ended')
    else if (c.peerDevices.includes(sig.sender_device_id)) await teardown('Ended')
  }
})

export function peerName(c: Call): string {
  const contact = app.vault.contacts[c.contactId]
  return contact ? contactName(contact, c.relayId) : 'Unknown'
}

// Development-only diagnostics (stripped from production builds).
if (import.meta.env.DEV) {
  ;(globalThis as any).__stillpostCall = () => ({
    ice: pc?.iceConnectionState,
    conn: pc?.connectionState,
    gathering: pc?.iceGatheringState,
    local: pc?.localDescription?.sdp.split('\r\n').filter((l) => l.startsWith('a=candidate')),
    remote: pc?.remoteDescription?.sdp.split('\r\n').filter((l) => l.startsWith('a=candidate')),
    signaling: pc?.signalingState,
    receivers: pc?.getReceivers().map((r) => ({ kind: r.track.kind, transform: !!(r as any).transform })),
    stats: async () => {
      const out: any[] = []
      ;(await pc!.getStats()).forEach((r: any) => {
        if (r.type === 'inbound-rtp' || r.type === 'outbound-rtp')
          out.push({ type: r.type, kind: r.kind, packets: r.packetsReceived ?? r.packetsSent, frames: r.framesDecoded ?? r.framesEncoded, codec: r.codecId, keyFramesDecoded: r.keyFramesDecoded, pli: r.pliCount, nack: r.nackCount })
      })
      return out
    },
  })
}
