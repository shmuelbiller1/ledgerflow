import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGuestSampleBook, type GuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { DATA_CHECKS, runDataChecks, type CheckContext } from '../lib/dataChecks';
import { partyStats } from '../lib/aging';

const TODAY = '2026-11-30';
type Doc = { id: string; vendorId?: string; amountPaidCents?: number };

for (const kind of ['simple', 'five-shops', 'complex'] as GuestSampleBook[]) {
  test(`${kind} sample: every amount paid on an invoice or bill has its payment record`, () => {
    const { tables } = buildGuestSampleBook(kind, TODAY);
    const payments = tables.payments as unknown as Array<{ allocations: Array<{ documentId: string; amountCents: number }>; ledgerTransactionId: string }>;
    const entries = new Set((tables.transactions ?? []).map(row => row.id));
    for (const payment of payments) assert.ok(entries.has(payment.ledgerTransactionId), payment.ledgerTransactionId);
    const health = runDataChecks({ ...tables, baseCurrency: 'USD', today: TODAY } as unknown as CheckContext, DATA_CHECKS.filter(check => check.id === 'payment-ledger'));
    assert.deepEqual(health, []);
    for (const doc of [...tables.invoices ?? [], ...tables.bills ?? []] as unknown as Doc[]) {
      const recorded = payments.flatMap(payment => payment.allocations).filter(a => a.documentId === doc.id).reduce((sum, a) => sum + a.amountCents, 0);
      assert.equal(recorded, doc.amountPaidCents ?? 0, doc.id);
    }
  });
}

test('five shops sample: the contractor page shows the part payment as paid', () => {
  const { tables } = buildGuestSampleBook('five-shops', TODAY);
  const bills = (tables.bills as unknown as Parameters<typeof partyStats>[0]).filter(bill => 'vendorId' in bill && bill.vendorId === 'vendor-contractor');
  const payments = (tables.payments as unknown as Array<{ contactId: string }>).filter(p => p.contactId === 'vendor-contractor');
  assert.equal(partyStats(bills, payments as Parameters<typeof partyStats>[1], 'vendor', TODAY, 'USD').paymentsCents, 25_000);
});
