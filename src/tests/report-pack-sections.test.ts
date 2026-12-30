/**
 * C-84: the monthly pack can carry Budget vs actual and Stock on hand by age, read from the report
 * services that already exist. Every figure is the service's own number (no recalculation), the
 * month and the as-of day the pack asks for are the ones it prints, and a payload that does not
 * match refuses to print instead of filling the pack with zeroes.
 * C-50/C-64: the tax summary section and the Israel VAT section follow the same rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PACK_REPORTS, packReportUrl, packSection } from '../lib/reportPack';
import { ilVatPackReturns } from '../components/reporting/reportPack/ilVatPackReturns';
import type { Workspace } from '../model/workspace';

const start = '2026-03-01', end = '2026-03-31';

test('budget vs actual keeps each account’s budget, actual and variance, and totals them once', () => {
  const answer = [
    { accountName: 'Rent', budget: 500000, actual: 450000, variance: 50000, percent: 90 },
    { accountName: 'Marketing', budget: 200000, actual: 260000, variance: -60000, percent: 130 },
  ];
  const section = packSection('budget', answer, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Rent · Budget'), 500000);
  assert.equal(cents('Rent · Actual'), 450000);
  assert.equal(cents('Marketing · Variance'), -60000, 'over budget stays negative, as the screen shows it');
  assert.equal(cents('Total budget'), 700000);
  assert.equal(cents('Total actual'), 710000);
  assert.equal(cents('Total variance'), -10000);
  assert.equal(section.rows.at(-1)?.total, true);
  assert.deepEqual(section.warnings, ['1 account is over budget for the month.']);
});

test('two budgets saved on one account keep its spending counted once', () => {
  // the service answers one row per budget and repeats the account's whole monthly actual in each
  const answer = [
    { accountName: 'Rent', budget: 300000, actual: 1100, variance: 298900, percent: 0.4 },
    { accountName: 'Rent', budget: 400000, actual: 1100, variance: 398900, percent: 0.3 },
  ];
  const section = packSection('budget', answer, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Rent · Budget'), 700000, 'the account’s budgets add up');
  assert.equal(cents('Rent · Actual'), 1100, 'its spending is not counted twice');
  assert.equal(cents('Rent · Variance'), 700000 - 1100);
  assert.equal(cents('Total actual'), 1100);
  assert.equal(cents('Total variance'), 700000 - 1100);
  assert.equal(section.rows.filter(row => row.label === 'Rent · Actual').length, 1);
  assert.deepEqual(section.warnings, ['2 budgets are saved across 1 accounts; each account’s spending is counted once.']);
});

test('two different accounts with the same name keep their own spending', () => {
  const answer = [
    { accountId: 'acc-a', accountCode: '6100', accountName: 'Office', budget: 2000, actual: 1000, variance: 1000, percent: 50 },
    { accountId: 'acc-b', accountName: 'Office', budget: 4000, actual: 3000, variance: 1000, percent: 75 },
  ];
  const section = packSection('budget', answer, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Total budget'), 6000);
  assert.equal(cents('Total actual'), 4000, 'both accounts’ spending is counted');
  assert.equal(cents('Total variance'), 2000);
  assert.equal(cents('Office (6100) · Actual'), 1000, 'the code tells the twins apart');
  assert.equal(cents('Office (acc-b) · Actual'), 3000, 'without a code the id does');
  assert.deepEqual(section.warnings, []);
});

test('income and costs have their own totals, and more income than planned is not over budget', () => {
  const answer = [
    { accountName: 'Sales', kind: 'income', budget: 900000, actual: 950000, variance: -50000, percent: 105.6 },
    { accountName: 'Services', kind: 'income', budget: 100000, actual: 40000, variance: 60000, percent: 40 },
    { accountName: 'Rent', kind: 'cost', budget: 500000, actual: 450000, variance: 50000, percent: 90 },
  ];
  const section = packSection('budget', answer, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.deepEqual([cents('Total income budget'), cents('Total income actual'), cents('Total income variance')], [1000000, 990000, 10000]);
  assert.deepEqual([cents('Total cost budget'), cents('Total cost actual'), cents('Total cost variance')], [500000, 450000, 50000]);
  assert.equal(cents('Total budget'), undefined);
  assert.deepEqual(section.warnings, ['1 income account is below budget for the month.']);
});

test('a month with no budgets says so instead of printing an empty comparison', () => {
  const section = packSection('budget', [], {});
  assert.deepEqual(section.rows, []);
  assert.deepEqual(section.warnings, ['No account budgets apply to the month of this pack, so there is nothing to compare.']);
});

test('stock on hand sums the items’ own values and keeps undated units honest', () => {
  const answer = {
    asOf: end,
    items: [
      { itemName: 'Widget', quantity: 12, valueCents: 4800, unknownAge: 0, buckets: { d30: 9, d90: 3, d180: 0, d365: 0, older: 0 }, oldestDays: 40 },
      { itemName: 'Gadget', quantity: 5.5, valueCents: 5500, unknownAge: 2, buckets: { d30: 3.5, d90: 0, d180: 0, d365: 0, older: 0 }, oldestDays: 12 },
    ],
  };
  const section = packSection('stock', answer, {});
  assert.equal(section.rows[0].label, 'Widget · 12 units');
  assert.equal(section.rows[0].cents, 4800);
  assert.ok(section.rows.some(row => row.label === 'Gadget · 5.5 units'), 'fractional units are printed as they are');
  const labels = section.rows.map(row => row.label);
  assert.ok(labels.includes('Widget · 0–30 days · 9 units'), 'the age of the units on hand is kept in the pack');
  assert.ok(labels.includes('Widget · 31–90 days · 3 units'));
  assert.ok(labels.includes('Widget · oldest units 40 days old'));
  assert.equal(labels.some(label => label.startsWith('Gadget · 0–30 days')), true);
  assert.ok(labels.includes('Gadget · age unknown (before the stock history) · 2 units'));
  const totalRow = section.rows.findIndex(row => row.label === 'Total stock on hand');
  assert.equal(section.rows[totalRow].cents, 10300, 'the age rows add nothing to the value total');
  assert.equal(totalRow, section.rows.length - 1);
  assert.deepEqual(section.warnings, ['1 item includes units from before the stock history began, so their age is unknown.']);
  assert.deepEqual(packSection('stock', { asOf: end, items: [] }, {}).warnings, [`No item had stock on hand at ${end}.`]);
});

test('the pack asks each service for the month and the day it prints', () => {
  const budget = new URL(packReportUrl('budget', 'ws שלום', start, end), 'http://test');
  assert.equal(budget.pathname, '/api/v1/reports/budget-vs-actual');
  assert.equal(budget.searchParams.get('month'), '2026-03');
  assert.equal(budget.searchParams.get('workspaceId'), 'ws שלום');
  assert.equal(budget.searchParams.has('endDate'), false, 'the budget service takes a month, not a range');
  const stock = new URL(packReportUrl('stock', 'ws', start, end), 'http://test');
  assert.equal(stock.pathname, '/api/v1/reports/stock-aging');
  assert.equal(stock.searchParams.get('asOf'), end);
  assert.equal(PACK_REPORTS.budget, 'Budget vs actual');
  assert.equal(PACK_REPORTS.stock, 'Stock on hand by age');
});

test('an incomplete answer refuses the pack rather than printing zeroes', () => {
  assert.throws(() => packSection('budget', [{ accountName: 'Rent', budget: 1 }], {}));
  assert.throws(() => packSection('budget', { rows: [] }, {}));
  assert.throws(() => packSection('stock', { asOf: end, items: [{ itemName: 'Widget', quantity: 1 }] }, {}));
  assert.throws(() => packSection('stock', { items: [] }, {}));
  assert.throws(() => packSection('budget', [{ accountName: 'Rent', budget: 1.5, actual: 0, variance: -1.5, percent: 0 }], {}), 'fractional cents are refused');
});

test('C-50: the tax summary section keeps the service’s buckets and ends on the net liability', () => {
  const answer = {
    rows: [
      { id: 'tax:1', cells: { direction: 'Output Tax (Sales)', taxName: 'VAT 18%', documentCount: 2, taxableBaseCents: 100000, taxCents: 18000 } },
      { id: 'tax:2', cells: { direction: 'Input Tax (Purchases)', taxName: 'VAT 18%', documentCount: 1, taxableBaseCents: 50000, taxCents: -9000 } },
    ],
    totals: { taxCents: 9000 },
    metadata: { outputTaxCents: 18000, inputTaxCents: 9000, netTaxLiabilityCents: 9000, documentCount: 3 },
  };
  const section = packSection('tax', answer, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Output Tax (Sales) · VAT 18%'), 18000, 'each jurisdiction/rate keeps the service’s figure');
  assert.equal(cents('Input Tax (Purchases) · VAT 18%'), -9000, 'the input row keeps the service’s signed figure');
  assert.equal(cents('Total output tax'), 18000);
  assert.equal(cents('Total input tax'), 9000);
  assert.equal(cents('Net tax liability'), 9000, 'the section ends on the period’s net liability');
  const url = new URL(packReportUrl('tax', 'ws שלום', start, end), 'http://test');
  assert.equal(url.pathname, '/api/v1/reports/registry/tax-summary');
  assert.equal(url.searchParams.get('workspaceId'), 'ws שלום');
  assert.equal(url.searchParams.get('startDate'), start);
  assert.equal(url.searchParams.get('endDate'), end);
  assert.equal(PACK_REPORTS.tax, 'Tax summary');
});

test('C-50: the tax totals are summed from the rows when the service answers without metadata', () => {
  const section = packSection('tax', { rows: [{ cells: { direction: 'Output Tax (Sales)', taxName: 'Standard', taxCents: 700 } }] }, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Net tax liability'), 700);
  assert.equal(cents('Total input tax'), 0);
  assert.throws(() => packSection('tax', { rows: [{ cells: { direction: 'Output Tax (Sales)', taxName: 'x', taxCents: 1.5 } }] }, {}), 'fractional cents are refused');
});

test('C-64: the Israel VAT section prints each registration’s return and totals the to-pay across them', () => {
  const returns = [
    { registration: 'vat:IL:514000001', startDate: start, endDate: end, taxableSalesCents: 900000, outputVatCents: 162000, zeroRatedSalesCents: 0, exemptSalesCents: 0, fixedAssetInputVatCents: 20000, otherInputVatCents: 40000, toPayCents: 102000, documentCount: 3 },
    { registration: 'vat:IL:514000002', startDate: start, endDate: end, taxableSalesCents: 100000, outputVatCents: 17000, zeroRatedSalesCents: 0, exemptSalesCents: 0, fixedAssetInputVatCents: 0, otherInputVatCents: 5000, toPayCents: 12000, documentCount: 1 },
  ];
  const section = packSection('ilvat', returns, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('vat:IL:514000001 · Taxable sales'), 900000);
  assert.equal(cents('vat:IL:514000001 · Total input VAT'), 60000, 'fixed-asset and other input VAT add up');
  assert.equal(cents('vat:IL:514000001 · To pay / (refund)'), 102000);
  assert.equal(cents('Total to pay / (refund) across registrations'), 114000, 'the pack totals every registration once');
  const single = packSection('ilvat', [returns[0]], {});
  assert.ok(single.rows.some(row => row.label === 'To pay / (refund)'), 'one registration needs no prefix');
  assert.equal(single.rows.filter(row => row.total).length, 1);
  assert.throws(() => packReportUrl('ilvat', 'ws', start, end), 'the dialog computes this section, it has no URL');
  assert.throws(() => packSection('ilvat', [{ ...returns[0], toPayCents: 1.5 }], {}), 'fractional cents are refused');
  assert.equal(PACK_REPORTS.ilvat, 'Israel VAT return');
});

/** The pack's Israel VAT inputs, workspace-scoped exactly like the VAT screen. */
const vatWorkspace: Workspace = {
  id: 'ws-pack-vat', uid: 'u1', name: 'Pack Books', businessType: 'custom', createdAt: '2026-01-01',
  currency: 'ILS', roles: { u1: 'owner' },
  dimensions: [{ id: 'world', isWorld: true, name: 'Entity' }],
  taxProfiles: {
    books: {
      name: 'Acme Tel Aviv',
      place: { country: 'IL', city: 'Tel Aviv' },
      registrations: [{ kind: 'vat', number: '514000001', place: { country: 'IL' }, filing: 'monthly', validFrom: '2026-01-01' }],
    },
  },
} as Workspace;

