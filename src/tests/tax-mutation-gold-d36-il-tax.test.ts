/**
 * D-36 (il-tax): the two Israeli files no suite in the group touched — the equipment split of the VAT report
 * (`ilVatEquipment.ts`) and the allocation-number working paper (`ilAllocationReport.ts`) — worked by hand.
 *
 * Allocation thresholds before VAT: 10,000 shekels (1,000,000 agorot) from 2026-01-01 to 2026-05-31, then 5,000
 * (500,000 agorot); VAT 18%. A net of 1,000,001 agorot is one agora above the January threshold; a net of exactly
 * 1,000,000 is at it and needs no number. USD 3,000.00 at 3.7 is 1,110,000 agorot, above it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { billEquipmentKind, withEquipment } from '../areas/tax/domain/tax/ilVatEquipment';
import { buildIlAllocationReport, type IlAllocationInvoiceDoc } from '../areas/tax/domain/tax/ilAllocationReport';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';
import type { ChartAccount } from '../types';

const account = (id: string, type: string, name: string, extra: Partial<ChartAccount> = {}) => ({ id, type, name, ...extra }) as ChartAccount;
const accounts = [
  account('van', 'asset', 'Delivery van'),
  account('laptop', 'asset', 'Computers'),
  account('bank', 'asset', 'Bank Leumi', { subtype: 'bank' }),
  account('ar', 'asset', 'Accounts receivable'),
  account('stock', 'asset', 'Office', { category: 'Inventory' }),
  account('rent', 'expense', 'Rent'),
];

test('D-36 il-tax: a bill is equipment, other input or mixed from its own lines', () => {
  const bill = (splits: Array<[string, number]>, extra: Record<string, unknown> = {}) => ({ id: 'b', splits: splits.map(([accountId, amountCents]) => ({ accountId, amountCents })), ...extra });
  assert.equal(billEquipmentKind(bill([['van', 500000], ['laptop', 120000]]), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([['rent', 500000]]), accounts), 'other');
  assert.equal(billEquipmentKind(bill([['van', 500000], ['rent', 1]]), accounts), 'mixed');
  // a zero line is left out, so it does not make the bill mixed; cash, receivables and stock are no equipment
  assert.equal(billEquipmentKind(bill([['van', 500000], ['rent', 0]]), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([['bank', 100], ['ar', 100], ['stock', 100], ['gone', 100]]), accounts), 'other');
  assert.equal(billEquipmentKind(bill([['van', -500000]]), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([]), accounts), 'other');
  assert.equal(billEquipmentKind({ id: 'none' }, accounts), 'other');
  // a mark wins over the lines: its own first, then the metadata's
  assert.equal(billEquipmentKind(bill([['rent', 100]], { fixedAsset: true }), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([['van', 100]], { fixedAsset: false, metadata: { fixedAsset: true } }), accounts), 'other');
  assert.equal(billEquipmentKind(bill([['rent', 100]], { metadata: { fixedAsset: true } }), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([['van', 100]], { metadata: { fixedAsset: false } }), accounts), 'other');
  assert.equal(billEquipmentKind(bill([['van', 100]], { fixedAsset: 'yes', metadata: { fixedAsset: 'yes' } }), accounts), 'equipment');
  assert.equal(billEquipmentKind(bill([['van', 100]], { metadata: null }), accounts), 'equipment');
});

test('D-36 il-tax: vendor credits follow their bill, mixed bills are named', () => {
  const bills = [
    { id: 'b-van', splits: [{ accountId: 'van', amountCents: 500000 }] },
    { id: 'b-rent', splits: [{ accountId: 'rent', amountCents: 300000 }] },
    { id: 'b-mixed', splits: [{ accountId: 'van', amountCents: 100 }, { accountId: 'rent', amountCents: 100 }] },
  ];
  const credits = [
    { id: 'c1', billId: 'b-van' },
    { id: 'c2', billId: 'b-rent' },
    { id: 'c3' },
    { id: 'c4', billId: 'b-mixed' },
    { id: 'c5', billId: 'b-rent', fixedAsset: true },
    { id: 'c6', billId: 'b-van', metadata: { fixedAsset: false } },
  ];
  const out = withEquipment(bills, credits, accounts);
  assert.deepEqual(out.bills.map(b => [b.id, b.fixedAsset]), [['b-van', true], ['b-rent', false], ['b-mixed', false]]);
  assert.deepEqual(out.vendorCredits.map(c => [c.id, c.fixedAsset]), [['c1', true], ['c2', false], ['c3', false], ['c4', false], ['c5', true], ['c6', false]]);
  assert.deepEqual(out.mixed.map(b => b.id), ['b-mixed']);
  assert.deepEqual(out.bills[0].splits, bills[0].splits);
  assert.deepEqual(withEquipment([], [], accounts), { bills: [], vendorCredits: [], mixed: [] });
});

const inv = (id: string, fields: Partial<IlAllocationInvoiceDoc> = {}): IlAllocationInvoiceDoc => ({
  id, number: id, status: 'sent', date: '2026-02-10', currency: 'ILS', customerId: 'acme', amountCents: 1000001, taxAmountCents: 180000, ...fields,
});
const customers = [
  { id: 'acme', name: 'Acme Ltd', vatNumber: '514 000 001' },
  { id: 'meta', name: 'Meta first', vatNumber: '111111111', taxId: '222222222', metadata: { vatNumber: '333333333', taxId: '444444444' } },
  { id: 'tax', name: 'Tax id only', taxId: ' 5678 ' },
  { id: 'mtax', name: 'Metadata tax id', metadata: { taxId: '987654321' } },
  { id: 'nobody', name: 'No number' },
];
const period = { customers, startDate: '2026-01-01', endDate: '2026-12-31', bookCurrency: 'ILS' };

test('D-36 il-tax: the allocation working paper, row by row', () => {
  const report = buildIlAllocationReport({
    ...period,
    invoices: [
      inv('INV-09'),
      inv('INV-01', { date: undefined, issueDate: '2026-02-10T09:30:00Z', customerId: 'meta' }),
      inv('AT-LIMIT', { amountCents: 1000000 }),
      inv('BAD-NUM', { amountCents: 1000000, metadata: { ilAllocationNumber: ' 12345 ' } }),
      inv('NO-BUYER', { customerId: 'nobody', date: '2026-03-01' }),
      inv('NO-CUSTOMER', { customerId: undefined, customerName: undefined, date: '2026-03-02' }),
      inv('MIXED', { amountCents: 2000000, taxAmountCents: 100000, date: '2026-03-03', customerId: 'tax' }),
      inv('DONE', { allocationNumber: '123456789', date: '2026-03-04' }),
      inv('USD', { currency: 'USD', exchangeRate: 3.7, amountCents: 300000, taxAmountCents: 54000, date: '2026-04-01', customerId: 'mtax' }),
      inv('USD-NO-RATE', { currency: 'USD', amountCents: 300000, taxAmountCents: 54000, date: '2026-04-02', customerName: 'Typed name' }),
      inv('JUNE', { amountCents: 500001, taxAmountCents: 90000, date: '2026-06-01' }),
      inv('JUNE-AT', { amountCents: 500000, taxAmountCents: 90000, date: '2026-06-02' }),
      inv('NO-VAT', { taxAmountCents: 0 }),
      inv('DRAFT', { status: 'draft' }),
      inv('NO-DATE', { date: undefined }),
      inv('BEFORE', { date: '2025-12-31' }),
      inv('AFTER', { date: '2027-01-01' }),
    ],
  });
  const row = (invoiceNumber: string) => report.rows.find(r => r.invoiceNumber === invoiceNumber);
  assert.deepEqual(report.rows.map(r => [r.invoiceNumber, r.date, r.rowState, r.assessmentStatus, r.reason]), [
    ['BAD-NUM', '2026-02-10', 'invalid', 'not-required', 'below-threshold'],
    ['INV-01', '2026-02-10', 'missing', 'required', 'above-threshold'],
    ['INV-09', '2026-02-10', 'missing', 'required', 'above-threshold'],
    ['NO-BUYER', '2026-03-01', 'unknown', 'unknown', 'no-buyer-vat-number'],
    ['NO-CUSTOMER', '2026-03-02', 'unknown', 'unknown', 'no-buyer-vat-number'],
    ['MIXED', '2026-03-03', 'review', 'review', 'mixed-tax'],
    ['USD', '2026-04-01', 'missing', 'required', 'above-threshold'],
    ['USD-NO-RATE', '2026-04-02', 'unknown', 'unknown', 'no-exchange-rate'],
    ['JUNE', '2026-06-01', 'missing', 'required', 'above-threshold'],
  ]);
  assert.deepEqual(report.counts, { missingOrInvalid: 5, unknownOrReview: 4, complete: 1 });
  assert.deepEqual(row('INV-09'), {
    invoiceId: 'INV-09', invoiceNumber: 'INV-09', customerName: 'Acme Ltd', maskedBuyerVat: '•••0001', date: '2026-02-10', currency: 'ILS',
    netCents: 1000001, taxCents: 180000, thresholdIlsCents: 1000000, assessmentStatus: 'required', reason: 'above-threshold', recordedNumber: '', rowState: 'missing',
  });
  // the buyer's number: metadata VAT, VAT, tax ID, then metadata tax ID; four characters or fewer are shown whole
  assert.equal(row('INV-01')?.maskedBuyerVat, '•••3333');
  assert.equal(row('MIXED')?.maskedBuyerVat, '5678');
  assert.equal(row('USD')?.maskedBuyerVat, '•••4321');
  assert.equal(row('NO-BUYER')?.maskedBuyerVat, '');
  assert.equal(row('BAD-NUM')?.recordedNumber, '12345');
  assert.deepEqual([row('NO-CUSTOMER')?.customerName, row('USD-NO-RATE')?.customerName], ['—', 'Typed name']);
  assert.deepEqual([row('USD')?.currency, row('USD')?.netCents, row('USD')?.taxCents], ['USD', 300000, 54000]);
  assert.equal(row('JUNE')?.thresholdIlsCents, 500000);
  // a recorded valid number is complete: hidden unless asked for
  const all = buildIlAllocationReport({ ...period, includeComplete: true, invoices: [inv('DONE', { metadata: { allocationNumber: '123456789' } }), inv('B', { number: undefined, invoiceNumber: 'A-2' }), inv('C', { number: undefined })] });
  assert.deepEqual(all.rows.map(r => [r.invoiceId, r.invoiceNumber, r.rowState, r.recordedNumber]), [['B', 'A-2', 'missing', ''], ['C', 'C', 'missing', ''], ['DONE', 'DONE', 'recorded', '123456789']]);
  assert.deepEqual(all.counts, { missingOrInvalid: 2, unknownOrReview: 0, complete: 1 });
  // metadata ilAllocationNumber is read before the others
  const first = buildIlAllocationReport({ ...period, includeComplete: true, invoices: [inv('X', { allocationNumber: 'bad', metadata: { ilAllocationNumber: '111111111', allocationNumber: 'bad' } })] });
  assert.equal(first.rows[0].rowState, 'recorded');
  assert.deepEqual(buildIlAllocationReport({ ...period, invoices: [] }), { rows: [], counts: { missingOrInvalid: 0, unknownOrReview: 0, complete: 0 } });
});

test('D-36 il-tax: which invoices are an Israeli seller\'s', () => {
  const states = (input: Partial<Parameters<typeof buildIlAllocationReport>[0]>, invoices: IlAllocationInvoiceDoc[]) =>
    buildIlAllocationReport({ ...period, ...input, invoices }).rows.map(r => `${r.invoiceId}:${r.rowState}`);
  // with no profiles: ILS books, an ILS invoice, or a recorded number
  assert.deepEqual(states({ bookCurrency: 'usd' }, [inv('ils'), inv('usd', { currency: 'USD', exchangeRate: 3.7 }), inv('num', { currency: 'USD', allocationNumber: 'x' })]), ['ils:missing', 'num:invalid']);
  // the invoice currency falls back to the books' (upper-cased)
  assert.deepEqual(states({ bookCurrency: ' ils ' }, [inv('fallback', { currency: undefined })]), ['fallback:missing']);
  // an exchange rate on non-ILS books is not a shekel rate
  assert.deepEqual(buildIlAllocationReport({ ...period, bookCurrency: 'USD', invoices: [inv('usd', { currency: 'USD', exchangeRate: 3.7, allocationNumber: '1' })] }).rows.map(r => r.reason), ['no-exchange-rate']);
  assert.deepEqual(states({}, [inv('zero-rate', { currency: 'USD', exchangeRate: 0 }), inv('nan-rate', { currency: 'USD', exchangeRate: Number.NaN })]), ['nan-rate:unknown', 'zero-rate:unknown']);
  // with profiles: the seller's country, else an Israeli VAT registration on the day (on USD books the rate is no
  // shekel rate, so the USD invoice is listed as unknown rather than left out)
  const israeli: TaxProfiles = { books: { place: { country: 'il' } as never } };
  assert.deepEqual(states({ bookCurrency: 'USD', profiles: israeli }, [inv('a', { currency: 'USD', exchangeRate: 3.7, amountCents: 300000, taxAmountCents: 54000 })]), ['a:unknown']);
  const us = (registrations: unknown[]): TaxProfiles => ({ books: { place: { country: 'US' }, registrations } as never });
  const ilVat = { kind: 'vat', place: { country: ' il ' }, number: '514000001', validFrom: '2026-01-01', validTo: '2026-02-28' };
  assert.deepEqual(states({ profiles: us([ilVat]) }, [inv('in', { date: '2026-02-28' }), inv('out', { date: '2026-03-01' })]), ['in:missing']);
  assert.deepEqual(states({ profiles: us([{ ...ilVat, kind: 'employer' }, { ...ilVat, place: { country: 'GB' } }]) }, [inv('none')]), []);
  // a profile set with only labels counts, and the label's seller decides
  const labelled: TaxProfiles = { labels: { 'entity:il': { place: { country: 'IL' } as never }, 'entity:us': { place: { country: 'US' } as never } } };
  assert.deepEqual(states({ profiles: labelled, dimensionOrder: ['entity'] }, [inv('il', { dimensions: { entity: 'il' } }), inv('us', { dimensions: { entity: 'us' } })]), ['il:missing']);
  // an empty profile set is no profile set: ILS books decide
  assert.deepEqual(states({ profiles: { books: {}, labels: {} } }, [inv('empty')]), ['empty:missing']);
  assert.deepEqual(states({ profiles: { books: { registrations: [] } } }, [inv('noregs')]), ['noregs:missing']);
});

test('D-36 il-tax: the allocation paper\'s edges — the period\'s own days, padded codes, a profile set with only registrations, the World label', () => {
  const states = (input: Partial<Parameters<typeof buildIlAllocationReport>[0]>, invoices: IlAllocationInvoiceDoc[]) =>
    buildIlAllocationReport({ ...period, ...input, invoices }).rows.map(r => `${r.invoiceId}:${r.rowState}`);
  // a wrong recorded number is listed whatever the amount — but only on the period's own days
  assert.deepEqual(states({}, [
    inv('before', { date: '2025-12-31', allocationNumber: 'bad' }), inv('first', { date: '2026-01-01', allocationNumber: 'bad' }),
    inv('last', { date: '2026-12-31', allocationNumber: 'bad' }), inv('after', { date: '2027-01-01', allocationNumber: 'bad' }),
  ]), ['first:invalid', 'last:invalid']);
  // a buyer number of spaces is no number
  const blank = buildIlAllocationReport({ ...period, customers: [{ id: 'blank', name: 'Blank', vatNumber: '   ' }], invoices: [inv('blank', { customerId: 'blank' })] });
  assert.deepEqual(blank.rows.map(r => [r.rowState, r.reason, r.maskedBuyerVat]), [['unknown', 'no-buyer-vat-number', '']]);
  // padded currency codes are read as codes: an invoice in ' ils ' on dollar books is a shekel invoice; ' usd ' is USD
  assert.deepEqual(states({ bookCurrency: 'USD' }, [inv('padded', { currency: ' ils ' })]), ['padded:missing']);
  assert.deepEqual(buildIlAllocationReport({ ...period, invoices: [inv('usd', { currency: ' usd ', exchangeRate: 3.7, amountCents: 300000, taxAmountCents: 54000 })] }).rows.map(r => [r.currency, r.rowState]), [['USD', 'missing']]);
  // a negative rate is no rate
  assert.deepEqual(states({}, [inv('negative', { currency: 'USD', exchangeRate: -3.7 })]), ['negative:unknown']);
  // registrations alone make a profile set: a British VAT number (and one with no place) is not an Israeli seller, even on shekel books
  const gb: TaxProfiles = { books: { registrations: [{ kind: 'vat', place: { country: 'GB' }, number: 'GB1' }, { kind: 'vat', number: 'X' }] } as never };
  assert.deepEqual(states({ profiles: gb }, [inv('gb')]), []);
  assert.deepEqual(states({ profiles: { books: { place: { country: ' il ' } } } as never, bookCurrency: 'USD' }, [inv('padded-place')]), ['padded-place:missing']);
  // with no entity order given, the World label finds the seller
  const world: TaxProfiles = { labels: { 'world:il': { place: { country: 'IL' } as never } } };
  for (const dimensionOrder of [undefined, []]) {
    assert.deepEqual(states({ profiles: world, dimensionOrder }, [inv('il', { dimensions: { world: 'il' } }), inv('none')]), ['il:missing'], String(dimensionOrder));
  }
});
