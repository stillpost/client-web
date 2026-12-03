// Calls (specification §16): signalling in CALL_SIGNAL envelopes, media over
// WebRTC, every frame end-to-end encrypted with SFrame in a worker.
//
// A call is a set of legs. A one-to-one call has one leg. A group call
// (§16.8) is a full mesh of up to eight participants in which every pair of
// devices has its own leg: its own call ID, secret, SFrame keys and DTLS
// session, exactly as in a one-to-one call. Joining or leaving never rekeys
// anyone else, and no shared group media key exists. Secrets live only in
// memory, inside the leg, for the leg's lifetime.
import { app, callSupport, contactAddress, contactName, memberName, onCallSignal, relayById, strangerName, type FetchItem } from './app.svelte'
import { core, now, Op } from './core'
import { control, RelayError } from './relay'
import type { Group, GroupMember, Relay } from './types'
import { browserDsp, cleanVoice, type CleanVoice } from './voice'

const OFFER = 1, ANSWER = 2, HANGUP = 3, DECLINE = 4, BUSY = 5, ROSTER = 6, MEDIA = 7
const SIGNAL_TTL = 60
const RING_TIMEOUT_MS = 45_000
const ICE_GATHER_MS = 2500
const OFFERER_KID = 1
const ANSWERER_KID = 2
/** Mesh limit, including this device (§16.8). */
export const GROUP_CALL_MAX = 8

/** STUN/TURN from the relay itself (§16.7): no third party learns who
 * calls whom, and a TURN relay sees only SFrame ciphertext inside
 * DTLS-SRTP. Relays without the service give an empty list. */
const iceCache = new Map<string, Promise<RTCIceServer[]>>()
function relayIce(relay: Relay): Promise<RTCIceServer[]> {
  let p = iceCache.get(relay.id)
  if (!p) {
    p = (async () => {
      try {
        const out = await control<{ servers: { urls: string[]; username: string | null; credential: string | null }[] }>(
          await callSupport.identity(), relay.info, relay.url, Op.iceServers, {},
        )
        return out.servers.map((s) => ({ urls: s.urls, ...(s.username ? { username: s.username, credential: s.credential ?? '' } : {}) }))
      } catch {
        return []
      }
    })()
    iceCache.set(relay.id, p) // one fetch per relay per call
  }
  return p
}

export type CallStatus = 'calling' | 'ringing' | 'connecting' | 'active' | 'ended'

export interface Participant {
  /** The leg's call ID. */
  leg: string
  account: string
  /** Known once the peer answers (an invitation rings all their devices). */
  device: string | null
  relayId: string
  state: 'invited' | 'connecting' | 'active'
  /** Their announced media state (§16.9). */
  muted: boolean
  cameraOn: boolean
  presenting: boolean
  remote?: MediaStream
  e2ee: { encrypted: number; decrypted: number; failed: number }
}

export interface Call {
  /** One-to-one: the call ID. Group: the group call ID. */
  id: string
  relayId: string
  /** One-to-one: the peer. Group: who invited us (or us). */
  contactId: string
  groupId: string | null
  direction: 'out' | 'in'
  video: boolean
  status: CallStatus
  startedAt?: number
  endedReason?: string
  muted: boolean
  cameraOff: boolean
  /** Local voice cleanup (high-pass + noise gate + browser DSP). */
  noiseReduction: boolean
  /** Presentation mode: this device's screen replaces its camera on every leg. */
  presenting: boolean
  screen?: MediaStream
  /** Totals over every leg. */
  e2ee: { encrypted: number; decrypted: number; failed: number }
  participants: Participant[]
  local?: MediaStream
}

export const calls = $state({ current: null as Call | null })

/** Audio routing: which output device plays the far end and which
 * microphone they hear. Empty ids mean the system default. */
export const audioRoute = $state({ outputId: '', micId: '' })

export const supportsOutputPick = () =>
  typeof HTMLAudioElement !== 'undefined' && 'setSinkId' in HTMLAudioElement.prototype

export async function listAudioDevices(): Promise<{ outputs: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }> {
  if (!navigator.mediaDevices?.enumerateDevices) return { outputs: [], mics: [] }
  try {
    const all = await navigator.mediaDevices.enumerateDevices()
    return {
      outputs: all.filter((d) => d.kind === 'audiooutput' && d.deviceId),
      mics: all.filter((d) => d.kind === 'audioinput' && d.deviceId),
    }
  } catch {
    return { outputs: [], mics: [] }
  }
}

/** Switches the microphone: capture from the chosen device and swap the
 * track into every leg without renegotiating. */
export async function pickMic(deviceId: string) {
  const c = calls.current
  if (!c?.local || c.status === 'ended') return
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: deviceId ? { deviceId: { exact: deviceId } } : browserDsp(true),
    video: false,
  })
  const track = stream.getAudioTracks()[0]
  if (!track) return
  track.enabled = !c.muted
  const old = c.local.getAudioTracks()[0]
  await Promise.allSettled(
    [...legs.values()].flatMap((l) => (l.pc?.getSenders() ?? []).filter((s) => s.track?.kind === 'audio').map((s) => s.replaceTrack(track))),
  )
  if (old) {
    c.local.removeTrack(old)
    old.stop()
  }
  c.local.addTrack(track)
  audioRoute.micId = deviceId
}

