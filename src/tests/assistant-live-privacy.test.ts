import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { listRecords, redact, redactLiveReport } from '../server/services/sandboxTools';

test('live report redaction removes known sensitive keys recursively, not arbitrary text', () => {
  const result = redactLiveReport({ rows: [{ name: 'Vendor', bankDetails: { accountNumber: 'secret' }, contactTaxId: 'tax', BANK_ROUTING: 'routing', nested: { salaryCents: 123, safe: 'ok' } }], description: 'User-authored text is not classified' });
  assert.deepEqual(result, { rows: [{ name: 'Vendor', nested: { safe: 'ok' } }], description: 'User-authored text is not classified' });
});

test('live pagination never encodes a nested value as a cursor', async () => {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    get: async () => ({ docs: [
      { id: 'a', data: () => ({ workspaceId: 'w', name: { bankAccount: 'private' } }) },
      { id: 'b', data: () => ({ workspaceId: 'w', name: 'B' }) },
    ] }),
  };
  const db = { collection: () => query } as unknown as Firestore;
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', orderBy: { field: 'name' }, limit: 1 }, 'live-assistant'), /non-scalar/);
  await assert.rejects(listRecords(db, 'w', { collection: 'employees' }, 'live-assistant'), /Employee records are not available/);
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', fields: ['bankDetails'] }, 'live-assistant'), /field is not available/);
});

// #1029: the writer/sandbox read tools return whole documents, so the same bank/salary/tax keys must be
// gone there too — at any depth, in any letter case, and in the key spellings an export can carry.
test('#1029 the sandbox read path strips employee pay, direct-deposit and vendor banking/tax keys at any depth', () => {
  const result = redact({
    name: 'Acme', amountCents: 1000,
    employee: { salaryCents: 500000, hourlyRateCents: 2500, preTaxDeductionsCents: 10000, bankAccountNumber: '0123456', routingNumber: '021000021', iban: 'IL000000', swift: 'BOFAUS3N', nationalId: '123' },
    vendor: { contactTaxId: 'tax-1', taxNumber: 'T-9', vatNumber: 'V-1', EIN: '12-3456', BANK_ROUTING: 'r', bankDetails: { accountNumber: 'secret', sortCode: '00-00-00' } },
    nested: { deeper: { bankAccount: 'x', note: 'keep me' } },
    apiToken: 'never', passwordHash: 'never',
  });
  const text = JSON.stringify(result);
  for (const secret of ['500000', '2500', '10000', '0123456', '021000021', 'IL000000', 'BOFAUS3N', 'tax-1', 'T-9', 'V-1', '12-3456', 'secret', '00-00-00', 'never']) {
    assert.ok(!text.includes(`"${secret}"`), `the sandbox read result still carries ${secret}: ${text}`);
  }
  assert.match(text, /"amountCents":1000/, 'ordinary amounts are still readable');
  assert.match(text, /"note":"keep me"/, 'a free-text note is not treated as a classified field');
});
