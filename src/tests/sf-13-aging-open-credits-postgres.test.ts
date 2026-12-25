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
});