// Non-reactive, secret-bearing state.
interface Leg {
  id: string
  secret: string
  relay: Relay
  account: string
  /** Devices still being offered to; one after an answer. */
  devices: string[]
  role: 'offer' | 'answer'
  pc: RTCPeerConnection | null
  worker: Worker | null
  stats: ReturnType<typeof setInterval> | null
  timer: ReturnType<typeof setTimeout> | null
  /** Incoming offer waiting for the user (ringing). */
  pendingSdp?: string
  connected: boolean
  /** The sender that carries camera or screen. */
  video: RTCRtpSender | null
}
const legs = new Map<string, Leg>()
let ringtone: { stop: () => void } | null = null
let voice: CleanVoice | null = null
let rawMedia: MediaStream | null = null
let localReady: Promise<MediaStream> | null = null

const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))
const myAccount = () => app.vault.identity?.account_id ?? ''
const myDevice = () => app.vault.identity?.device_id ?? ''
const peerKey = (account: string, device: string) => account + device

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

function participant(leg: Leg): Participant | undefined {
  return calls.current?.participants.find((p) => p.leg === leg.id)
}

/** The group-call fields every group signal carries (§16.8). */
function groupFields(): Record<string, unknown> {
  const c = calls.current
  if (!c?.groupId) return {}
  const roster = [{ account_id: myAccount(), device_id: myDevice() }]
  for (const l of legs.values()) if (l.connected) roster.push({ account_id: l.account, device_id: l.devices[0] })
  return { group_id: c.groupId, group_call_id: c.id, roster }
}

async function sendSignal(leg: { id: string; secret: string; relay: Relay }, account: string, device: string, signal: Record<string, unknown>, prekey?: string) {
  const id = await callSupport.identity()
  const sealed = await core<{ envelope: string }>('seal_call', {
    identity: id,
    to: { account_id: account, device_id: device, prekey_spki: prekey ?? null, server_id: leg.relay.id },
    // Group fields only on legs of the current call: a busy reply to some
    // other caller must not reveal which group call we are in.
    signal: { call_id: leg.id, secret: leg.secret, ...(legs.has(leg.id) ? groupFields() : {}), ...signal },
    now: now(),
    ttl: SIGNAL_TTL,
  })
  const res = await control<{ results: { status_name: string }[] }>(id, leg.relay.info, leg.relay.url, Op.send, { envelopes: [sealed.envelope] })
  if (res.results[0]?.status_name !== 'OK') throw new RelayError(res.results[0]?.status_name ?? 'FAILED', 'The call signal was refused.')
}

/** Microphone (cleaned) and camera, shared by every leg. */
function localMedia(video: boolean): Promise<MediaStream> {
  localReady ??= (async () => {
    rawMedia = await navigator.mediaDevices.getUserMedia({
      audio: browserDsp(true),
      video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    })
    // Seed the tracked facing from the camera we actually got, so the
    // first flip requests the other one even where facingMode is absent.
    facing = rawMedia.getVideoTracks()[0]?.getSettings().facingMode === 'environment' ? 'environment' : 'user'
    // The cleaned microphone is what gets encrypted and sent.
    voice = await cleanVoice(rawMedia)
    voice.setEnabled(calls.current?.noiseReduction ?? true)
    if (calls.current) calls.current.local = voice.stream
    return voice.stream
  })()
  return localReady
}

/** Encoded transforms: encrypt on every sender, decrypt on every receiver. */
function attachTransform(worker: Worker, x: RTCRtpSender | RTCRtpReceiver, role: 'encrypt' | 'decrypt') {
  if (useScriptTransform()) {
    ;(x as any).transform = new (window as any).RTCRtpScriptTransform(worker, { role })
  } else {
    const { readable, writable } = (x as any).createEncodedStreams()
    worker.postMessage({ type: 'streams', readable, writable, role }, [readable, writable])
  }
}

function totals() {
  const c = calls.current
  if (!c) return
  const t = { encrypted: 0, decrypted: 0, failed: 0 }
  for (const p of c.participants) {
    t.encrypted += p.e2ee.encrypted
    t.decrypted += p.e2ee.decrypted
    t.failed += p.e2ee.failed
  }
  c.e2ee = t
}

/** Builds the leg's transport: its own SFrame worker and keys, the shared
 * local media, and a peer connection with every frame transformed. */
