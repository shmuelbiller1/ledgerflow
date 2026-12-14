/**
 * Field-encryption keyring (SEC-0d): versioned AES-256-GCM keys for
 * `SecurityService.encryptSensitiveField` / `decryptSensitiveField`.
 *
 * Why: the historical code derived THE encryption key from `SYSTEM_SALT` — the same secret
 * that stamps forensic/audit hashes and pseudonymises deleted people. Rotating SYSTEM_SALT
 * silently made every stored ciphertext undecryptable, and audit secrets were one and the
 * same as the bank-token key (no key separation). The keyring splits the two purposes:
 *
 *   v1 (legacy, implicit): `enc:<iv>:<tag>:<payload>` blobs, keyed sha256(SYSTEM_SALT) or
 *      sha256(ENCRYPTION_SECRET) — exactly what the old code produced. Kept decrypt-only
 *      unless no versioned key exists at all, so existing deployments keep working.
 *   v2: `enc:v2:<iv>:<tag>:<payload>`, keyed sha256(FIELD_ENCRYPTION_KEY).
 *   vN (N >= 3): `enc:vN:<iv>:<tag>:<payload>`, keyed sha256(FIELD_ENCRYPTION_KEY_VN).
 *
 * The current encrypt version is the highest configured version (v2 and up). Rotation =
 * set the next variable, deploy, run `scripts/reencrypt-fields.ts` (dry-run, then apply),
 * and only then retire the old variable (docs/runbooks/key-rotation.md). SYSTEM_SALT
 * remains purely the forensic/audit salt and plays no part once a versioned key exists.
 */
import crypto from 'crypto';

export const LEGACY_KEY_VERSION = 1;
/** Smallest version the keyring will ever pick for new ciphertexts. */
export const FIRST_VERSIONED_KEY = 2;
/** Historical test fallback: the old code generated this key in tests with no env set. */
const LEGACY_TEST_FALLBACK = 'test-ledgerflow-secure-key-32b';
/** Versioned secrets must be at least this long; weak secrets fail closed instead of silently deriving. */
export const MIN_VERSIONED_SECRET_LENGTH = 32;

const deriveKey = (secret: string): Buffer => crypto.createHash('sha256').update(secret).digest();
/**\n * #1316 L4: only an exact `FIELD_ENCRYPTION_KEY_V<digits>` name is a key version. `parseInt('3_PENDING')` is 3, so a\n * staged `FIELD_ENCRYPTION_KEY_V3_PENDING` used to make v3 "current" while `FIELD_ENCRYPTION_KEY_V3` was unset, and\n * every encrypted write then failed inside the cipher.\n */\nconst VERSIONED_KEY_NAME = /^FIELD_ENCRYPTION_KEY_V(\\d+)$/;

function versionSecret(version: number): string | undefined {
  if (version === FIRST_VERSIONED_KEY) return process.env.FIELD_ENCRYPTION_KEY;
  return process.env[`FIELD_ENCRYPTION_KEY_V${version}`];
}

function versionKey(version: number): Buffer | undefined {
  const secret = versionSecret(version);
  if (!secret) return undefined;
  if (secret.length < MIN_VERSIONED_SECRET_LENGTH) {
    throw new Error(
      `FIELD_ENCRYPTION_KEY${version === FIRST_VERSIONED_KEY ? '' : `_V${version}`} must be at least ` +
      `${MIN_VERSIONED_SECRET_LENGTH} characters; refusing to derive a field-encryption key from a short secret.`,
    );
  }
  return deriveKey(secret);
}

/** Highest configured version (FIRST_VERSIONED_KEY and up), or LEGACY_KEY_VERSION when none is set. */
export function currentKeyVersion(): number {
  // Gaps are normal: the runbook retires the previous version's variable once its blobs are
  // migrated, so version discovery must skip retired numbers instead of stopping at the first
  // miss (a stop would silently fall back to the legacy SYSTEM_SALT-derived key). Versions are
  // discovered from the environment's own names, so any V<N> is honoured, not a fixed ceiling.
  let highest = LEGACY_KEY_VERSION;
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || value === '') continue;
    if (name === 'FIELD_ENCRYPTION_KEY') highest = Math.max(highest, FIRST_VERSIONED_KEY);
    else {
      const match = VERSIONED_KEY_NAME.exec(name);
      const n = match ? Number(match[1]) : Number.NaN;
      if (Number.isSafeInteger(n) && n >= FIRST_VERSIONED_KEY) highest = Math.max(highest, n);
    }
  }
  return highest;
}

/**
 * The key new ciphertexts are encrypted with: the current version's key, or — on a deployment
 * that has not adopted the keyring yet — the first legacy candidate (the historical behavior,
 * byte for byte).
 */
