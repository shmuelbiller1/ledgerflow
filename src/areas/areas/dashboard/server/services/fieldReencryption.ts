/**
 * SEC-0d: the field re-encryption job. After a new FIELD_ENCRYPTION_KEY(_VN) is adopted, this
 * walks every collection that stores keyring-encrypted fields, decrypts each blob with the
 * keyring (any configured version) and re-encrypts it under the current version. Idempotent:
 * blobs already at the current version are skipped, so the job can be re-run until the report
 * says `stale: 0` and only then is the old variable retired (docs/runbooks/key-rotation.md).
 *
 * Dry-run by default: `dryRun: true` reports exactly what would change without writing.
 * Plaintext never appears in the report or in logs — only blob metadata and error messages.
 */
import type { Firestore } from '../db/firestore';
import { SecurityService } from '../../services/securityService';
import { currentKeyVersion, isBlobCurrent, parseBlobVersion } from '../../services/encryptionKeyring';

export interface ReencryptTarget {
  collection: string;
  field: string;
  /** What the field holds, for the runbook and the report only. */
  purpose: string;
}

/** Every field written through SecurityService.encryptSensitiveField (SEC-0d inventory). */
export const ENCRYPTED_FIELD_TARGETS: ReencryptTarget[] = [
  { collection: 'banks', field: 'access_token', purpose: 'Plaid bank access tokens' },
  { collection: 'integrationConnections', field: 'credentialsEncrypted', purpose: 'Integration credential vault payloads' },
  { collection: 'webhookSubscriptions', field: 'signingSecretEncrypted', purpose: 'Webhook signing secrets' },
  { collection: 'users', field: 'geminiApiKeyEncrypted', purpose: 'Personal Gemini API keys' },
];

export interface ReencryptReport {
  dryRun: boolean;
  fromVersion: number;
  toVersion: number;
  scannedDocs: number;
  encryptedFields: number;
  stale: number;
  reencrypted: number;
  skippedCurrent: number;
  /** Blobs rotated concurrently mid-run (left untouched; the next idempotent run skips them). */
  concurrent: number;
  failed: Array<{ collection: string; documentId: string; error: string }>;
  perTarget: Array<{ collection: string; field: string; purpose: string; encryptedFields: number; stale: number; reencrypted: number; skippedCurrent: number; concurrent: number; failed: number }>;
}

export interface ReencryptOptions {
  dryRun?: boolean;
  targets?: ReencryptTarget[];
  log?: (message: string) => void;
}

export async function reencryptEncryptedFields(db: Firestore, options: ReencryptOptions = {}): Promise<ReencryptReport> {
  const dryRun = options.dryRun ?? true;
  const targets = options.targets ?? ENCRYPTED_FIELD_TARGETS;
  const log = options.log ?? (() => {});
  const toVersion = currentKeyVersion();

  const report: ReencryptReport = {
    dryRun,
    fromVersion: toVersion, // replaced below once the first stale blob reveals the old version
    toVersion,
    scannedDocs: 0,
    encryptedFields: 0,
    stale: 0,
    reencrypted: 0,
    skippedCurrent: 0,
    concurrent: 0,
    failed: [],
    perTarget: [],
  };
  let observedOldVersion: number | null = null;

  for (const target of targets) {
    const perTarget = { collection: target.collection, field: target.field, purpose: target.purpose, encryptedFields: 0, stale: 0, reencrypted: 0, skippedCurrent: 0, concurrent: 0, failed: 0 };
    const snapshot = await db.collection(target.collection).get();
    for (const doc of snapshot.docs) {
      report.scannedDocs++;
      const data = (doc.data() || {}) as Record<string, unknown>;
      const value = data[target.field];
      if (typeof value !== 'string' || !value.startsWith('enc:')) continue;
      perTarget.encryptedFields++;
      report.encryptedFields++;

      const version = parseBlobVersion(value);
      if (version === null) {
        perTarget.failed++; report.failed.push({ collection: target.collection, documentId: doc.id, error: 'unrecognised blob shape (neither legacy nor versioned); left untouched' });
        continue;
      }
      if (version < toVersion) { perTarget.stale++; report.stale++; observedOldVersion = observedOldVersion === null ? version : Math.min(observedOldVersion, version); }
      if (isBlobCurrent(value)) { perTarget.skippedCurrent++; report.skippedCurrent++; continue; }

      try {
        const plain = SecurityService.decryptSensitiveField(value);
        const reencrypted = SecurityService.encryptSensitiveField(plain);
        if (isBlobCurrent(reencrypted)) {
          if (!dryRun) {
            // Serializable read-then-write: the fresh read and the update commit atomically, so a
            // rotation that commits anywhere inside the window makes this transaction fail (the
            // runner retries it, the retry sees the rotation's own already-current blob and skips)
            // instead of the write overwriting the rotation with a re-encryption of the old value.
            const MISMATCH = 'FIELD_CHANGED_DURING_MIGRATION';
            try {
              await db.runTransaction(async tx => {
                const fresh = await tx.get(doc.ref);
                const currentValue = ((fresh.data() || {}) as Record<string, unknown>)[target.field];
                if (currentValue !== value) throw new Error(MISMATCH);
                tx.update(doc.ref, { [target.field]: reencrypted });
              });
              perTarget.reencrypted++; report.reencrypted++;
              continue;
            } catch (err) {
              const message = (err as Error)?.message || '';
              if (message.includes(MISMATCH)) {
                // A mismatch is not a failure of this run: the rotation wrote an already-current
                // blob, which the next (idempotent) run simply skips — but it is counted so the
                // operator sees that this document changed hands mid-run. A mismatch and a genuine
                // failure are mutually exclusive outcomes; never reporting one as the other.
                perTarget.concurrent++; report.concurrent++;
              } else {
                // A genuine commit/decrypt failure (serialization conflict, lost connection, …):
                // counted as failed only, not as concurrent — a concurrent rotation neither caused
                // nor explains it, so an operator reading `concurrent > 0` must know the run raced,
                // and one reading `failed > 0` must know it actually failed.
                perTarget.failed++;
                report.failed.push({ collection: target.collection, documentId: doc.id, error: `commit failed: ${message.slice(0, 200)}` });
              }
              continue;
            }
          }
          perTarget.reencrypted++; report.reencrypted++;
        } else {
          perTarget.failed++; report.failed.push({ collection: target.collection, documentId: doc.id, error: 're-encryption did not land on the current version; left untouched' });
        }
      } catch (err) {
        perTarget.failed++;
        // Error messages carry blob metadata only — never plaintext or key material.
        report.failed.push({ collection: target.collection, documentId: doc.id, error: `decrypt/re-encrypt failed: ${(err as Error)?.message || 'unknown error'}` });
      }
    }
    report.perTarget.push(perTarget);
    log(`${dryRun ? '[dry-run] ' : ''}${target.collection}.${target.field}: ${perTarget.encryptedFields} encrypted, ${perTarget.reencrypted} re-encrypted, ${perTarget.skippedCurrent} already current, ${perTarget.failed} failed`);
  }

  report.fromVersion = observedOldVersion ?? toVersion;
  return report;
}