async function connectLeg(leg: Leg, remoteOffer?: string) {
  const c = calls.current!
  const myKid = leg.role === 'offer' ? OFFERER_KID : ANSWERER_KID
  const peerKid = leg.role === 'offer' ? ANSWERER_KID : OFFERER_KID
  const worker = new Worker(new URL('./sframe.worker.ts', import.meta.url), { type: 'module' })
  leg.worker = worker
  const ready = new Promise<void>((r) => worker.addEventListener('message', (e) => e.data.type === 'ready' && r()))
  worker.postMessage({ type: 'keys', secret: hexBytes(leg.secret), myKid, peerKid })
  await ready // keys in place before any frame can flow
  if (import.meta.env.DEV && (globalThis as any).__sframePassthrough) worker.postMessage({ type: 'passthrough' })
  worker.addEventListener('message', (e) => {
    if (e.data.type !== 'stats') return
    const p = participant(leg)
    if (p) p.e2ee = { encrypted: e.data.encrypted, decrypted: e.data.decrypted, failed: e.data.failed }
    totals()
    if (import.meta.env.DEV) (globalThis as any).__sframeStats = calls.current?.e2ee
  })
  const [local, iceServers] = await Promise.all([localMedia(c.video), relayIce(leg.relay)])
  if (!legs.has(leg.id)) return // ended while we waited
  const pc = new RTCPeerConnection({ iceServers, encodedInsertableStreams: !useScriptTransform() } as RTCConfiguration)
  leg.pc = pc
  const remote = new MediaStream()
  pc.ontrack = (e) => {
    attachTransform(worker, e.receiver, 'decrypt')
    remote.addTrack(e.track)
    const p = participant(leg)
    if (p) p.remote = new MediaStream(remote.getTracks())
  }
  // An answerer applies the offer first, so its tracks take the offered
  // slots instead of adding new ones the offer never mentioned.
  if (remoteOffer !== undefined) await pc.setRemoteDescription({ type: 'offer', sdp: remoteOffer })
  for (const t of local.getAudioTracks()) attachTransform(worker, pc.addTrack(t, local), 'encrypt')
  // Every leg has a two-way video slot even in a voice call, so a screen can
  // be presented later without renegotiating; an empty slot sends nothing.
  const camera = local.getVideoTracks()[0]
  const screen = c.presenting ? c.screen?.getVideoTracks()[0] : undefined
  if (camera) {
    leg.video = pc.addTrack(camera, local)
    if (screen) await leg.video.replaceTrack(screen)
  } else if (remoteOffer !== undefined) {
    const t = pc.getTransceivers().find((x) => x.receiver.track.kind === 'video' && !x.sender.track)
    if (t) {
      t.direction = 'sendrecv'
      if (screen) await t.sender.replaceTrack(screen)
      leg.video = t.sender
    }
  } else {
    leg.video = pc.addTransceiver(screen ?? 'video', { direction: 'sendrecv', streams: [local] }).sender
  }
  if (leg.video) attachTransform(worker, leg.video, 'encrypt')
  pc.onconnectionstatechange = () => {
    const cur = calls.current
    if (!cur || leg.pc !== pc) return
    if (pc.connectionState === 'connected' && !leg.connected) {
      leg.connected = true
      if (leg.timer) clearTimeout(leg.timer)
      const p = participant(leg)
      if (p) p.state = 'active'
      if (cur.status !== 'active') {
        cur.status = 'active'
        cur.startedAt = Date.now()
        void holdAwake(true) // the screen must not sleep mid-call
      }
      void announceRoster()
      void sendSignal(leg, leg.account, leg.devices[0], { type: MEDIA, media: mediaState() }).catch(() => {})
    }
    if (pc.connectionState === 'failed') void endLeg(leg, 'Connection lost', true)
  }
  leg.stats = setInterval(() => worker.postMessage({ type: 'stats' }), 1000)
}

/** Waits for ICE gathering so one signal carries every candidate. */
async function gathered(pc: RTCPeerConnection): Promise<string> {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise<void>((r) => {
      const t = setTimeout(r, ICE_GATHER_MS)
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && (clearTimeout(t), r()))
    })
  }
  return pc.localDescription!.sdp
}

const fresh = () => ({ muted: false, cameraOn: false, presenting: false })

function newCall(fields: Pick<Call, 'id' | 'relayId' | 'contactId' | 'groupId' | 'direction' | 'video' | 'status'>): Call {
  return { ...fields, muted: false, cameraOff: false, noiseReduction: true, presenting: false, e2ee: { encrypted: 0, decrypted: 0, failed: 0 }, participants: [] }
}

