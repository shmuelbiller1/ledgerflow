import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_RETENTION,
  MONTHLY_RETENTION,
  backupPeriod,
  canonicalJson,
  completeName,
  computeReceipt,
  createBackupId,
  evaluateDriveListing,
  inspectDriveListing,
  monthlyBackupDue,
  monthlyCandidateMatches,
  parseDrivePath,
  planRetention,
  payloadName,
  retentionCandidates,
  type DriveFileEntry,
  type PayloadKind,
} from '../../scripts/drive-backup-format';

const ID = '20261117T120000Z-0123456789ab';
const NOW = Date.parse('2026-11-17T13:00:00.000Z');
const HASHES: Record<PayloadKind, string> = {
  database: 'a'.repeat(64),
  storage: 'b'.repeat(64),
  manifest: 'c'.repeat(64),
};
const COMPLETE_HASH = 'd'.repeat(64);

function entriesFor(id = ID, period = backupPeriod(id), hashes = HASHES): DriveFileEntry[] {
  const receipt = computeReceipt(id, hashes);
  const files: DriveFileEntry[] = (['database', 'storage', 'manifest'] as const).map(kind => ({
    path: `${period}/${id}/${payloadName(kind, id, hashes[kind])}`,
    sha256: hashes[kind],
  }));
  files.push({
    path: `${period}/${id}/${completeName(id, receipt, COMPLETE_HASH)}`,
    sha256: COMPLETE_HASH,
  });
  return files;
}

test('canonical JSON pins code-unit ordering for mixed-case and non-ASCII keys', () => {
  const fixture = { é: 'accent', a: 'lower', B: 'upper' };
  assert.equal(canonicalJson(fixture), '{"B":"upper","a":"lower","é":"accent"}');
});

test('an existing completion receipt still validates with canonical code-unit ordering', () => {
  const existingReceipt = '07c2d4c68fb462cfc47dee98109598772456589279f9234aa2fe98c4e0b17b13';
  assert.equal(computeReceipt(ID, HASHES), existingReceipt);
  const existing = entriesFor();
  const complete = existing.at(-1)!;
  complete.path = `${backupPeriod(ID)}/${ID}/${completeName(ID, existingReceipt, COMPLETE_HASH)}`;
  const verified = evaluateDriveListing(existing, { nowMs: NOW });
  assert.equal(verified.ok, true);
  assert.equal(verified.candidate?.receipt, existingReceipt);
});

test('Drive format accepts a complete fresh backup only after every remote SHA-256 matches', () => {
  const structural = evaluateDriveListing(entriesFor().map(({ sha256: _sha256, ...entry }) => entry), {
    nowMs: NOW,
    requireChecksums: false,
  });
  assert.equal(structural.ok, true);
  assert.equal(structural.checksumVerified, false);
  assert.equal(structural.pitrEnabled, false);
  assert.equal(structural.restoreVerified, false);

  const verified = evaluateDriveListing(entriesFor(), { nowMs: NOW });
  assert.equal(verified.ok, true);
  assert.equal(verified.checksumVerified, true);
  assert.equal(verified.backupId, ID);
  assert.equal(verified.completedBackupCount, 1);
  assert.match(verified.reason, /PITR is not enabled/);
});

test('Drive verification fails closed for missing hashes, corruption, stale and future backups', () => {
  const withoutHashes = entriesFor().map(({ sha256: _sha256, ...entry }) => entry);
  assert.equal(evaluateDriveListing(withoutHashes, { nowMs: NOW }).ok, false);

  const corrupted = entriesFor();
  corrupted[0].sha256 = 'e'.repeat(64);
  const corruption = evaluateDriveListing(corrupted, { nowMs: NOW });
  assert.equal(corruption.ok, false);
  assert.match(corruption.reason, /checksum mismatch/);

  assert.equal(evaluateDriveListing(entriesFor(), { nowMs: NOW + 27 * 3600_000 }).ok, false);
  assert.equal(evaluateDriveListing(entriesFor(), { nowMs: NOW - 3 * 3600_000 }).ok, false);
});

