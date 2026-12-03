/**
 * Audit BR-04 (reconciliation review, 22 Nov 2026, PR #1002), server side, as an acceptance test.
 * The UI auto-matcher already compares the cash leg (audit-br04-auto-match-cash-leg.test.tsx); the
 * server must refuse the same mismatch from a crafted request: a $100 bank line cannot be matched to an
 * entry whose bank leg moved only $20 (the other $80 went to A/R), even though the entry totals $100.
 * The exact $100 movement still matches. Real /transactions/reconcile route on isolated Postgres.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { auditDbValid, cleanupAuditWorkspace, startAuditApp, type ChartAcc } from './helpers/auditTestApp';

const accounts: ChartAcc[] = [
  { key: 'bank', name: 'bank', type: 'asset', category: 'Cash' },
  { key: 'ar', name: 'ar', type: 'asset', category: 'Receivables' },
  { key: 'sales', name: 'sales', type: 'revenue', category: 'Revenue' },
];

describe('audit BR-04: the server matches a bank line to a movement of its amount', { skip: !auditDbValid && 'dedicated local audit database required' }, () => {
  test('a $100 line is refused against a $20 bank leg and accepted against a $100 one', async () => {
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    const app = await startAuditApp('br04s', accounts, [['/api/v1/transactions', transactionRouter]]);
    const { db, ws, id } = app;
    const entry = (key: string, bankCents: number) => db.collection('transactions').doc(id(key)).set({
      id: id(key), workspaceId: ws, uid: 'audit-owner', date: '2026-05-01', description: 'Acme service', status: 'completed', type: 'actual',
      currency: 'USD', exchangeRate: 1, totalAmountCents: 10000,
      lines: [{ accountId: id('bank'), amountCents: bankCents }, ...(bankCents < 10000 ? [{ accountId: id('ar'), amountCents: 10000 - bankCents }] : []), { accountId: id('sales'), amountCents: -10000 }],
    });
    const match = (entryKey: string) => fetch(`${app.base}/api/v1/transactions/reconcile`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: ws, operations: [
        { type: 'updateBankLine', id: id('line'), data: { status: 'matched', matchedTransactionId: id(entryKey) } },
        { type: 'updateTransaction', id: id(entryKey), data: { status: 'reconciled' } },
      ] }),
    });
    try {
      await db.collection('bankLines').doc(id('line')).set({ workspaceId: ws, accountId: id('bank'), date: '2026-05-01', description: 'Acme service', status: 'pending', amountCents: 10000, currency: 'USD' });
      await entry('partial', 2000);
      await entry('full', 10000);

      const refused = await match('partial');
      assert.equal(refused.status, 400, JSON.stringify(await refused.clone().json()));
      assert.match(JSON.stringify(await refused.json()), /not the bank line's amount/);
      assert.equal((await db.collection('bankLines').doc(id('line')).get()).data()?.status, 'pending', 'the line stays unmatched');
      assert.equal((await db.collection('transactions').doc(id('partial')).get()).data()?.status, 'completed', 'the entry is not reconciled');

      const accepted = await match('full');
      assert.equal(accepted.status, 200, JSON.stringify(await accepted.json()));
      const line = (await db.collection('bankLines').doc(id('line')).get()).data();
      assert.deepEqual([line?.status, line?.matchedTransactionId], ['matched', id('full')]);
    } finally {
      await app.close();
      await cleanupAuditWorkspace(db, ws);
    }
  });
});
