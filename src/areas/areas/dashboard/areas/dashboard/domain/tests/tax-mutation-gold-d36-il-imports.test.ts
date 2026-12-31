/**
 * D-36 (il-tax): the review of bills from foreign vendors (A-56), worked by hand. Every bill is ₪1,000 (100,000 agorot);
 * in March 2026 the Israeli rate is 18%, so each row's reference VAT is ₪180 and seven rows are ₪7,000 and ₪1,260.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ilImportServicesPack, importBillsCsvRows, importBillsReview, type ImportBill } from '../areas/tax/domain/tax/ilImportServices';

const bill = (id: string, fields: Partial<ImportBill> = {}): ImportBill => ({ id, vendorId: 'us', date: '2026-03-15', amountCents: 100_000, status: 'pending', ...fields });
const vendors = [
  { id: 'us', name: 'Acme', metadata: { taxPlace: { country: 'us' } } },
  { id: 'gb', name: 'Zed', metadata: { taxPlace: { country: 'GB' } } },
  { id: 'nameless', metadata: { taxPlace: { country: 'DE' } } },
  { id: 'il', name: 'Local', metadata: { taxPlace: { country: 'IL' } } },
  { id: 'num', name: 'Num', metadata: { taxPlace: { country: 123 } } },
  { id: 'bare', name: 'Bare', metadata: {} },
  { id: 'usa', name: 'Long', metadata: { taxPlace: { country: 'USA' } } },
];
const SELF = 'goods or services decides the mechanism: customs at the import, or self-assessment in the periodic return';
const CARRIES = 'the bill already carries VAT — review what it is before self-assessing anything';

test('D-36 il-tax: the period\'s foreign bills, newest first, each skip counted once', () => {
  const review = importBillsReview({ from: '2026-03-01', to: '2026-03-31', workspaceId: 'w1', vendors, bills: [
    bill('last-day', { date: '2026-03-31', number: 'INV-1' }),
    bill('first-day', { date: '2026-03-01', vendorId: 'gb', vendorName: 'Zed Ltd', status: 'paid', taxCents: 500 }),
    // the largest of the three tax fields is the VAT on the bill
    bill('sales-tax', { date: '2026-03-01', status: 'partially_paid', salesTaxCents: 300, taxAmountCents: 200, vendorId: 'gb' }),
    bill('approved', { status: 'approved', issueDate: '2026-03-10', date: undefined, workspaceId: 'w1', currency: 'ils' }),
    bill('overdue', { status: 'overdue', vendorId: 'nameless' }),
    bill('unpaid', { status: 'unpaid' }),
    bill('no-status', { status: undefined }),
    ...['draft', 'void', 'cancelled', 'rejected', 'weird'].map(status => bill(status, { status })),
    bill('other-workspace', { workspaceId: 'w2' }),
    bill('undated-1', { date: '2026-03-15x' }), bill('undated-2', { date: 'x2026-03-15' }), bill('undated-3', { date: undefined }),
    bill('before', { date: '2026-02-28' }), bill('after', { date: '2026-04-01' }),
    bill('number-country', { vendorId: 'num' }), bill('no-place', { vendorId: 'bare' }), bill('three-letters', { vendorId: 'usa' }), bill('no-vendor', { vendorId: undefined }), bill('unknown-vendor', { vendorId: 'zz' }),
    bill('israeli', { vendorId: 'il' }), bill('dollars', { currency: 'usd' }),
  ] });
  assert.deepEqual(review.rows.map(r => [r.billId, r.date, r.vendor, r.vendorCountry, r.billNumber, r.vatOnBillCents, r.ilRate, r.referenceVatCents, r.currency, r.note]), [
    ['last-day', '2026-03-31', 'Acme', 'US', 'INV-1', 0, 0.18, 18_000, 'ILS', SELF],
    ['overdue', '2026-03-15', '', 'DE', '', 0, 0.18, 18_000, 'ILS', SELF],
    ['unpaid', '2026-03-15', 'Acme', 'US', '', 0, 0.18, 18_000, 'ILS', SELF],
    ['no-status', '2026-03-15', 'Acme', 'US', '', 0, 0.18, 18_000, 'ILS', SELF],
    ['approved', '2026-03-10', 'Acme', 'US', '', 0, 0.18, 18_000, 'ILS', SELF],
    ['sales-tax', '2026-03-01', 'Zed', 'GB', '', 300, 0.18, 18_000, 'ILS', CARRIES],
    ['first-day', '2026-03-01', 'Zed Ltd', 'GB', '', 500, 0.18, 18_000, 'ILS', CARRIES],
  ]);
  assert.deepEqual(review.totals, { bills: 7, amountCents: 700_000, referenceVatCents: 126_000 });
  assert.deepEqual(review.skipped, { israeliVendor: 1, countryNotRecorded: 5, otherCurrency: 1, undated: 3, notRecorded: 5 });
  assert.equal(review.problem, undefined);
  assert.deepEqual(importBillsCsvRows(review)[0], ['2026-03-31', 'Acme', 'US', 'INV-1', '1000.00', '0.00', '18', '180.00', 'ILS', SELF]);
  assert.deepEqual(importBillsCsvRows(review)[6].slice(4, 8), ['1000.00', '5.00', '18', '180.00']);
});

test('D-36 il-tax: a date the rate table does not reach has no rate and no reference VAT; a period must be two dates, from first', () => {
  const old = importBillsReview({ from: '1900-01-01', to: '1900-01-01', vendors, bills: [bill('old', { date: '1900-01-01', amountCents: 12_345, currency: 'ILS' })] });
  assert.deepEqual(old.rows, [{
    billId: 'old', date: '1900-01-01', vendor: 'Acme', vendorCountry: 'US', billNumber: '', amountCents: 12_345, currency: 'ILS',
    vatOnBillCents: 0, ilRate: undefined, referenceVatCents: 0, note: 'no Israeli rate is known for this date in the table',
  }]);
  assert.deepEqual(importBillsCsvRows(old), [['1900-01-01', 'Acme', 'US', '', '123.45', '0.00', '', '0.00', 'ILS', 'no Israeli rate is known for this date in the table']]);
  for (const [from, to] of [['2026-3-01', '2026-03-31'], ['2026-03-01', '2026-03-31x'], ['x2026-03-01', '2026-03-31'], ['2026-03-01', 'x2026-03-31'], ['2026-03-01x', '2026-03-31'], ['2026-04-01', '2026-03-31']]) {
    assert.deepEqual(importBillsReview({ from, to, vendors, bills: [bill('x')] }), {
      from, to, rows: [], totals: { bills: 0, amountCents: 0, referenceVatCents: 0 },
      skipped: { israeliVendor: 0, countryNotRecorded: 0, otherCurrency: 0, undated: 0, notRecorded: 0 }, problem: 'The period needs two dates, from first.',
    }, `${from} ${to}`);
  }
});

test('D-36 il-tax: services are self-assessed line by line, goods by the document', () => {
  assert.deepEqual(ilImportServicesPack().rules.map(r => [r.id, r.scope]), [
    ['il-import-services-2015-10-01', 'line'], ['il-import-goods-2015-10-01', 'document'],
    ['il-import-services-2025-01-01', 'line'], ['il-import-goods-2025-01-01', 'document'],
  ]);
});