test('Drive verification rejects interrupted, duplicate, mismatched and wrong-period folders', () => {
  const partial = entriesFor().slice(0, 2);
  const result = evaluateDriveListing(partial, { nowMs: NOW, requireChecksums: false });
  assert.equal(result.ok, false);
  assert.match(result.reason, /incomplete|malformed/);

  const duplicate = [...entriesFor(), entriesFor()[0]];
  assert.equal(evaluateDriveListing(duplicate, { nowMs: NOW, requireChecksums: false }).ok, false);

  const wrongPeriod = entriesFor(ID, '2026-11-18');
  assert.equal(evaluateDriveListing(wrongPeriod, { nowMs: NOW, requireChecksums: false }).ok, false);

  const receiptMismatch = entriesFor();
  const complete = receiptMismatch.at(-1)!;
  complete.path = complete.path.replace(/complete-.+-[a-f0-9]{64}-/, `complete-${ID}-${'f'.repeat(64)}-`);
  assert.equal(evaluateDriveListing(receiptMismatch, { nowMs: NOW, requireChecksums: false }).ok, false);
});

test('Drive parser binds rooted daily and monthly paths to the backup id', () => {
  const daily = entriesFor()[0].path;
  assert.equal(parseDrivePath(`daily/${daily}`)?.root, 'daily');
  const monthlyId = createBackupId(new Date('2026-11-01T01:02:03.000Z'), '0123456789ab');
  const monthly = entriesFor(monthlyId, backupPeriod(monthlyId, true));
  assert.equal(parseDrivePath(`monthly/${monthly[0].path}`)?.root, 'monthly');
  assert.equal(parseDrivePath(`monthly/${monthly[0].path}`)?.period, '2026-11');
});

test('remote roots reject cross-root and nested-root paths and invalid freshness inputs fail closed', () => {
  const daily = entriesFor();
  assert.equal(evaluateDriveListing(daily, { nowMs: NOW, root: 'daily' }).ok, true);
  const monthlyShaped = entriesFor(ID, '2026-11');
  assert.equal(evaluateDriveListing(monthlyShaped, { nowMs: NOW, root: 'daily', requireChecksums: false }).ok, false);
  const nested = daily.map(entry => ({ ...entry, path: `daily/${entry.path}` }));
  assert.equal(evaluateDriveListing(nested, { nowMs: NOW, root: 'daily', requireChecksums: false }).ok, false);
  assert.equal(planRetention(daily, false, ID, DAILY_RETENTION, 'daily').refused, false);
  assert.equal(planRetention(monthlyShaped, false, ID, DAILY_RETENTION, 'daily').refused, true);
  const malformedOnly = evaluateDriveListing([{ path: 'README.txt' }], { nowMs: NOW, root: 'monthly', requireFreshness: false });
  assert.match(malformedOnly.reason, /malformed/);
  assert.equal(planRetention([...daily, { path: 'README.txt' }], false, ID, DAILY_RETENTION, 'daily').refused, true);

  const monthlyId = createBackupId(new Date('2026-11-01T01:02:03.000Z'), '0123456789ab');
  const monthly = entriesFor(monthlyId, backupPeriod(monthlyId, true));
  assert.equal(evaluateDriveListing(monthly, { nowMs: NOW, root: 'monthly', requireFreshness: false }).ok, true);
  assert.equal(evaluateDriveListing(monthly, { nowMs: Date.parse('2026-11-01T00:00:00.000Z'), root: 'monthly', requireFreshness: false }).ok, false);
  assert.equal(evaluateDriveListing(daily, { nowMs: Number.NaN }).ok, false);
  assert.equal(evaluateDriveListing(daily, { nowMs: NOW, maxAgeHours: 0 }).ok, false);
  assert.equal(evaluateDriveListing(daily, { nowMs: NOW, maxAgeHours: Number.NaN }).ok, false);
  assert.equal(monthlyCandidateMatches(monthly[0] ? evaluateDriveListing(monthly, { nowMs: NOW, root: 'monthly', requireFreshness: false }).candidate : undefined, Number.NaN), false);
});

