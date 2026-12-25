/**
 * SF-14: a connected app must see when a document header and its lines disagree.
 * The figures are worked by hand in minor units: 100.00 versus 90.00, and the two
 * existing tax/discount forms are 100.00 - 10.00 + 18.00 = 108.00 and 120.00 inclusive.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

describe('SF-14: document total and line total at the command boundary', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('document-line-total'); });
  after(async () => { await app?.stop(); });

  test('bill.create and invoice.create tell the caller both figures without changing the posting', async () => {
    const c = await app.company({ name: 'Document line totals', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    const expense = (await c.rows('chartAccounts')).find(a => a.type === 'expense') as Row;
    const income = (await c.rows('chartAccounts')).find(a => a.type === 'income') as Row;
    await c.importRows('vendors', [{ name: 'Total Vendor' }]);
    await c.importRows('customers', [{ name: 'Total Customer' }]);
    const vendorId = await c.idOf('vendors', 'Total Vendor');
    const customerId = await c.idOf('customers', 'Total Customer');
    const common = { workspaceId: c.id, date: '2026-03-02', dueDate: '2026-04-01', currency: 'USD' };

    const bill = await c.refused('bill.create', { bill: {
      ...common, id: 'sf14-bill', vendorId, vendorName: 'Total Vendor', number: 'B-SF14', status: 'approved', amountCents: 10_000,
      splits: [{ accountId: expense.id, amountCents: 9_000, description: 'Paper' }],
    } });
    assert.equal(bill.status, 200, JSON.stringify(bill.body));
    const billBody = bill.body.data.body as Row;
    assert.equal(billBody.documentTotalCents, 10_000);
    assert.equal(billBody.lineTotalCents, 9_000);
    assert.match(String(billBody.warnings?.[0]), /USD 100\.00.*USD 90\.00/);
    const billPosting = (await c.rows('transactions')).find(t => t.metadata?.billId === 'sf14-bill');
    assert.ok(billPosting, 'the bill was posted');
    assert.equal(billPosting.lines.find((l: Row) => l.accountId === expense.id).amountCents, 10_000, 'the notice does not silently rewrite the ledger');

    const invoice = await c.refused('invoice.create', { invoice: {
      ...common, id: 'sf14-invoice', customerId, customerName: 'Total Customer', number: 'I-SF14', status: 'sent', amountCents: 10_000,
      items: [{ id: 'line', description: 'Service', quantity: 1, rateCents: 9_000, amountCents: 9_000, accountId: income.id }],
    } });
    assert.equal(invoice.status, 200, JSON.stringify(invoice.body));
    const invoiceBody = invoice.body.data.body as Row;
    assert.equal(invoiceBody.documentTotalCents, 10_000);
    assert.equal(invoiceBody.lineTotalCents, 9_000);
    assert.match(String(invoiceBody.warnings?.[0]), /USD 100\.00.*USD 90\.00/);
  });

  test('the valid tax-exclusive discount and tax-inclusive forms stay quiet', async () => {
    const c = await app.company({ name: 'Document tax totals', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    const income = (await c.rows('chartAccounts')).find(a => a.type === 'income') as Row;
    await c.addAccount('2199', 'Sales Tax Payable', 'liability', 'Taxes');
    await c.addAccount('6199', 'Sales Discounts', 'expense', 'Expense');
    await c.importRows('customers', [{ name: 'Tax Total Customer' }]);
    const customerId = await c.idOf('customers', 'Tax Total Customer');
    const common = { workspaceId: c.id, customerId, customerName: 'Tax Total Customer', date: '2026-03-02', dueDate: '2026-04-01', currency: 'USD', status: 'sent' as const };
    const line = (amountCents: number) => [{ id: 'line', description: 'Service', quantity: 1, rateCents: amountCents, amountCents, accountId: income.id }];

    const discounted = await c.refused('invoice.create', { invoice: {
      ...common, id: 'sf14-discounted', number: 'I-DISCOUNT', amountCents: 10_800, taxAmountCents: 1_800,
      discountCents: 1_000, taxRate: 20, taxVersion: 2, taxInclusive: true, pricesIncludeTax: false,
      items: line(10_000),
    } });
    assert.equal(discounted.status, 200, JSON.stringify(discounted.body));
    assert.doesNotMatch(JSON.stringify(discounted.body.data.body), /lines add up/);

    const inclusive = await c.refused('invoice.create', { invoice: {
      ...common, id: 'sf14-inclusive', number: 'I-INCLUSIVE', amountCents: 12_000, taxAmountCents: 2_000,
      taxRate: 20, taxVersion: 2, taxInclusive: true, pricesIncludeTax: true,
      items: line(12_000),
    } });
    assert.equal(inclusive.status, 200, JSON.stringify(inclusive.body));
    assert.doesNotMatch(JSON.stringify(inclusive.body.data.body), /lines add up/);
  });
});
