/**
 * A payment received with no document to apply it to (a deposit) is in the books' currency. Its currency was left
 * unset, and the minor-unit conversion read an unset currency as two decimals: in yen books (0 decimals) ¥10,000
 * received posted ¥100 to cash, and in KWD books (3 decimals) 10.000 KWD posted 100.000. Found by the SEC-11
 * restore proof run in JPY and KWD books. Worked by hand, in each books' own minor units:
 *  - USD: 10,000 (100.00) received → cash +10,000, receivable −10,000, unapplied 10,000 (base 10,000);
 *  - JPY: 10,000 (¥10,000) received → cash +10,000, receivable −10,000, base 10,000 (was 100);
 *  - KWD: 10,000 (10.000) received → cash +10,000, receivable −10,000, base 10,000 (was 100,000).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/pgFirestore';

const url = process.env.LF_TEST_DATABASE_URL;

describe('an unapplied payment posts its amount in the books\' currency', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const books = ['USD', 'JPY', 'KWD'] as const;
  const ws = (c: string) => `ws_unapplied_${c.toLowerCase()}_${tag}`;
  let db: Firestore;
  let svc: typeof import('../server/services/paymentService');

  before(async () => {
    process.env.DATABASE_URL = url;
    svc = await import('../server/services/paymentService');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    for (const c of books) {
      await db.collection('workspaces').doc(ws(c)).set({ uid: 'owner-1', name: `${c} books`, currency: c, members: ['owner-1'], timezone: 'UTC' });
      await db.collection('chartAccounts').doc(`${ws(c)}_bank`).set({ workspaceId: ws(c), uid: 'owner-1', name: 'Bank', type: 'asset', category: 'Cash' });
      await db.collection('chartAccounts').doc(`${ws(c)}_ar`).set({ workspaceId: ws(c), uid: 'owner-1', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' });
    }
  });

  after(async () => {
    for (const c of books) {
      for (const table of ['transactions', 'payments', 'chartAccounts', 'auditLogs', 'numberingSeries', 'outboxEvents', 'paymentAllocations', 'allocationOperations']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws(c)]).catch(() => undefined);
      }
      await db.pool.query('delete from public.workspaces where id = $1', [ws(c)]);
    }
  });

  for (const c of books) {
    it(`${c} books: 10,000 minor units received with nothing to apply posts 10,000`, async () => {
      const result = await svc.createPaymentAtomic(db, {
        workspaceId: ws(c), uid: 'owner-1', paymentDate: '2026-10-10', amountCents: 10000,
        cashAccountId: `${ws(c)}_bank`, offsetAccountId: `${ws(c)}_ar`, customerId: 'acme', entityName: 'Acme', allocations: [],
      });
      assert.equal(result.payment.currency, c, 'the payment is in the books\' currency');
      assert.equal(result.payment.unappliedCents, 10000);
      assert.equal(result.payment.unappliedBaseCents, 10000, 'the unapplied part, in the books\' minor units');
      const entry = result.ledgerTransaction as { lines: Array<{ accountId: string; amountCents: number }> };
      const lines = Object.fromEntries(entry.lines.map(l => [l.accountId, l.amountCents]));
      assert.equal(lines[`${ws(c)}_bank`], 10000, 'cash');
      assert.equal(lines[`${ws(c)}_ar`], -10000, 'receivable (customer advance)');
    });
  }
});
