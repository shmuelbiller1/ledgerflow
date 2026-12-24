/**
 * Two people on one invoice or bill, on a real PostgreSQL (#1659, "Several people at once"):
 *   1. the entries of a save are worked out before they are written; if the document changed in between, they are another
 *      version's: a draft one person sent while another changed it was booked at the old amount, and one that was voided
 *      meanwhile stayed in the books;
 *   2. a form that was opened before a colleague's change does not put the old figures back unseen.
 * The figures are worked out by hand: 100.00 is the first amount, 250.00 the colleague's.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { getDb } from '../server/db/firestore';
import { commitPreparedDocumentPost, postDocument, prepareDocumentPost, type DocumentPostInput } from '../server/services/documentPostService';
import { isPostable } from '../lib/txFilters';
import type { Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const me = { uid: 'owner' } as never;
type Kind = 'invoices' | 'bills';

describe('two people on one document', { skip: !url }, () => {
  const books = async (run: (book: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
    process.env.DATABASE_URL = url;
    const db = new Firestore({ connectionString: url }), book = await open(db);
    try { await run(book); } finally {
      for (const table of await db.tables()) await db.pool.query(`delete from public."${table.replaceAll('"', '""')}" where data->>'workspaceId' = $1`, [book.ws]);
      await db.collection('workspaces').doc(book.ws).delete();
      await db.terminate();
      await getDb().terminate();
    }
  };
  async function open(db: Firestore) {
    const ws = `together_${crypto.randomUUID()}`;
    await db.collection('workspaces').doc(ws).set({ uid: 'owner', members: ['owner'], roles: {}, currency: 'USD' });
    for (const [id, name, type, category] of [['bank', 'Bank', 'asset', 'Cash & Cash Equivalents'], ['ar', 'Accounts Receivable', 'asset', 'Receivables'], ['ap', 'Accounts Payable', 'liability', 'Payables'], ['sales', 'Sales', 'income', 'Revenue'], ['paper', 'Paper', 'expense', 'Expenses']]) {
      await db.collection('chartAccounts').doc(`${ws}_${id}`).set({ workspaceId: ws, name, type, category });
    }
    const id = `${ws}_doc`;
    const input = (kind: Kind, action: 'create' | 'update', data: Record<string, unknown>, opened?: Record<string, unknown>): DocumentPostInput =>
      ({ collection: kind, docId: id, workspaceId: ws, action, data, ...(opened ? { opened } : {}) });
    const of = (kind: Kind, amountCents: number, status: string) => (kind === 'invoices'
      ? { customerId: 'cedar', customerName: 'Cedar Cafe', number: 'I-1', date: '2026-11-01', dueDate: '2026-12-01', status, amountCents, items: [{ description: 'Work', quantity: 1, rateCents: amountCents, amountCents }] }
      : { vendorId: 'mill', vendorName: 'Birch Mill', number: 'B-1', date: '2026-11-01', dueDate: '2026-12-01', status, amountCents, splits: [{ description: 'Paper', amountCents, accountId: `${ws}_paper` }] });
    return {
      db, ws, input, of,
      save: (kind: Kind, action: 'create' | 'update', data: Record<string, unknown>, opened?: Record<string, unknown>) => postDocument(db, me, input(kind, action, data, opened)),
      stored: async (kind: Kind) => (await db.collection(kind).doc(id).get()).data() as Record<string, unknown>,
      async owed(kind: Kind) {
        const rows = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => ({ id: d.id, ...d.data() }) as Transaction);
        const cents = rows.filter(isPostable).flatMap(e => e.lines || []).filter(l => l.accountId === `${ws}_${kind === 'invoices' ? 'ar' : 'ap'}`).reduce((sum, l) => sum + l.amountCents, 0);
        return kind === 'invoices' ? cents : 0 - cents;
      },
    };
  }
  /** One person's save is ready; before it is written the other's goes through. */
  const overtaken = async (book: Awaited<ReturnType<typeof open>>, mine: DocumentPostInput, theirs: DocumentPostInput) => {
    const ready = await prepareDocumentPost(book.db, me, mine);
    await postDocument(book.db, me, theirs);
    await assert.rejects(commitPreparedDocumentPost(book.db, me, ready), /changed or posted elsewhere/);
  };

  for (const kind of ['invoices', 'bills'] as const) {
    const [draft, live] = ['draft', kind === 'invoices' ? 'sent' : 'approved'];
    test(`${kind}: a draft is sent while a colleague changes it: the late one is refused and the books hold one version`, () => books(async book => {
      await book.save(kind, 'create', book.of(kind, 10000, draft));
      await overtaken(book, book.input(kind, 'update', { status: live }), book.input(kind, 'update', book.of(kind, 25000, draft)));
      assert.deepEqual([(await book.stored(kind)).status, await book.owed(kind)], [draft, 0], 'a draft, so nothing is owed yet');
      await book.save(kind, 'update', { status: live });
      assert.equal(await book.owed(kind), 25000);
    }));
    test(`${kind}: a draft is changed while a colleague sends it, or voids it`, () => books(async book => {
      await book.save(kind, 'create', book.of(kind, 10000, draft));
      await overtaken(book, book.input(kind, 'update', book.of(kind, 25000, draft)), book.input(kind, 'update', { status: live }));
      assert.deepEqual([(await book.stored(kind)).amountCents, await book.owed(kind)], [10000, 10000], 'it was sent at the first amount');
      await overtaken(book, book.input(kind, 'update', book.of(kind, 25000, live)), book.input(kind, 'update', { status: 'void' }));
      assert.deepEqual([(await book.stored(kind)).status, await book.owed(kind)], ['void', 0]);
    }));
    test(`${kind}: a form opened before a colleague's change does not put the old figures back`, () => books(async book => {
      await book.save(kind, 'create', book.of(kind, 10000, live));
      const opened = await book.stored(kind);
      await new Promise(resolve => { setTimeout(resolve, 150); }); // the versions are told apart from a tenth of a second on
      await book.save(kind, 'update', book.of(kind, 25000, live), opened);
      await assert.rejects(book.save(kind, 'update', { ...book.of(kind, 10000, live), notes: 'Call first' }, opened), /changed this (invoice|bill) after you opened it/);
      assert.deepEqual([(await book.stored(kind)).amountCents, await book.owed(kind)], [25000, 25000], 'the colleague’s amount stays');
      await book.save(kind, 'update', { ...book.of(kind, 30000, live) }, await book.stored(kind));
      assert.equal(await book.owed(kind), 30000, 'opened again, the change goes through');
    }));
    test(`${kind}: a change the form does not touch stops nobody, and neither does a caller that sends no opened copy`, () => books(async book => {
      await book.save(kind, 'create', book.of(kind, 10000, live));
      const opened = await book.stored(kind);
      await new Promise(resolve => { setTimeout(resolve, 150); });
      await book.save(kind, 'update', { metadata: { reminder: 'sent' } });
      await book.save(kind, 'update', { ...book.of(kind, 12000, live), metadata: { memo: 'October' } }, opened);
      assert.deepEqual([await book.owed(kind), (await book.stored(kind)).metadata], [12000, { reminder: 'sent', memo: 'October' }]);
      await book.save(kind, 'update', { amountCents: 10000, ...(kind === 'invoices' ? { items: opened.items } : { splits: opened.splits }) });
      assert.equal(await book.owed(kind), 10000);
    }));
  }
});
