import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Runner } from '../server/db/pg/sql';
import type { Firestore } from '../server/db/firestore';
import { shapeAgentToolResult } from '../server/services/assistantFieldPolicy';
import { getRecord, listRecords, READ_COLLECTIONS, redact, searchRecords } from '../server/services/sandboxTools';
import { storedSandboxProposal } from '../server/services/storedSandboxProposal';

// A fake data layer: records the fields it was asked to filter or sort by and returns the given rows.
function fakeDb(rows: Array<Record<string, unknown>>) {
  const asked: string[] = [];
  const query = {
    where: (field: string) => { asked.push(field); return query; },
    orderBy: (field: unknown) => { asked.push(String(field)); return query; },
    limit: () => query, startAfter: () => query,
    count: () => ({ get: async () => ({ data: () => ({ count: rows.length }) }) }),
    get: async () => ({ docs: rows.map(({ id, ...data }) => ({ id: String(id), data: () => data })) }),
  };
  const doc = () => ({ get: async () => ({ exists: true, id: 'r1', data: () => rows[0] }) });
  return { db: { collection: () => ({ ...query, doc }) } as unknown as Firestore, asked };
}

const PARTIES = ['customers', 'vendors', 'employees'];
const row = {
  id: 'r1', workspaceId: 'w', name: 'Workshop chairs', number: 'B-1', amountCents: 12500, currency: 'USD',
  fileUrl: 'data:application/pdf;base64,FILE-SECRET', file_urls: ['https://files.example.test/FILE-SECRET'], receiptUrl: 'https://files.example.test/FILE-SECRET',
  workpapers: [{ note: 'PAPER-SECRET' }],
  metadata: {
    type: 'bill', memo: 'Chairs for the front desk', ocrText: 'SCAN-SECRET', importedIban: 'BANK-SECRET', vatNumber: 'TAX-SECRET', stripeSessionId: 'PAY-SECRET',
    lines: [{ description: 'Chair', quantity: 2, rateCents: 6250, amountCents: 12500, supplierIban: 'BANK-SECRET' }],
  },
  lines: [{ accountId: 'a1', amountCents: 12500, metadata: { type: 'line', importedIban: 'BANK-SECRET' } }],
};

describe('#1470 C05: what the sandbox read tools send out', () => {
  test('no read collection returns a stored file, scanned text or unreviewed metadata', async () => {
    for (const collection of READ_COLLECTIONS) {
      const outputs = [
        await listRecords(fakeDb([row]).db, 'w', { collection }),
        await getRecord(fakeDb([row]).db, 'w', { collection, id: 'r1' }),
        await searchRecords(fakeDb([row]).db, 'w', { text: 'r1', collections: [collection] }),
      ];
      for (const out of outputs) {
        const text = JSON.stringify(out);
        assert.ok(text.includes('"r1"'), `${collection} still answers`);
        assert.ok(!text.includes('SECRET'), `${collection}: ${text}`);
      }
    }
  });

  test('an ordinary bill keeps its own figures, memo and lines', async () => {
    const { record } = await getRecord(fakeDb([row]).db, 'w', { collection: 'bills', id: 'r1' });
    assert.deepEqual(record, {
      id: 'r1', workspaceId: 'w', name: 'Workshop chairs', number: 'B-1', amountCents: 12500, currency: 'USD',
      metadata: { type: 'bill', memo: 'Chairs for the front desk', lines: [{ description: 'Chair', quantity: 2, rateCents: 6250, amountCents: 12500 }] },
      lines: [{ accountId: 'a1', amountCents: 12500, metadata: { type: 'line' } }],
    });
  });

  test('metadata that is not an object is dropped rather than returned', () => {
    for (const metadata of ['BANK-SECRET', ['BANK-SECRET'], [{ type: 'BANK-SECRET' }], 7, null]) assert.deepEqual(redact({ id: 'x', metadata }), { id: 'x' });
  });

  test('a hidden field cannot be filtered, sorted, counted or selected, in any spelling', async () => {
    const hidden = ['fileUrl', 'file_urls', 'receiptUrl', 'workpapers', 'ocrText', 'metadata', 'metadata.ocrText', 'metadata.vatNumber', 'metadata.importedIban',
      'metadata.lines', 'metadata.lines.supplierIban', 'metadata.type.x', 'MetaData.importedIban', 'lines.metadata.importedIban', 'metadata.metadata.type'];
    for (const collection of READ_COLLECTIONS) {
      for (const field of hidden) {
        for (const attempt of [
          { collection, where: [{ field, op: '==', value: 'x' }], count: true },
          { collection, orderBy: { field } },
          { collection, fields: [field] },
        ]) {
          const { db, asked } = fakeDb([row]);
          await assert.rejects(listRecords(db, 'w', attempt), /not readable|Invalid|invalid/, `${collection} ${JSON.stringify(attempt)}`);
          assert.deepEqual(asked, [], 'the refused field never reached the data layer');
        }
      }
    }
  });

  test('a reviewed metadata key can still be filtered and selected on a book record', async () => {
    for (const collection of READ_COLLECTIONS.filter(name => !PARTIES.includes(name))) {
      const { db, asked } = fakeDb([row]);
      await listRecords(db, 'w', { collection, where: [{ field: 'metadata.type', op: '==', value: 'bill' }], fields: ['id', 'metadata.memo'] });
      assert.ok(asked.includes('metadata.type'), collection);
    }
  });

  test('search does not match inside hidden fields', async () => {
    for (const text of ['SCAN-SECRET', 'FILE-SECRET', 'BANK-SECRET', 'PAPER-SECRET']) {
      const found = await searchRecords(fakeDb([row]).db, 'w', { text, collections: ['bills', 'documents'] });
      assert.deepEqual(found.matches, [], text);
    }
  });

  test('a stored proposal preview is shaped by the same rule', async () => {
    const preview = { title: 'Add bill', lines: row.lines, accounts: [], effectiveDate: '2026-10-01', entityId: 'r1', provisionalNumber: null, effects: [{ after: row }] };
    const runner = { query: async () => ({ rows: [{ expiresAt: '2026-10-02T00:00:00Z', stepId: 's1', command: 'bill.create', position: 0, state: 'pending', failureReason: null, preview }] }) } as unknown as Runner;
    const text = JSON.stringify(await storedSandboxProposal(runner, { id: 'b', workspaceId: 'w', personId: 'p' }, true));
    assert.match(text, /Add bill/);
    assert.ok(!text.includes('SECRET'), text);
  });

  test('a budget report sends the account and its figures only', () => {
    const figures = { accountId: 'a1', accountCode: '6100', accountName: 'Supplies', budget: 50000, actual: 12500, variance: 37500, percent: 25 };
    assert.deepEqual(shapeAgentToolResult('run_report', { reportRows: [{ ...figures, notes: 'NOTE-SECRET', metadata: { iban: 'BANK-SECRET' } }, 'SECRET'] }), { reportRows: [figures] });
  });
});
