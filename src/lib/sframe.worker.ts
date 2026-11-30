// Media encryption worker (specification §16.2–§16.5). Every outgoing
// audio and video frame is replaced by its SFrame ciphertext under this
// device's KID; every incoming frame must decrypt under the peer's KID or
// it is dropped. There is no plaintext fallback: until keys arrive, frames
// are discarded rather than sent in the clear.
import { decrypt, deriveKey, encrypt, mediaBaseKey, type SFrameKey } from './sframe'

let sendKey: SFrameKey | null = null
const recvKeys = new Map<bigint, SFrameKey>()
let ctr = 0n // one counter per KID, shared by every sender in this call
const stats = { encrypted: 0, decrypted: 0, failed: 0, dropped: 0, seenIn: 0, transforms: [] as string[], lastError: '' }

type Role = 'encrypt' | 'decrypt'
let passthrough = false // development diagnostics only; never set in production

function transform(role: Role) {
  return new TransformStream<RTCEncodedVideoFrame | RTCEncodedAudioFrame, RTCEncodedVideoFrame | RTCEncodedAudioFrame>({
    async transform(frame, ctl) {
      const data = new Uint8Array(frame.data)
      if (passthrough) {
        if (role === 'decrypt') stats.seenIn++
        ctl.enqueue(frame)
        return
      }
      if (role === 'encrypt') {
        if (!sendKey) return void stats.dropped++
        const c = ctr++
        frame.data = (await encrypt(sendKey, c, data)).buffer as ArrayBuffer
        stats.encrypted++
        ctl.enqueue(frame)
        return
      }
      stats.seenIn++
      try {
        const { kid, plaintext } = await decrypt(recvKeys, data)
        if (sendKey && kid === sendKey.kid) throw new Error('own KID on receive') // keys are one-way (§4.4.1)
        frame.data = plaintext.buffer as ArrayBuffer
        stats.decrypted++
        ctl.enqueue(frame)
      } catch (err) {
        stats.failed++ // discarded, never rendered
        stats.lastError = String(err)
      }
    },
  })
}

function pipe(readable: ReadableStream, writable: WritableStream, role: Role) {
  stats.transforms.push(role)
  readable.pipeThrough(transform(role)).pipeTo(writable).catch(() => {})
}

// Standard API (RTCRtpScriptTransform).
;(self as any).onrtctransform = (e: any) => pipe(e.transformer.readable, e.transformer.writable, e.transformer.options.role)

self.onmessage = async (e: MessageEvent) => {
  const m = e.data
  if (m.type === 'keys') {
    const secret = new Uint8Array(m.secret)
    sendKey = await deriveKey(BigInt(m.myKid), await mediaBaseKey(secret, m.myKid))
    recvKeys.set(BigInt(m.peerKid), await deriveKey(BigInt(m.peerKid), await mediaBaseKey(secret, m.peerKid)))
    ;(self as any).postMessage({ type: 'ready' })
  } else if (m.type === 'streams') {
    pipe(m.readable, m.writable, m.role) // legacy createEncodedStreams path
  } else if (m.type === 'passthrough' && import.meta.env.DEV) {
    passthrough = true
  } else if (m.type === 'stats') {
    ;(self as any).postMessage({ type: 'stats', ...stats })
  }
}
