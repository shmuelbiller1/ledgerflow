/** #1620: a search reads all records of a kind, not the first page of them, and says so when books are larger than one search. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/pgFirestore';
import { searchRecords } from '../server/services/sandboxTools';

const ws = `search-large-${process.pid}-${Date.now()}`;

describe('search in large books', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const COUNT = 1_203;
  let db: Firestore;
  const idOf = (n: number) => `${ws}-${String(n).padStart(5, '0')}`;
  const inBatches = async (write: (batch: ReturnType<Firestore['batch']>, n: number) => void) => {
    for (let from = 0; from < COUNT; from += 400) {
      const batch = db.batch();
      for (let n = from; n < Math.min(COUNT, from + 400); n++) write(batch, n);
      await batch.commit();
    }
  };
  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 4 });
    await inBatches((batch, n) => batch.set(db.collection('customers').doc(idOf(n)), { workspaceId: ws, name: n === COUNT - 1 ? 'Zennor Pottery' : `Client ${n}` }));
  });
  after(async () => { await inBatches((batch, n) => batch.delete(db.collection('customers').doc(idOf(n)))); await db.terminate(); });

  for (const policy of ['partner', 'live-assistant', 'sandbox'] as const) {
    test(`the last of ${COUNT} customers is found (${policy})`, async () => {
      const found = await searchRecords(db, ws, { text: 'zennor', collections: ['customers'] }, policy);
      assert.deepEqual(found.matches.map(m => [m.id, m.matched]), [[idOf(COUNT - 1), 'name']]);
      assert.equal(found.notAllSearched, undefined, 'all of them were read');
    });
  }

  test('each record is looked at once, and the answer stops at the number asked for', async () => {
    const all = await searchRecords(db, ws, { text: 'client 11', collections: ['customers'], limit: 100 }, 'partner');
    assert.equal(all.matches.length, 100);
    assert.equal(new Set(all.matches.map(m => m.id)).size, 100);
    const none = await searchRecords(db, ws, { text: 'not here at all', collections: ['customers'] }, 'partner');
    assert.deepEqual([none.matches, none.notAllSearched], [[], undefined]);
  });
});

/** Only what a search asks of the database: the records of a kind in the order of their ids. */
function booksOf(sizes: Record<string, number>, names: Record<string, string>) {
  const query = (kind: string, after = -1, limit = Infinity): unknown => ({
    where: () => query(kind, after, limit), orderBy: () => query(kind, after, limit),
    startAfter: (id: string) => query(kind, Number(id), limit), limit: (n: number) => query(kind, after, n),
    get: () => {
      const count = Math.max(0, Math.min(limit, (sizes[kind] ?? 0) - after - 1));
      const docs = Array.from({ length: count }, (_, i) => ({ id: String(after + 1 + i).padStart(6, '0'), data: () => ({ workspaceId: ws, name: names[kind] ?? 'Other' }) }));
      return Promise.resolve({ docs, empty: docs.length === 0 });
    },
  });
  return { collection: (kind: string) => query(kind) } as unknown as Firestore;
}

describe('search in books larger than one search', () => {
  test('long lists leave room for the short ones after them, and only lists that were cut are named', async () => {
    const books = booksOf({ invoices: 12_000, bills: 10_000, payments: 11_000, transactions: 40_000, chartAccounts: 1 }, { chartAccounts: 'Zennor rent' });
    const found = await searchRecords(books, ws, { text: 'zennor rent', collections: ['invoices', 'bills', 'payments', 'transactions', 'chartAccounts'] }, 'partner');
    assert.deepEqual(found.matches.map(m => m.collection), ['chartAccounts']);
    assert.deepEqual(found.notAllSearched, ['invoices', 'payments', 'transactions'], 'exactly 10,000 bills were all read');
  });
});