test('C-64: ilVatPackReturns computes the VAT screen’s figures for every Israeli registration, only this workspace’s documents', () => {
  const invoice = (id: string, workspaceId?: string) => ({
    id, workspaceId, number: id.toUpperCase(), date: '2026-09-10', status: 'sent' as const, taxVersion: 2,
    amountCents: 1_180_000, taxAmountCents: 180_000, customerId: 'cust-1',
    items: [{ dimensions: { world: 'world' } }],
  });
  const returns = ilVatPackReturns({
    workspace: vatWorkspace, workspaceId: 'ws-pack-vat',
    invoices: [invoice('inv-1'), invoice('inv-other', 'ws-elsewhere')] as never,
    bills: [], creditNotes: [], vendorCredits: [], accounts: [],
    startDate: '2026-09-01', endDate: '2026-09-30',
  });
  assert.equal(returns.length, 1, 'the one Israeli registration in force at the period end');
  assert.equal(returns[0].registration, 'vat:IL:514000001');
  assert.deepEqual(
    [returns[0].taxableSalesCents, returns[0].outputVatCents, returns[0].toPayCents],
    [1_000_000, 180_000, 180_000],
    'the same worked figures the VAT screen shows — the other workspace’s invoice is excluded',
  );
  const none = ilVatPackReturns({
    workspace: { ...vatWorkspace, taxProfiles: undefined }, workspaceId: 'ws-pack-vat',
    invoices: [], bills: [], creditNotes: [], vendorCredits: [], accounts: [],
    startDate: '2026-09-01', endDate: '2026-09-30',
  });
  assert.deepEqual(none, [], 'without a registration there is nothing to print');
});

