/**
 * SF-13: an aging of open documents must not silently omit the credits still held by a customer or vendor.
 * The figures are worked by hand: 100.00 less a 5.00 application leaves 95.00 in aging; the 15.00 still
 * unapplied is the difference between that aging and the 80.00 left in the control account.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';

describe('SF-13: aging discloses open customer and supplier credits', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('aging-open-credits'); });
  after(async () => { await app?.stop(); });

  test('AR and AP aging keep their gross rows and disclose the unapplied credit and net', { timeout: 90_000 }, async () => {
    const c = await app.company({ name: 'Open credit aging', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Credit Customer' }]);
    await c.importRows('vendors', [{ name: 'Credit Vendor' }]);
    const customerId = await c.idOf('customers', 'Credit Customer');
    const vendorId = await c.idOf('vendors', 'Credit Vendor');
    const invoiceId = await c.invoice('I-SF13', 'Credit Customer', '2026-03-02', '2026-04-01', [['4000', 10_000]]);
    const billId = await c.bill('B-SF13', 'Credit Vendor', '2026-03-02', '2026-04-01', [['5000', 10_000]]);
    const creditNoteId = `${c.id}_CN-SF13`;
    const vendorCreditId = `${c.id}_VC-SF13`;

    await c.run('creditnote.create', { creditNote: {
      id: creditNoteId, workspaceId: c.id, number: 'CN-SF13', customerId, customerName: 'Credit Customer', invoiceId,
      date: '2026-03-10', status: 'open', currency: 'USD', amountCents: 2_000, remainingCents: 2_000,
    } });
    await c.run('vendorcredit.create', { vendorCredit: {
      id: vendorCreditId, workspaceId: c.id, number: 'VC-SF13', vendorId, vendorName: 'Credit Vendor', billId,
      date: '2026-03-10', status: 'open', currency: 'USD', amountCents: 2_000, remainingCents: 2_000,
    } });
    await c.run('payment.creditapply', { kind: 'customer', creditId: creditNoteId, documentId: invoiceId, amountCents: 500, date: '2026-03-15' });
    await c.run('payment.creditapply', { kind: 'vendor', creditId: vendorCreditId, documentId: billId, amountCents: 500, date: '2026-03-15' });

    for (const side of ['ar', 'ap'] as const) {
      const report = await c.report(`registry/${side}-aging-summary`, { asOfDate: '2026-03-31' });
      assert.equal(report.metadata.totalCents, 9_500, `${side} keeps the gross open-document aging`);
      assert.equal(report.metadata.openCreditsCents, 1_500, `${side} names the credit still open`);
      assert.equal(report.metadata.netTotalCents, 8_000, `${side} also gives the net after that credit`);
      assert.equal(report.notes?.[0]?.kind, 'aging-open-credits', `${side} has a disclosure for the screen and exports`);
      assert.equal(report.notes?.[0]?.openCreditsCents, 1_500);
      assert.equal(report.notes?.[0]?.netTotalCents, 8_000);

      const legacy = await c.report('party-aging', { side: side === 'ar' ? 'customer' : 'vendor', asOfDate: '2026-03-31', detail: 'documents' });
      assert.equal(legacy.openCreditsCents, 1_500, `${side} legacy aging carries the same open-credit figure`);
      assert.equal(legacy.netTotalCents, 8_000, `${side} legacy aging carries the same net figure`);
      assert.deepEqual(legacy.notes, report.notes, `${side} legacy and registered routes share the disclosure`);

      const beforeApplication = await c.report(`registry/${side}-aging-summary`, { asOfDate: '2026-03-14' });
      assert.equal(beforeApplication.metadata.totalCents, 10_000);
      assert.equal(beforeApplication.metadata.openCreditsCents, 2_000, `${side} restores the application after the cutoff`);
      assert.equal(beforeApplication.metadata.netTotalCents, 8_000);
      assert.equal(beforeApplication.notes?.[0]?.openCreditsCents, 2_000);

      const beforeCredit = await c.report(`registry/${side}-aging-summary`, { asOfDate: '2026-03-09' });
      assert.equal(beforeCredit.metadata.totalCents, 10_000);
      assert.equal(beforeCredit.metadata.openCreditsCents, 0);
      assert.equal(beforeCredit.metadata.netTotalCents, 10_000);
      assert.equal(beforeCredit.notes, undefined, `${side} does not invent a note when no credit is open`);
    }
  });
});
