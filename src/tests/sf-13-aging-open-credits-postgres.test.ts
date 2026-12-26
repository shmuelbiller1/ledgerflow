/**
 * SF-13: the aging summaries show open credits as a line of their own, so their total agrees with the
 * receivables (payables) control account in the books. Figures by hand.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('SF-13: open credits in the aging summaries', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let customerId = '';
  let vendorId = '';
  const row = (report: Row, id: string) => (report.rows as Row[]).find(r => r.id === id);

  before(async () => {
    app = await startCompanies('sf13-aging');
    c = await app.company({ name: 'Juniper Loom', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    customerId = await c.idOf('customers', 'Acme');
    vendorId = await c.idOf('vendors', 'Claywork');
  });
  after(() => app?.stop());

  test('a customer with an open credit next to open invoices', async () => {
    const invoiceId = await c.invoice('I-1', 'Acme', '2026-06-01', '2026-06-30', [['4000', 10_000]]);
    await c.run('document.post', {
      action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-1`,
      data: { number: 'CN-1', customerId, customerName: 'Acme', invoiceId, date: '2026-06-05', status: 'open', currency: 'USD', amountCents: 3_000, remainingCents: 3_000 },
    });

    // the day before the credit was issued, nothing is shown for it
    const before = await c.report('registry/ar-aging-summary', { asOfDate: '2026-06-04' });
    assert.equal(row(before, 'open-credits'), undefined);
    assert.equal(before.metadata.totalCents, 10_000);

    const report = await c.report('registry/ar-aging-summary', { asOfDate: '2026-06-10' });
    const acme = row(report, `party:${customerId}`);
    const credit = row(report, 'open-credits');
    assert.ok(acme, 'the customer row is shown');
    assert.ok(credit, 'the open credits line is shown');
    assert.equal(acme.cells.party, 'Acme');
    assert.deepEqual([acme.cells.currentCents, acme.cells.totalCents], [10_000, 10_000]);
    assert.equal(credit.cells.party, 'Less: open credit notes');
    assert.deepEqual([credit.cells.currentCents, credit.cells.totalCents], [-3_000, -3_000]);
    assert.deepEqual([report.totals.currentCents, report.totals.totalCents], [7_000, 7_000]);
    assert.deepEqual([report.metadata.totalCents, report.metadata.openCreditsCents, report.metadata.openCreditsCount], [7_000, 3_000, 1]);
    assert.equal((await c.trialBalance('2026-06-10'))[c.codeOf('Receivables')], 7_000, 'the total is the receivables account in the books');
  });

  test('a supplier with an open credit', async () => {
    const billId = await c.bill('B-1', 'Claywork', '2026-06-02', '2026-06-30', [['5200', 5_000]]);
    await c.run('document.post', {
      action: 'create', collection: 'vendorCredits', docId: `${c.id}_VC-1`,
      data: { number: 'VC-1', vendorId, vendorName: 'Claywork', billId, date: '2026-06-06', status: 'open', currency: 'USD', amountCents: 2_000, remainingCents: 2_000 },
    });

    const report = await c.report('registry/ap-aging-summary', { asOfDate: '2026-06-10' });
    const vendor = row(report, `party:${vendorId}`);
    const credit = row(report, 'open-credits');
    assert.ok(vendor, 'the supplier row is shown');
    assert.ok(credit, 'the open credits line is shown');
    assert.equal(vendor.cells.party, 'Claywork');
    assert.deepEqual([vendor.cells.currentCents, vendor.cells.totalCents], [5_000, 5_000]);
    assert.equal(credit.cells.party, 'Less: open vendor credits');
    assert.deepEqual([credit.cells.currentCents, credit.cells.totalCents], [-2_000, -2_000]);
    assert.deepEqual([report.totals.currentCents, report.totals.totalCents], [3_000, 3_000]);
    assert.deepEqual([report.metadata.totalCents, report.metadata.openCreditsCents, report.metadata.openCreditsCount], [3_000, 2_000, 1]);
    assert.equal(-((await c.trialBalance('2026-06-10'))[c.codeOf('Payables')] ?? 0), 3_000, 'the total is the payables account in the books');
  });

  test('an invoice or bill moved to a later day than its payment or an undone write-off: each day in between is the account', async () => {
    const before = { ar: (await c.trialBalance('2026-07-01'))[c.codeOf('Receivables')] ?? 0, ap: (await c.trialBalance('2026-07-01'))[c.codeOf('Payables')] ?? 0 };
    const written = await c.invoice('I-2', 'Acme', '2026-07-02', '2026-07-30', [['4000', 8_000]]);
    const undone = await c.invoice('I-3', 'Acme', '2026-07-02', '2026-07-30', [['4000', 500]]);
    const paid = await c.invoice('I-4', 'Acme', '2026-07-02', '2026-07-30', [['4000', 70]]);
    const bill = await c.bill('B-2', 'Claywork', '2026-07-02', '2026-07-30', [['5200', 900]]);
    for (const invoiceId of [written, undone]) await c.run('invoice.writeoff', { invoiceId, date: '2026-07-05', badDebtAccountId: c.account('5200') });
    await c.run('invoice.writeoffreverse', { invoiceId: undone, date: '2026-07-12' });
    const pay = { amountCents: 0, paymentDate: '2026-07-05', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010') };
    await c.run('payment.receive', { ...pay, customerId, amountCents: 70, allocations: [{ documentType: 'invoice', documentId: paid, amountCents: 70 }] });
    await c.run('payment.receive', { ...pay, vendorId, amountCents: 900, allocations: [{ documentType: 'bill', documentId: bill, amountCents: 900 }] });
    const later = async (collection: string, docId: string) => {
      const { id: _id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = (await c.rows(collection)).find(d => d.id === docId)!;
      return { action: 'update', collection, docId, data: { ...data, date: '2026-07-20' } };
    };
    // past a write-off that still stands: refused; once the write-off is undone, or after a payment, it may move
    assert.equal((await c.refused('document.post', await later('invoices', written))).status, 409);
    for (const [collection, docId] of [['invoices', undone], ['invoices', paid], ['bills', bill]]) await c.run('document.post', await later(collection, docId));
    for (const [asOfDate, ar, ap] of [['2026-07-04', 8_000, 0], ['2026-07-06', -570, 900], ['2026-07-13', -70, 900], ['2026-07-21', 500, 0]] as const) {
      const books = await c.trialBalance(asOfDate);
      assert.deepEqual([(books[c.codeOf('Receivables')] ?? 0) - before.ar, (books[c.codeOf('Payables')] ?? 0) - before.ap], [ar, ap], `the books on ${asOfDate}`);
      assert.equal((await c.report('registry/ar-aging-summary', { asOfDate })).metadata.totalCents, books[c.codeOf('Receivables')] ?? 0, `owed by customers on ${asOfDate}`);
      assert.equal((await c.report('registry/ap-aging-summary', { asOfDate })).metadata.totalCents, 0 - (books[c.codeOf('Payables')] ?? 0), `owed to suppliers on ${asOfDate}`);
    }
  });
});
