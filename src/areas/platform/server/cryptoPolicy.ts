import crypto from 'node:crypto';
import tls from 'node:tls';

/**
 * H-3 crypto policy: prefer post-quantum choices when the runtime offers them, keep today's
 * choice when it does not. No secret is created, rotated or changed here.
 */

export const POST_QUANTUM_SIGNING_ALGORITHM = 'ML-DSA-65' as const;
export const CLASSIC_SIGNING_ALGORITHM = 'ES256' as const;
export type SigningKeyAlgorithm = typeof POST_QUANTUM_SIGNING_ALGORITHM | typeof CLASSIC_SIGNING_ALGORITHM;

export const POST_QUANTUM_TLS_GROUP = 'X25519MLKEM768';
export const POST_QUANTUM_TLS_CURVE = `${POST_QUANTUM_TLS_GROUP}:X25519:P-256`;

export interface GeneratedSigningKeyPair {
  algorithm: SigningKeyAlgorithm;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

/** OpenSSL version used by the running Node process (not the system `openssl` CLI). */
export function opensslVersionParts(version: string = process.versions.openssl): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version || '');
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

export function runtimeSupportsPostQuantumTls(version: string = process.versions.openssl): boolean {
  const parts = opensslVersionParts(version);
  if (!parts) return false;
  return parts[0] > 3 || (parts[0] === 3 && parts[1] >= 5);
}

/**
 * The curve list for explicit TLS callers: hybrid first, then the classic groups as fallback.
 * Older runtimes get undefined so the caller omits the option and keeps Node's current default.
 */
export function preferredTlsCurve(version: string = process.versions.openssl): string | undefined {
  if (!runtimeSupportsPostQuantumTls(version)) return undefined;
  try {
    tls.createSecureContext({ ecdhCurve: POST_QUANTUM_TLS_CURVE });
    return POST_QUANTUM_TLS_CURVE;
  } catch {
    return undefined;
  }
}

function isUnsupportedAlgorithm(err: unknown): boolean {
  return err instanceof Error && (err.name === 'NotSupportedError' || /not supported|unsupported/i.test(err.message));
}

/** True when WebCrypto on this runtime can generate an ML-DSA key pair. */
export async function supportsPostQuantumSigning(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey({ name: POST_QUANTUM_SIGNING_ALGORITHM }, true, ['sign', 'verify']);
    return true;
  } catch (err) {
    if (isUnsupportedAlgorithm(err)) return false;
    throw err;
  }
}

/**
 * Generate a signing key pair with WebCrypto. Prefer ML-DSA-65 when the runtime offers it;
 * fall back to ECDSA P-256 (ES256) when it does not, or when explicitly asked for today's type.
 */
export async function generateSigningKeyPair(
  options: { preferPostQuantum?: boolean } = {},
): Promise<GeneratedSigningKeyPair> {
  if (options.preferPostQuantum !== false) {
    try {
      const pair = await crypto.subtle.generateKey(
        { name: POST_QUANTUM_SIGNING_ALGORITHM },
        true,
        ['sign', 'verify'],
      ) as CryptoKeyPair;
      return { algorithm: POST_QUANTUM_SIGNING_ALGORITHM, publicKey: pair.publicKey, privateKey: pair.privateKey };
    } catch (err) {
      if (!isUnsupportedAlgorithm(err)) throw err;
    }
  }
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  return { algorithm: CLASSIC_SIGNING_ALGORITHM, publicKey: pair.publicKey, privateKey: pair.privateKey };
}

/** Export a WebCrypto key to JWK and import it back, checking it survives serialization. */
export async function roundTripKey(key: CryptoKey): Promise<CryptoKey> {
  const jwk = await crypto.subtle.exportKey('jwk', key);
  return crypto.subtle.importKey('jwk', jwk, key.algorithm, key.extractable, key.usages);
}
