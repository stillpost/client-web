// WebAuthn ceremonies. Passkeys authenticate this account to a relay; they
// are never used as encryption or signing keys for messages (§8.1).
import { fromHex, toHex } from './core'

export function passkeysAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials
}

export async function createPasskey(opts: { challenge: string; rpId: string; label: string; timeout: number }) {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: fromHex(opts.challenge),
      rp: { id: opts.rpId, name: 'Stillpost' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: opts.label, displayName: opts.label },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -8 }, // Ed25519
      ],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      attestation: 'none',
      timeout: opts.timeout * 1000,
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error('Passkey creation was cancelled.')
  const r = cred.response as AuthenticatorAttestationResponse
  return {
    credentialId: toHex(cred.rawId),
    attestation: toHex(r.attestationObject),
    clientData: toHex(r.clientDataJSON),
  }
}