/** Offers a new leg to the given devices of one account. */
async function offerLeg(relay: Relay, account: string, devices: { device_id: string; prekey_spki: string | null }[], ringing: boolean): Promise<Leg> {
  const c = calls.current!
  const leg: Leg = {
    id: c.groupId ? await core<string>('random_id', { len: 16 }) : c.id,
    secret: await core<string>('random_id', { len: 32 }), // fresh per leg (§16.4)
    relay, account, devices: devices.map((d) => d.device_id), role: 'offer',
    pc: null, worker: null, stats: null, timer: null, connected: false, video: null,
  }
  legs.set(leg.id, leg)
  c.participants.push({ leg: leg.id, account, device: devices.length === 1 ? devices[0].device_id : null, relayId: relay.id, state: ringing ? 'invited' : 'connecting', ...fresh(), e2ee: { encrypted: 0, decrypted: 0, failed: 0 } })
  try {
    await connectLeg(leg)
    const pc = leg.pc!
    await pc.setLocalDescription(await pc.createOffer())
    const sdp = await gathered(pc)
    const sent = await Promise.allSettled(devices.map((d) => sendSignal(leg, account, d.device_id, { type: OFFER, sdp, media: { audio: true, video: c.video } }, d.prekey_spki!)))
    if (!sent.some((s) => s.status === 'fulfilled')) throw (sent[0] as PromiseRejectedResult).reason
    leg.timer = setTimeout(() => void endLeg(leg, 'No answer', true), RING_TIMEOUT_MS)
  } catch (e) {
    await endLeg(leg, e instanceof Error ? e.message : String(e), false)
    throw e
  }
  return leg
}

export async function startCall(relayId: string, contactId: string, video: boolean) {
  if (calls.current) throw new Error('You are already in a call.')
  if (!supported()) throw new Error('This browser can’t encrypt call media end to end, so Stillpost won’t place the call.')
  const relay = relayById(relayId)
  const contact = app.vault.contacts[contactId]
  if (!relay?.account || !contact) throw new Error('Unknown contact.')
  // The calling screen appears immediately: the directory lookup and the
  // camera warm-up both take seconds on a phone, and a button that sits
  // silent through them reads as broken.
  calls.current = newCall({ id: await core<string>('random_id', { len: 16 }), relayId, contactId, groupId: null, direction: 'out', video, status: 'calling' })
  try {
    const b = await callSupport.lookup(relay, contactAddress(contact, relayId))
    const devices = b.devices.filter((d) => d.prekey_spki)
    if (!devices.length) throw new RelayError('PREKEYS_EXHAUSTED', 'They have no fresh keys right now; try again shortly.')
    await offerLeg(relay, contactId, devices, true)
  } catch (e) {
    await teardown(e instanceof Error ? e.message : String(e))
    throw e
  }
}

/** Members this device can ring in a group call. */
function callable(g: Group): GroupMember[] {
  return g.state.members.filter((m) => m.account_id !== myAccount() && relayById(m.server_id)?.account)
}

/** Starts a group call: one invitation leg per reachable member (§16.8). */
export async function startGroupCall(groupId: string, video: boolean) {
  if (calls.current) throw new Error('You are already in a call.')
  if (!supported()) throw new Error('This browser can’t encrypt call media end to end, so Stillpost won’t place the call.')
  const g = app.vault.groups[groupId]
  if (!g) throw new Error('Unknown group.')
  if (g.state.members.length > GROUP_CALL_MAX) throw new Error(`Group calls are limited to ${GROUP_CALL_MAX} people; this group has ${g.state.members.length}.`)
  const targets = callable(g)
  if (!targets.length) throw new Error('No one in this group can be reached from your relays.')
  calls.current = newCall({ id: await core<string>('random_id', { len: 16 }), relayId: g.relayId, contactId: myAccount(), groupId, direction: 'out', video, status: 'calling' })
  // Media first, so a refused camera fails once rather than per member.
  try {
    await localMedia(video)
  } catch (e) {
    await teardown(e instanceof Error ? e.message : String(e))
    throw e
  }
  const results = await Promise.allSettled(
    targets.map(async (m) => {
      const relay = relayById(m.server_id)!
      const b = await callSupport.lookup(relay, `${m.username}@${relay.host}`)
      if (b.account_id !== m.account_id) throw new RelayError('UNTRUSTED_CONTACT', `${m.username}@${relay.host} now belongs to a different account.`)
      const devices = b.devices.filter((d) => d.prekey_spki)
      if (!devices.length) throw new RelayError('PREKEYS_EXHAUSTED', 'No fresh keys.')
      await offerLeg(relay, m.account_id, devices, true)
    }),
  )
  if (!results.some((r) => r.status === 'fulfilled')) {
    const e = (results[0] as PromiseRejectedResult).reason
    await teardown(e instanceof Error ? e.message : String(e))
    throw e
  }
}

/** The leg that is ringing us. */
function ringingLeg(): Leg | undefined {
  for (const l of legs.values()) if (l.pendingSdp !== undefined) return l
}

async function answerLeg(leg: Leg) {
  const sdp = leg.pendingSdp!
  leg.pendingSdp = undefined
  const p = participant(leg)
  if (p) p.state = 'connecting'
  await connectLeg(leg, sdp)
  const pc = leg.pc!
  await pc.setLocalDescription(await pc.createAnswer())
  await sendSignal(leg, leg.account, leg.devices[0], { type: ANSWER, sdp: await gathered(pc), media: { audio: true, video: calls.current!.video } })
  leg.timer = setTimeout(() => !leg.connected && void endLeg(leg, 'Connection failed', true), RING_TIMEOUT_MS)
}

