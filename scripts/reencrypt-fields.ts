/**
 * SEC-0d: CLI wrapper for the field re-encryption job (docs/runbooks/key-rotation.md).
 *
 * Dry-run by default — prints the report and exits 0/1 without touching rows:
 *   npx tsx scripts/reencrypt-fields.ts
 * Apply (writes re-encrypted blobs):
 *   npx tsx scripts/reencrypt-fields.ts --apply
 *
 * Requires the server's database environment (DATABASE_URL/POSTGRES_URL and the keyring
 * variables). Never logs plaintext, keys, or connection strings.
 */
import { loadServerEnv } from '../src/server/config/env';
import { getDb } from '../src/server/db/firestore';
import { reencryptEncryptedFields } from '../src/server/services/fieldReencryption';

async function main(): Promise<void> {
  loadServerEnv();
  const apply = process.argv.includes('--apply');
  const report = await reencryptEncryptedFields(getDb(), { dryRun: !apply, log: m => console.log(m) });
  console.log(JSON.stringify({
    dryRun: report.dryRun,
    fromVersion: report.fromVersion,
    toVersion: report.toVersion,
    scannedDocs: report.scannedDocs,
    encryptedFields: report.encryptedFields,
    stale: report.stale,
    reencrypted: report.reencrypted,
    skippedCurrent: report.skippedCurrent,
    failed: report.failed,
  }, null, 2));
  if (report.failed.length > 0) {
    console.error(`Re-encryption finished with ${report.failed.length} failure(s); resolve them before retiring the old key.`);
    process.exitCode = 1;
  } else if (!apply && report.stale > 0) {
    console.log('Dry run only — re-run with --apply to write the re-encrypted fields.');
  }
}

main().catch(err => {
  console.error('Re-encryption job failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
