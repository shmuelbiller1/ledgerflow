/**
 * Undoing a refund puts back on the credit what was paid out. It read the debits of the refund's lines, which are more when a
 * branch of the credit stands below zero: the credit then held too much, and could be paid out twice over.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';

describe('undoing a credit refund', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('credit-refund-undo'); });
  after(async () => { await app?.stop(); });

  test('undoing a refund gives the credit back what was paid, also when a branch only has the discount', { timeout: 60_000 }, async () => {
    const c = await app.company({ name: 'Oak & Oar branches', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['North', 'South'], ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    const customerId = await c.idOf('customers', 'Acme'), creditId = `${c.id}_CN-1`, cashAccountId = c.account('1010');
    // North 100.00, South only a discount of 20.00: the credit is 80.00
    const invoiceId = await c.invoice('INV-1', 'Acme', '2026-10-01', '2026-12-31', [['4000', 10_000, { location: 'North' }], ['4000', -2_000, { location: 'South' }]], {});
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-1', customerId, customerName: 'Acme', invoiceId, date: '2026-10-02', status: 'open', currency: 'USD', amountCents: 8_000, remainingCents: 8_000 } });
    const refund = (amountCents: number) => c.refused('payment.creditrefund', { kind: 'customer', creditId, amountCents, cashAccountId, date: '2026-10-03' });
    const undo = async (cents: number) => {
      const entry = (await c.rows('transactions')).find(t => t.metadata?.type === 'credit-refund' && !t.reversalEventId && t.lines.filter((l: { accountId: string }) => l.accountId === cashAccountId).reduce((sum: number, l: { amountCents: number }) => sum + l.amountCents, 0) === -cents)!;
      await c.run('journal.reverse', { id: entry.id, reversalDate: '2026-10-04' });
    };
    const held = async () => { const [note] = await c.rows('creditNotes'); return [note.remainingCents, note.refundedCents]; };
    for (const cents of [3_000, 5_000]) assert.equal((await refund(cents)).status, 200);
    await undo(3_000);
    assert.deepEqual(await held(), [3_000, 5_000]);
    assert.ok((await refund(3_001)).status >= 400, 'never more than the credit in all');
    await undo(5_000);
    assert.deepEqual(await held(), [8_000, 0]);
    assert.equal((await refund(8_000)).status, 200);
    await undo(8_000);
    assert.deepEqual(await held(), [8_000, 0]);
  });
});