export async function accept(withVideo: boolean) {
  const c = calls.current
  const leg = ringingLeg()
  if (!c || c.direction !== 'in' || c.status !== 'ringing' || !leg) return
  ringtone?.stop()
  ringtone = null
  if (leg.timer) clearTimeout(leg.timer)
  c.status = 'connecting'
  c.video = withVideo
  try {
    await answerLeg(leg)
  } catch (e) {
    await hangup(e instanceof Error ? e.message : String(e))
  }
}

export async function decline() {
  const c = calls.current
  const leg = ringingLeg()
  if (!c || !leg) return
  await sendSignal(leg, leg.account, leg.devices[0], { type: DECLINE }).catch(() => {})
  await teardown('Declined')
}

export async function hangup(reason = 'Ended') {
  const c = calls.current
  if (!c || c.status === 'ended') return
  // End the call here first: the screen must respond on the first press.
  // The goodbye signals go out best-effort afterwards - a stalled relay
  // or a dead device must not hold the hangup hostage while the caller
  // stares at a call that is, for them, already over.
  const snapshot = [...legs.values()]
  await teardown(reason)
  void Promise.allSettled(snapshot.flatMap((l) => l.devices.map((d) => sendSignal(l, l.account, d, { type: HANGUP }))))
}

function mediaState() {
  const c = calls.current!
  return { audio: !c.muted, video: !!c.local?.getVideoTracks().length && !c.cameraOff, presenting: c.presenting }
}

/** Tells every connected peer about a camera, microphone or presentation change. */
function announceMedia() {
  const media = mediaState()
  for (const l of legs.values()) if (l.connected) void sendSignal(l, l.account, l.devices[0], { type: MEDIA, media }).catch(() => {})
}

export const canPresent = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia

/** Presentation mode: the screen replaces the camera on every leg. Frames
 * keep going through the same SFrame transform, so nothing about the
 * encryption changes. */
export async function startPresenting() {
  const c = calls.current
  if (!c || c.presenting || c.status === 'ended' || c.status === 'ringing') return
  const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false })
  const track = screen.getVideoTracks()[0]
  if (!calls.current || calls.current !== c) return screen.getTracks().forEach((t) => t.stop())
  track.contentHint = 'detail' // keep text sharp rather than motion smooth
  track.addEventListener('ended', () => void stopPresenting()) // the browser's own "Stop sharing"
  c.screen = screen
  c.presenting = true
  await Promise.allSettled([...legs.values()].map((l) => l.video?.replaceTrack(track)))
  announceMedia()
}

export async function stopPresenting() {
  const c = calls.current
  if (!c?.presenting) return
  c.presenting = false
  const camera = c.local?.getVideoTracks()[0] ?? null
  await Promise.allSettled([...legs.values()].map((l) => l.video?.replaceTrack(camera)))
  c.screen?.getTracks().forEach((t) => t.stop())
  c.screen = undefined
  announceMedia()
}

export function toggleMute() {
  const c = calls.current
  if (!c?.local) return
  c.muted = !c.muted
  for (const t of c.local.getAudioTracks()) t.enabled = !c.muted
  announceMedia()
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
  announceMedia()
}

/** Switches the camera on phones: front to back and back again. The fresh
 * track replaces the old one in every sender; the SFrame transform belongs
 * to the sender, so the stream stays encrypted without a renegotiation. */
/** Which camera the local stream came from, tracked here because
 * getSettings().facingMode is undefined on many devices - reading it
 * made every flip request the same camera and the button looked dead. */
let facing: 'user' | 'environment' = 'user'
/** Visible flip state: the button dims while the second camera warms up
 * and shakes when the switch was refused, so a slow or impossible flip
 * never reads as a dead button. */
const flip = $state({ busy: false, denied: false })
export { flip }

export async function flipCamera() {
  const c = calls.current
  const track = rawMedia?.getVideoTracks()[0]
  if (!c?.local || !track || flip.busy) return
  flip.busy = true
  flip.denied = false
  const next = facing === 'user' ? 'environment' : 'user'
  const grab = (video: MediaTrackConstraints) =>
    navigator.mediaDevices.getUserMedia({ video, audio: false })
  let fresh: MediaStream | null = null
  try {
    // ideal, not exact: a refusal ends the flip on iOS PWAs, where
    // facingMode switching is often refused outright.
    fresh = await grab({ facingMode: { ideal: next }, width: { ideal: 1280 }, height: { ideal: 720 } })
    const nt = fresh.getVideoTracks()[0]
    // A single-camera device answers any facingMode with the same
    // camera: that is not a flip. Fall back to picking another camera
    // by device id, and give up honestly if there is no other one.
    if (nt.getSettings().deviceId && nt.getSettings().deviceId === track.getSettings().deviceId) {
      fresh.getTracks().forEach((t) => t.stop())
      fresh = null
    }
  } catch {
    fresh = null
  }
  if (!fresh) {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices()
      const current = track.getSettings().deviceId
      const other = ds.find((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== current)
      if (other) fresh = await grab({ deviceId: { exact: other.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } })
    } catch {
      fresh = null
    }
  }
  const nt = fresh?.getVideoTracks()[0]
  if (!nt) {
    flip.busy = false
    flip.denied = true // the button shakes: the switch was refused
    setTimeout(() => (flip.denied = false), 900)
    return
  }
  facing = next
  rawMedia!.removeTrack(track)
  rawMedia!.addTrack(nt)
  c.local.removeTrack(track)
  c.local.addTrack(nt)
  for (const l of legs.values()) {
    for (const s of l.pc?.getSenders() ?? []) {
      if (s.track?.kind === 'video') await s.replaceTrack(nt).catch(() => {})
    }
  }
  track.stop()
  flip.busy = false
  announceMedia()
}