test('retention selects only complete receipt-bound groups and never partial folders', () => {
  const oldId = '20261001T120000Z-000000000001';
  const newerId = '20261102T120000Z-000000000002';
  const partialId = '20261103T120000Z-000000000003';
  const entries = [
    ...entriesFor(oldId),
    ...entriesFor(newerId),
    ...entriesFor(partialId).slice(0, 3),
    ...entriesFor('20261004T120000Z-000000000004'),
  ];
  // An unknown file makes its folder ineligible even if the four known files exist.
  entries.push({ path: `${backupPeriod('20261004T120000Z-000000000004')}/20261004T120000Z-000000000004/unknown.age` });
  const candidates = retentionCandidates(entries);
  assert.deepEqual(candidates.map(candidate => candidate.id), [newerId, oldId]);
  assert.equal(retentionCandidates(entriesFor(oldId), true).length, 0);
  assert.equal(DAILY_RETENTION, 30);
  assert.equal(MONTHLY_RETENTION, 13);
});

test('backup ids reject normalized invalid dates and private-key-shaped values', () => {
  assert.throws(() => createBackupId(new Date('not-a-date'), '0123456789ab'));
  assert.equal(parseDrivePath(`2026-11-17/not-a-backup-id/${payloadName('database', ID, HASHES.database)}`), null);
  assert.throws(() => payloadName('database', ID, 'AGE-SECRET-KEY-1TEST'));
});

test('nested and unknown files invalidate a folder instead of being hidden from verification', () => {
  const nested = [...entriesFor(), { path: `${backupPeriod(ID)}/${ID}/nested/unknown.age` }];
  const nestedResult = evaluateDriveListing(nested, { nowMs: NOW, requireChecksums: false });
  assert.equal(nestedResult.ok, false);
  assert.match(nestedResult.reason, /malformed|incomplete/i);
  assert.equal(retentionCandidates(nested).length, 0);

  const unknownAtRoot = [{ path: 'README.txt' }, ...entriesFor()];
  assert.equal(evaluateDriveListing(unknownAtRoot, { nowMs: NOW, requireChecksums: false }).ok, false);
  assert.equal(inspectDriveListing(unknownAtRoot).issues.length > 0, true);
});

test('retention plan keeps the verified current backup and leaves invalid folders alone', () => {
  const oldest = '20260901T120000Z-000000000001';
  const middle = '20261001T120000Z-000000000002';
  const current = '20261101T120000Z-000000000003';
  const partial = '20261102T120000Z-000000000004';
  const entries = [
    ...entriesFor(oldest),
    ...entriesFor(middle),
    ...entriesFor(current),
    ...entriesFor(partial).slice(0, 2),
  ];
  const plan = planRetention(entries, false, current, 2);
  assert.equal(plan.refused, false);
  assert.deepEqual(plan.keep.map(candidate => candidate.id), [current, middle]);
  assert.deepEqual(plan.remove.map(candidate => candidate.id), [oldest]);
  assert.equal(plan.warnings.some(warning => warning.includes(partial)), true);
  assert.equal(plan.remove.some(candidate => candidate.id === partial), false);

  const refused = planRetention(entries, false, oldest, 2);
  assert.equal(refused.refused, true);
  assert.equal(refused.remove.length, 0);
});

test('monthly freshness requires a matching current-month copy once a daily backup exists', () => {
  const dailyId = '20261102T120000Z-000000000005';
  const previousMonthlyId = '20261001T120000Z-000000000006';
  const daily = evaluateDriveListing(entriesFor(dailyId), { nowMs: NOW, requireChecksums: false }).candidate!;
  const previousMonthly = evaluateDriveListing(entriesFor(previousMonthlyId, backupPeriod(previousMonthlyId, true)), {
    nowMs: NOW,
    requireChecksums: false,
    requireFreshness: false,
  }).candidate!;
  assert.equal(monthlyBackupDue(NOW, daily), true);
  assert.equal(monthlyCandidateMatches(previousMonthly, NOW), false);
  const currentMonthlyId = '20261102T120000Z-000000000007';
  const currentMonthly = evaluateDriveListing(entriesFor(currentMonthlyId, backupPeriod(currentMonthlyId, true)), {
    nowMs: NOW,
    requireChecksums: false,
    requireFreshness: false,
  }).candidate!;
  assert.equal(monthlyCandidateMatches(currentMonthly, NOW), true);
});