test('C-64: a counted bill mixing equipment and expenses is named on the printed return, as on the VAT screen (Codex P2 on #1160)', () => {
  const accounts = [
    { id: 'equip', workspaceId: 'ws-pack-vat', code: '1500', name: 'Machinery', type: 'asset', category: 'Fixed Assets' },
    { id: 'rent', workspaceId: 'ws-pack-vat', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' },
  ];
  const bill = (id: string, date: string) => ({
    id, workspaceId: 'ws-pack-vat', date, status: 'approved' as const, taxVersion: 2, amountCents: 236_000, taxAmountCents: 36_000, vendorId: 'v1',
    splits: [{ accountId: 'equip', amountCents: 100_000 }, { accountId: 'rent', amountCents: 100_000 }],
  });
  const returns = ilVatPackReturns({
    workspace: vatWorkspace, workspaceId: 'ws-pack-vat',
    invoices: [], creditNotes: [], vendorCredits: [], accounts: accounts as never,
    // one in this period, one in the next: only this period's is this return's caveat
    bills: [bill('b-mixed', '2026-09-12'), bill('b-later', '2026-10-02')] as never,
    startDate: '2026-09-01', endDate: '2026-09-30',
  });
  assert.equal(returns[0].mixedBills, 1);
  assert.equal(returns[0].otherInputVatCents, 36_000, 'its input VAT is under "other"');
  const section = packSection('ilvat', returns, {});
  assert.deepEqual(section.warnings, ['1 bill mixes equipment and operating expense accounts; their input VAT is reported under other input VAT rather than split by assumption.']);
  assert.deepEqual(packSection('ilvat', [{ ...returns[0], mixedBills: 0 }], {}).warnings, []);
});

test('tax pack: total input tax is all purchase tax, split into reclaimable and in-cost parts, and the net agrees', () => {
  const section = packSection('tax', {
    rows: [
      { cells: { direction: 'Output Tax (Sales)', taxName: 'Ohio 8%', taxCents: 800 } },
      { cells: { direction: 'Input Tax (Purchases)', taxName: 'Ohio 8%', taxCents: -400 } },
    ],
    metadata: { outputTaxCents: 800, inputTaxCents: 400, recoverableInputTaxCents: 0, inputTaxInCostCents: 400, netTaxLiabilityCents: 800 },
  }, {});
  const cents = (label: string) => section.rows.find(row => row.label === label)?.cents;
  assert.equal(cents('Total input tax'), 400, 'the total is the tax on all purchases, as the detail rows add up');
  assert.equal(cents('of which reclaimable'), 0);
  assert.equal(cents('of which kept in costs'), 400);
  assert.equal(cents('Net tax liability'), 800, 'net is output minus reclaimable only');
});