/** Closes one leg and destroys its keys. In a one-to-one call that ends the
 * call; in a group call the call goes on while anyone is left. */
async function endLeg(leg: Leg, reason: string, notify: boolean) {
  if (!legs.delete(leg.id)) return
  if (notify) await Promise.allSettled(leg.devices.map((d) => sendSignal(leg, leg.account, d, { type: HANGUP })))
  if (leg.timer) clearTimeout(leg.timer)
  if (leg.stats) clearInterval(leg.stats)
  leg.pc?.close()
  leg.worker?.terminate() // the SFrame keys go with it
  leg.pc = leg.worker = null
  const c = calls.current
  if (!c) return
  const wasConnected = leg.connected
  c.participants = c.participants.filter((p) => p.leg !== leg.id)
  totals()
  if (!c.groupId || legs.size === 0) {
    await teardown(c.groupId && c.startedAt ? 'Everyone left' : reason)
    return
  }
  if (wasConnected) void announceRoster()
}

/** Keeps the screen awake for the length of the call. A PWA whose screen
 * dims or sleeps mid-call gets its timers throttled and its video paused
 * - the "lag" of a call that keeps stuttering after you stop touching
 * the phone. The lock is released whenever the page hides, so it is
 * re-requested on return. */
let wakeLock: { released: boolean; release(): Promise<void>; addEventListener(t: string, l: () => void): void } | null = null
async function holdAwake(on: boolean) {
  const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<any> } }).wakeLock
  if (!wl) return
  if (!on) {
    void wakeLock?.release().catch(() => {})
    wakeLock = null
    return
  }
  if (wakeLock) return
  try {
    const lock = await wl.request('screen')
    wakeLock = lock
    lock.addEventListener('release', () => {
      if (wakeLock === lock) wakeLock = null
    })
  } catch {
    wakeLock = null // denied or unsupported: the call still works
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && calls.current?.status === 'active') void holdAwake(true)
})

/** Destroys every leg, the media and the ringtone; records the call. */
async function teardown(reason: string) {
  const c = calls.current
  if (!c || c.status === 'ended') return
  void closeCallNotifications(c.id)
  for (const l of [...legs.values()]) {
    if (l.timer) clearTimeout(l.timer)
    if (l.stats) clearInterval(l.stats)
    l.pc?.close()
    l.worker?.terminate()
  }
  legs.clear()
  iceCache.clear()
  ringtone?.stop()
  ringtone = null
  c.local?.getTracks().forEach((t) => t.stop())
  c.screen?.getTracks().forEach((t) => t.stop())
  c.screen = undefined
  c.presenting = false
  rawMedia?.getTracks().forEach((t) => t.stop())
  voice?.close()
  voice = null
  rawMedia = null
  localReady = null
  const kind = c.video ? 'Video call' : 'Voice call'
  const secs = c.startedAt ? Math.round((Date.now() - c.startedAt) / 1000) : 0
  const length = secs ? ` · ${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, '0')}` : ''
  if (c.groupId) {
    const g = app.vault.groups[c.groupId]
    const who = c.direction === 'in' ? memberName(g?.state.members.find((m) => m.account_id === c.contactId), c.contactId) : 'You'
    const record =
      c.startedAt ? `Group ${kind.toLowerCase()}${length}`
      : c.direction === 'in' && reason !== 'Declined' ? `Missed group ${kind.toLowerCase()} from ${who}`
      : `Group ${kind.toLowerCase()} · ${reason === 'Ended' ? 'cancelled' : reason.toLowerCase()}`
    callSupport.groupEvent(c.groupId, record)
  } else {
    const record =
      c.startedAt ? `${kind}${length}`
      : c.direction === 'in' && reason !== 'Declined' ? `Missed ${kind.toLowerCase()}`
      : `${kind} · ${reason === 'Ended' ? 'cancelled' : reason.toLowerCase()}`
    callSupport.event(c.relayId, c.contactId, record)
  }
  c.status = 'ended'
  c.endedReason = reason
  void holdAwake(false)
  await callSupport.persist()
  setTimeout(() => {
    if (calls.current === c) calls.current = null
  }, 1800)
}