export function currentEncryptKey(): { version: number; key: Buffer } {
  const version = currentKeyVersion();
  if (version >= FIRST_VERSIONED_KEY) {
    const key = versionKey(version);
    // a clear configuration error, never `undefined` handed to the cipher (#1316 L4): v2 is read from
    // FIELD_ENCRYPTION_KEY, so a lone FIELD_ENCRYPTION_KEY_V2 names a version whose secret is not set
    if (!key) {
      throw new Error(
        `Field encryption is misconfigured: key version v${version} is the highest configured, but ` +
        `FIELD_ENCRYPTION_KEY${version === FIRST_VERSIONED_KEY ? '' : `_V${version}`} is not set.`,
      );
    }
    return { version, key };
  }
  return { version: LEGACY_KEY_VERSION, key: legacyDecryptCandidates()[0] };
}

/**
 * Legacy (unversioned) blobs carry no key id, so decryption tries the historical candidates in
 * order; AES-GCM's auth tag proves which one is right. Order matches the old
 * `SYSTEM_SALT || ENCRYPTION_SECRET` preference, plus the historical test-only fallback last.
 */
export function legacyDecryptCandidates(): Buffer[] {
  const candidates: Buffer[] = [];
  if (process.env.SYSTEM_SALT) candidates.push(deriveKey(process.env.SYSTEM_SALT));
  if (process.env.ENCRYPTION_SECRET && process.env.ENCRYPTION_SECRET !== process.env.SYSTEM_SALT) {
    candidates.push(deriveKey(process.env.ENCRYPTION_SECRET));
  }
  if (process.env.NODE_ENV === 'test' && candidates.length === 0) {
    candidates.push(deriveKey(LEGACY_TEST_FALLBACK));
  }
  if (candidates.length === 0) {
    throw new Error(
      'No decryption key is configured for legacy encrypted fields: set SYSTEM_SALT (legacy) or ' +
      'FIELD_ENCRYPTION_KEY (versioned). Refusing to guess.',
    );
  }
  return candidates;
}

/** The single key for a versioned blob. A configured-but-absent key fails closed with a safe message. */
export function keyForVersion(version: number): Buffer {
  if (version === LEGACY_KEY_VERSION) return legacyDecryptCandidates()[0];
  const key = versionKey(version);
  if (!key) {
    throw new Error(
      `Encrypted field uses key version v${version}, which is not configured on this deployment ` +
      `(set FIELD_ENCRYPTION_KEY${version === FIRST_VERSIONED_KEY ? '' : `_V${version}`}).`,
    );
  }
  return key;
}

/**
 * PQ-5: the cipher a blob was written with. Versioned writes name it (`enc:vN:aes256gcm:iv:tag:payload`) so a
 * future cipher can be added beside it; blobs without a name are AES-256-GCM, the only cipher ever used.
 */
export const FIELD_CIPHER = 'aes256gcm';
const KNOWN_CIPHERS = new Set([FIELD_CIPHER]);

export type ParsedBlob = { version: number; cipher: string; named: boolean; iv: string; tag: string; payload: string };

/**
 * Reads the three blob shapes: legacy `enc:iv:tag:payload` (version 1), `enc:vN:iv:tag:payload`, and
 * `enc:vN:<cipher>:iv:tag:payload`. Anything else is null. The cipher is returned as written; callers
 * refuse one they do not know.
 */
export function parseBlob(cipherText: string): ParsedBlob | null {
  const parts = cipherText.split(':');
  if (parts[0] !== 'enc') return null;
  if (parts.length === 4) return { version: LEGACY_KEY_VERSION, cipher: FIELD_CIPHER, named: false, iv: parts[1], tag: parts[2], payload: parts[3] };
  if (!/^v\d+$/.test(parts[1] ?? '')) return null;
  const version = Number.parseInt(parts[1].slice(1), 10);
  if (parts.length === 5) return { version, cipher: FIELD_CIPHER, named: false, iv: parts[2], tag: parts[3], payload: parts[4] };
  if (parts.length === 6 && /^[a-z0-9]+$/.test(parts[2])) return { version, cipher: parts[2], named: true, iv: parts[3], tag: parts[4], payload: parts[5] };
  return null;
}

export function isKnownCipher(cipher: string): boolean {
  return KNOWN_CIPHERS.has(cipher);
}

/** The blob's key version (1 for the legacy shape), else null. */
export function parseBlobVersion(cipherText: string): number | null {
  return parseBlob(cipherText)?.version ?? null;
}

/**
 * True when the blob is already in the shape new writes use: the current key version and, for a versioned
 * key, the cipher named. A versioned blob without the name is re-encrypted by the re-encryption job.
 */
export function isBlobCurrent(cipherText: string): boolean {
  const blob = parseBlob(cipherText);
  if (!blob || blob.version !== currentKeyVersion()) return false;
  return blob.version === LEGACY_KEY_VERSION || (blob.named && blob.cipher === FIELD_CIPHER);
}
