/**
 * Audit IL-01 / IL-02 (statutory review, 22 Nov 2026, PR #1002), as acceptance tests.
 *
 * IL-01: a voided vendor payment was never paid. Its ₪10,000 / ₪3,000 withheld must leave the Form 856
 * summary and the authority payees, and it must not block the yearly review CSV.
 * IL-02: a payment under a 0% exemption certificate is still a covered payment and is reported, and
 * the withholding base is the VAT-inclusive gross (3% of ₪210,600 = ₪6,318 is a 3.00% rate, not 3.51%).
 *
 * The payments are recorded and voided through the real /api/v1/payments routes on isolated Postgres.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { form856Rows, form856Summary } from '../areas/tax/domain/tax/form856';
import { form856ReviewExport, type Form856ReviewPayment } from '../areas/tax/domain/tax/form856ReviewExport';
import { form856AuthorityPayees } from '../areas/tax/domain/tax/form856AuthorityCsv';
import { auditDbValid, startAuditApp, type ChartAcc } from './helpers/auditTestApp';

const accounts: ChartAcc[] = [
  { key: 'bank', name: 'Bank Leumi', type: 'asset', category: 'Cash' },
  { key: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' },
  { key: 'wht', name: 'Tax Withheld at Source', type: 'liability', category: 'Current Liabilities' },
];

describe('audit IL-01 / IL-02: Form 856 reports what was really paid and withheld', () => {
  test('IL-02: the base is the VAT-inclusive gross payment', () => {
    const [row] = form856Rows([{
      id: 'vat-p', date: '2026-04-01', direction: 'made', contactId: 'v-vat', contactName: 'Amir Ltd',
      amountCents: 21_060_000, vatCents: 3_060_000, withheldCents: 631_800, withholdingRatePercent: 3, withholdingCertificate: 'C-3',
    }], '2026');
    assert.equal(row.baseCents, 21_060_000);
    assert.equal(row.effectiveRatePercent, 3);
  });

  test('IL-01 / IL-02: voids leave the report, 0%-certificate payments stay, the worksheet downloads', { skip: !auditDbValid && 'dedicated local audit database required' }, async () => {
    const { paymentRouter } = await import('../server/routes/paymentRoutes');
    const app = await startAuditApp('il01', accounts, [['/api/v1/payments', paymentRouter]]);
    const { db, ws, id, call } = app;
    try {
      await db.collection('workspaces').doc(ws).set({ currency: 'ILS' }, { merge: true });
      await db.collection('vendors').doc(id('v1')).set({ workspaceId: ws, name: 'Haifa Consulting Ltd', taxId: '512345678' });
      await db.collection('vendors').doc(id('v2')).set({ workspaceId: ws, name: 'Exempt Cert Supplier Ltd', taxId: '518765432' });
      const pay = (vendor: string, paymentDate: string, amountCents: number, withheldCents: number, withholdingRatePercent: number, withholdingCertificate: string) =>
        call('/api/v1/payments', {
          workspaceId: ws, vendorId: id(vendor), entityName: vendor, paymentDate, amountCents, cashAccountId: id('bank'), offsetAccountId: id('ap'),
          withheldCents, withholdingRatePercent, withholdingCertificate, allocations: [],
        }) as Promise<{ data: { paymentId: string } }>;

      const voided = await pay('v1', '2026-03-10', 1_000_000, 300_000, 30, 'CERT-ERR');
      await call(`/api/v1/payments/${voided.data.paymentId}/void`, { workspaceId: ws, date: '2026-03-10', reason: 'Duplicate payment' });
      await pay('v1', '2026-03-11', 500_000, 150_000, 30, 'CERT-OK');
      await pay('v2', '2026-03-12', 800_000, 0, 0, 'EXEMPT-2026');

      const payments = (await db.collection('payments').where('workspaceId', '==', ws).get()).docs.map(d => ({
        ...d.data(), id: d.id, contactTaxId: d.data().vendorId === id('v1') ? '512345678' : '518765432',
      })) as Form856ReviewPayment[];
      assert.equal(payments.find(p => p.id === voided.data.paymentId)?.status, 'void', 'the first payment is stored as void');

      const rows = form856Rows(payments, '2026');
      const summary = form856Summary(rows);
      assert.equal(summary.paidCents, 1_300_000, '₪5,000 live + ₪8,000 under the 0% certificate; the voided ₪10,000 is gone');
      assert.equal(summary.withheldCents, 150_000, 'only the live ₪1,500 was withheld');
      const exempt = rows.find(r => r.contactId === id('v2'));
      assert.ok(exempt, 'the 0%-certificate vendor is reported');
      assert.deepEqual([exempt.paidCents, exempt.withheldCents, exempt.certificates], [800_000, 0, ['EXEMPT-2026']]);

      const worksheet = form856ReviewExport(payments, '2026', 'ILS');
      assert.equal(worksheet.canDownloadForReview, true, JSON.stringify(worksheet.blockers));

      const authority = form856AuthorityPayees(payments, '2026');
      const haifa = authority.payees.find(p => p.payeeItFileNo === '512345678');
      const cert = authority.payees.find(p => p.payeeItFileNo === '518765432');
      assert.deepEqual([haifa?.paymentsCents, haifa?.taxWithheldCents], [500_000, 150_000]);
      assert.deepEqual([cert?.paymentsCents, cert?.taxWithheldCents, cert?.withholdingRatePercent], [800_000, 0, 0]);
    } finally {
      await app.close();
      for (const table of ['paymentAllocations', 'payments', 'transactions', 'vendors', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'numberingSeries', 'workspaces']) {
        await db.pool.query(`delete from public."${table}" where workspace_id=$1 or id=$1`, [ws]).catch(() => {});
      }
    }
  });
});