/** Tells every connected peer who this device is connected to, so the mesh
 * closes (§16.8). Sent whenever that set changes. */
async function announceRoster() {
  if (!calls.current?.groupId) return
  await Promise.allSettled([...legs.values()].filter((l) => l.connected).map((l) => sendSignal(l, l.account, l.devices[0], { type: ROSTER })))
}

/** Mesh closure: for every rostered device this device has no leg with,
 * the side with the lower (account ID ‖ device ID) offers, so two
 * participants never offer to each other at once. */
async function closeMesh(roster: { account_id: string; device_id: string }[]) {
  const c = calls.current
  if (!c?.groupId || c.status === 'ringing' || c.status === 'ended') return
  const g = app.vault.groups[c.groupId]
  if (!g) return
  const me = peerKey(myAccount(), myDevice())
  for (const r of roster) {
    const key = peerKey(r.account_id, r.device_id)
    if (key <= me) continue // the lower side offers; they will offer to us
    if ([...legs.values()].some((l) => l.account === r.account_id && (l.devices.length !== 1 || l.devices[0] === r.device_id))) continue
    if (legs.size + 1 >= GROUP_CALL_MAX) return
    const m = g.state.members.find((x) => x.account_id === r.account_id)
    const relay = m ? relayById(m.server_id) : undefined
    if (!m || !relay?.account) continue // not a member, or not reachable from here
    try {
      const b = await callSupport.lookup(relay, `${m.username}@${relay.host}`)
      const d = b.devices.find((x) => x.device_id === r.device_id && x.prekey_spki)
      if (b.account_id !== m.account_id || !d) continue
      await offerLeg(relay, m.account_id, [d], false)
    } catch {
      // That pair stays unconnected; the participant still hears the others.
    }
  }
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
    let on = true
    const t = setInterval(() => {
      gain.gain.setTargetAtTime(on ? 0.06 : 0, ctx.currentTime, 0.02)
      on = !on
    }, 400)
    ringtone = { stop: () => (clearInterval(t), ctx.close()) }
  } catch {
    ringtone = null
  }
  // Ringing in a background tab is easy to miss: raise a system
  // notification (with its own sound) until the call is dealt with.
  const c = calls.current
  if (c && document.hidden && 'serviceWorker' in navigator) {
    const who = c.groupId
      ? app.vault.groups[c.groupId]?.state.name ?? 'the group'
      : contactName(app.vault.contacts[c.contactId], c.relayId) || strangerName(c.contactId)
    void navigator.serviceWorker.ready
      .then((reg) =>
        reg.showNotification(`${c.video ? 'Video call' : 'Voice call'} · ${who}`, {
          body: 'Open Stillpost to answer.',
          tag: `call-${c.id}`,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: { url: '/' },
        }),
      )
      .catch(() => {})
  }
}

/** Clears the incoming-call notification once the call is dealt with. */
async function closeCallNotifications(callId: string) {
  try {
    const reg = await navigator.serviceWorker?.ready
    for (const n of await reg.getNotifications({ tag: `call-${callId}` })) n.close()
  } catch {
    /* nothing to clear */
  }
}

interface Signal {
  call_id: string
  type: number
  sdp: string | null
  media: { audio: boolean; video: boolean; presenting: boolean } | null
  secret: string | null
  group: { group_id: string; group_call_id: string; roster: { account_id: string; device_id: string }[] } | null
  sender_account_id: string
  sender_device_id: string
  prekey_ski: string | null
  expires_at: number
}

/** A group offer is only acted on from a current member of a group we hold. */
function groupMember(groupId: string, account: string): boolean {
  return !!app.vault.groups[groupId]?.state.members.some((m) => m.account_id === account)
}

