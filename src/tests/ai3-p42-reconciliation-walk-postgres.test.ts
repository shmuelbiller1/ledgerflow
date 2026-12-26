/**
 * AI #3 — P4.2 walk with made-up money: full payment, two part payments that close the invoice
 * exactly at zero, a supplier bill, leaving one line unmatched, undoing a line's payment,
 * duplicate import, and summary/statement completion totals.
 */
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';
import { statementIdentities } from '../lib/statementLines';

describe('AI #3 — P4.2 reconciliation walk', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('ai3p42');
    c = await app.company({ name: 'P4.2 Walk Co', currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Supplier' }]);
    await c.readChart();
  });
  after(async () => { await app.stop(); });

  test('matched lines, part payments, undo, duplicate import and summary agree to the cent', async () => {
    const invFull = await c.invoice('INV-FULL', 'Acme', '2026-03-01', '2026-03-31', [['4000', 150_00]]);
    const invPart = await c.invoice('INV-PART', 'Acme', '2026-03-02', '2026-03-31', [['4000', 100_00]]);
    const bill = await c.bill('BILL-1', 'Supplier', '2026-03-03', '2026-03-31', [['5000', 80_00]]);
    const rows = [
      { date: '2026-03-05', description: 'FULL PAYMENT', amountCents: 150_00 },
      { date: '2026-03-06', description: 'PART ONE', amountCents: 40_00 },
      { date: '2026-03-07', description: 'PART TWO', amountCents: 60_00 },
      { date: '2026-03-08', description: 'SUPPLIER BILL', amountCents: -80_00 },
      { date: '2026-03-09', description: 'BANK FEE', amountCents: -12_50 },
    ];
    const ids = statementIdentities(rows);
    await c.run('journal.bulk', { bankLines: rows.map((r, i) => ({ ...r, id: `${c.id}_l${i + 1}`, status: 'pending', accountId: c.account('1010'), importIdentity: ids[i] })) });
    const due = async (id: string) => {
      const inv = (await c.rows('invoices')).find(i => i.id === id);
      return inv!.amountCents - inv!.amountPaidCents;
    };

    const pFull = await c.payFromLine('FULL PAYMENT', [[invFull, 150_00]]);
    assert.deepEqual([await due(invFull), (await c.bankLine('FULL PAYMENT')).status], [0, 'matched']);
    const pPart1 = await c.payFromLine('PART ONE', [[invPart, 40_00]]);
    assert.deepEqual([await due(invPart), (await c.bankLine('PART ONE')).status], [60_00, 'matched']);
    await c.payFromLine('PART TWO', [[invPart, 60_00]]);
    const part = (await c.rows('invoices')).find(i => i.id === invPart);
    assert.deepEqual([part!.status, part!.amountPaidCents, await due(invPart)], ['paid', 100_00, 0], 'closed at zero with no cent left over or negative');
    await c.payFromLine('SUPPLIER BILL', [[bill, 80_00]]);
    const paidBill = (await c.rows('bills')).find(b => b.id === bill);
    assert.deepEqual([paidBill!.status, paidBill!.amountPaidCents, (await c.bankLine('SUPPLIER BILL')).status], ['paid', 80_00, 'matched']);
    assert.equal((await c.bankLine('BANK FEE')).status, 'pending');

    // Undo the payment made from FULL PAYMENT, as the screen does: line waits again and invoice opens exactly.
    const fullLine = await c.bankLine('FULL PAYMENT');
    await c.run('payment.void', { paymentId: pFull.paymentId, reason: 'Bank line match undone' });
    assert.deepEqual([(await c.bankLine('FULL PAYMENT')).status, (await c.bankLine('FULL PAYMENT')).matchedPaymentId ?? null, await due(invFull)], ['pending', null, 150_00]);
    assert.equal(fullLine.matchedPaymentId, pFull.paymentId);

    // Duplicate import: same lines with new ids are all skipped; the books keep 5 lines.
    const dup = await c.run('journal.bulk', { bankLines: rows.map((r, i) => ({ ...r, id: `${c.id}_dup${i}`, status: 'pending', accountId: c.account('1010'), importIdentity: ids[i] })) }) as { body?: { skippedDuplicates?: number }; skippedDuplicates?: number };
    assert.equal(dup.body?.skippedDuplicates ?? dup.skippedDuplicates, 5);
    assert.equal((await c.rows('bankLines')).length, 5);

    // The matched lines left after the undo: 40.00 + 60.00 - 80.00 = 20.00. The finished statement agrees exactly.
    const matchedLines = (await c.rows('bankLines')).filter(l => l.status === 'matched');
    const matchedCents = matchedLines.reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(matchedCents, 20_00);
    const matchedTxIds = [...new Set(matchedLines.map(l => l.matchedTransactionId).filter((id): id is string => Boolean(id)))];
    const done = await c.run('reconciliations.complete', { accountId: c.account('1010'), statementDate: '2026-03-31', statementBalanceCents: matchedCents, reconciledTransactionIds: matchedTxIds });
    assert.ok(done.reconciliationId);
    const rec = (await c.rows('reconciliations')).find(r => r.statementDate === '2026-03-31');
    assert.deepEqual([rec!.statementBalanceCents, rec!.reconciledTransactionIds.length], [20_00, 3]);
  });
});
