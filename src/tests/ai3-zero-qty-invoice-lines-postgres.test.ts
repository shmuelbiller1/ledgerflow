/**
 * APW-14 with the real test database: an imported/legacy invoice whose amount sits in the document header
 * (`amountCents`) and has no usable lines still moves from draft to posted and writes its ledger entry.
 * Fictional data only.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { getDb } from '../server/db/firestore';
import { postDocument, type DocumentPostInput } from '../server/services/documentPostService';
import { isPostable } from '../lib/txFilters';
import type { Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const me = { uid: 'owner' } as never;

describe('APW-14 header-amount invoice on PostgreSQL', { skip: !url }, () => {
  test('an invoice with no usable lines but amountCents 123.45 posts from draft and writes one balanced entry', async () => {
    process.env.DATABASE_URL = url;
    const db = new Firestore({ connectionString: url });
    const ws = `apw14_header_${crypto.randomUUID()}`;
    const docId = `${ws}_inv`;
    try {
      await db.collection('workspaces').doc(ws).set({ uid: 'owner', members: ['owner'], roles: {}, currency: 'USD', timezone: 'UTC' });
      for (const [id, name, type, category] of [
        ['bank', 'Bank', 'asset', 'Cash & Cash Equivalents'],
        ['ar', 'Accounts Receivable', 'asset', 'Receivables'],
        ['sales', 'Sales', 'income', 'Revenue'],
      ]) {
        await db.collection('chartAccounts').doc(`${ws}_${id}`).set({ workspaceId: ws, name, type, category });
      }
      const input: DocumentPostInput = {
        collection: 'invoices', docId, workspaceId: ws, action: 'create',
        data: {
          customerId: 'alder', customerName: 'Alder Studio', number: 'INV-HEADER-1',
          date: '2026-11-01', dueDate: '2026-12-01', status: 'draft', amountCents: 12345, currency: 'USD',
          lines: [], items: [],
        },
      };
      await postDocument(db, me, input);
      const draft = (await db.collection('invoices').doc(docId).get()).data() as Record<string, unknown>;
      assert.equal(draft.status, 'draft');
      assert.equal(draft.amountCents, 12345);
      const before = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs;
      assert.equal(before.length, 0, 'a draft posts nothing');

      await postDocument(db, me, { ...input, action: 'update', data: { status: 'pending' } });
      const posted = (await db.collection('invoices').doc(docId).get()).data() as Record<string, unknown>;
      assert.deepEqual([posted.status, posted.amountCents], ['pending', 12345]);
      const entries = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs
        .map(row => ({ id: row.id, ...row.data() }) as Transaction)
        .filter(isPostable);
      assert.equal(entries.length, 1, 'posting wrote one ledger entry');
      const lines = entries[0].lines || [];
      const owed = lines.filter(line => line.accountId === `${ws}_ar`).reduce((sum, line) => sum + line.amountCents, 0);
      const sales = lines.filter(line => line.accountId === `${ws}_sales`).reduce((sum, line) => sum + line.amountCents, 0);
      assert.equal(owed, 12345, 'the customer owes the header amount in cents');
      assert.equal(sales, -12345, 'the sale is the same amount on the other side');
      assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0, 'debits equal credits');
    } finally {
      for (const table of await db.tables()) {
        await db.pool.query(`delete from public."${table.replaceAll('"', '""')}" where data->>'workspaceId' = $1`, [ws]).catch(() => {});
      }
      await db.collection('workspaces').doc(ws).delete();
      await db.terminate();
      await getDb().terminate();
    }
  });
});