onCallSignal(async (relay: Relay, item: FetchItem) => {
  const id = await callSupport.identity()
  const known = [...legs.values()].map((l) => ({ call_id: l.id, secret: l.secret }))
  const sig = await core<Signal>('open_call', { identity: id, item, prekeys: relay.account?.prekeys ?? [], calls: known, now: now() })
  callSupport.consumePrekey(relay, sig.prekey_ski)
  const c = calls.current

  if (sig.type === OFFER) {
    if (sig.expires_at < now() || legs.has(sig.call_id)) return // stale or duplicate
    // The signal verified against the sender's root key; remember who it is.
    await callSupport.knowSender(relay, item, sig.sender_account_id)
    const g = sig.group
    if (g && !groupMember(g.group_id, sig.sender_account_id)) return
    const leg: Leg = {
      id: sig.call_id, secret: sig.secret!, relay, account: sig.sender_account_id, devices: [sig.sender_device_id], role: 'answer',
      pc: null, worker: null, stats: null, timer: null, connected: false, video: null, pendingSdp: sig.sdp ?? '',
    }
    // A participant closing the mesh in a group call we are in: join it.
    if (c && g && c.groupId === g.group_id && c.id === g.group_call_id && c.status !== 'ringing' && c.status !== 'ended') {
      if (legs.size + 1 >= GROUP_CALL_MAX) return void sendSignal(leg, leg.account, sig.sender_device_id, { type: BUSY }).catch(() => {})
      legs.set(leg.id, leg)
      c.participants.push({ leg: leg.id, account: leg.account, device: sig.sender_device_id, relayId: relay.id, state: 'connecting', ...fresh(), e2ee: { encrypted: 0, decrypted: 0, failed: 0 } })
      try {
        await answerLeg(leg)
      } catch {
        await endLeg(leg, 'Connection failed', true)
      }
      return
    }
    if (c) {
      // Busy: answer under the new leg's own secret, then forget it.
      await sendSignal(leg, leg.account, sig.sender_device_id, { type: BUSY }).catch(() => {})
      const what = `${sig.media?.video ? 'video' : 'voice'} call · you were on another call`
      if (g) callSupport.groupEvent(g.group_id, `Missed group ${what}`)
      else callSupport.event(relay.id, sig.sender_account_id, `Missed ${what}`)
      return
    }
    calls.current = newCall({
      id: g ? g.group_call_id : sig.call_id, relayId: g ? (app.vault.groups[g.group_id]?.relayId ?? relay.id) : relay.id,
      contactId: sig.sender_account_id, groupId: g?.group_id ?? null, direction: 'in', video: !!sig.media?.video, status: 'ringing',
    })
    legs.set(leg.id, leg)
    calls.current.participants.push({ leg: leg.id, account: leg.account, device: sig.sender_device_id, relayId: relay.id, state: 'invited', ...fresh(), e2ee: { encrypted: 0, decrypted: 0, failed: 0 } })
    ring()
    leg.timer = setTimeout(() => void teardown('No answer'), RING_TIMEOUT_MS)
    return
  }

  const leg = legs.get(sig.call_id)
  if (!c || !leg || sig.sender_account_id !== leg.account) return
  if (leg.devices.length === 1 && leg.devices[0] !== sig.sender_device_id && sig.type !== DECLINE && sig.type !== BUSY) return

  if (sig.type === ANSWER && leg.role === 'offer' && !leg.pc?.remoteDescription) {
    if (leg.timer) clearTimeout(leg.timer)
    // Their other devices stop ringing.
    const others = leg.devices.filter((d) => d !== sig.sender_device_id)
    leg.devices = [sig.sender_device_id]
    void Promise.allSettled(others.map((d) => sendSignal(leg, leg.account, d, { type: HANGUP })))
    const p = participant(leg)
    if (p) {
      p.device = sig.sender_device_id
      p.state = 'connecting'
    }
    if (c.status === 'calling') c.status = 'connecting'
    leg.timer = setTimeout(() => !leg.connected && void endLeg(leg, 'Connection failed', true), RING_TIMEOUT_MS)
    await leg.pc!.setRemoteDescription({ type: 'answer', sdp: sig.sdp ?? '' })
  } else if (sig.type === DECLINE || sig.type === BUSY) {
    if (leg.role === 'offer' && !leg.connected) {
      leg.devices = leg.devices.filter((d) => d !== sig.sender_device_id)
      if (!leg.devices.length) await endLeg(leg, sig.type === BUSY ? 'Busy' : 'Declined', false)
    }
  } else if (sig.type === HANGUP) {
    if (c.status === 'ringing') await teardown('Ended')
    else await endLeg(leg, 'Ended', false)
  } else if (sig.type === MEDIA && sig.media) {
    const p = participant(leg)
    if (p) {
      p.muted = !sig.media.audio
      p.cameraOn = sig.media.video
      p.presenting = sig.media.presenting
    }
  } else if (sig.type === ROSTER && sig.group && c.groupId === sig.group.group_id && c.id === sig.group.group_call_id && leg.connected) {
    await closeMesh(sig.group.roster)
  }
})

export function peerName(c: Call): string {
  if (c.groupId) return app.vault.groups[c.groupId]?.state.name ?? 'Group call'
  const contact = app.vault.contacts[c.contactId]
  return contact ? contactName(contact, c.relayId) : strangerName(c.contactId)
}

/** Display name of a call participant. */
export function participantName(c: Call, account: string): string {
  if (c.groupId) {
    const g = app.vault.groups[c.groupId]
    return memberName(g?.state.members.find((m) => m.account_id === account), account)
  }
  const contact = app.vault.contacts[account]
  return contact ? contactName(contact, c.relayId) : strangerName(account)
}

// Development-only diagnostics (stripped from production builds).
if (import.meta.env.DEV) {
  ;(globalThis as any).__stillpostCall = () =>
    [...legs.values()].map((l) => ({ leg: l.id.slice(0, 8), account: l.account.slice(0, 8), role: l.role, connected: l.connected, ice: l.pc?.iceConnectionState, conn: l.pc?.connectionState }))
}
