/**
 * D-36 (us-a): sales tax by place (`salesTaxByPlace.ts`), worked by hand. USD books, Q1 2026:
 *   US|TX  INV-1 $100.00 + $8.25 tax (taxable), INV-2 $50.00 no tax (exempt), CN-1 −$20.00 − $1.65 on INV-1
 *          → gross $130.00, taxable $80.00, exempt $50.00, tax $6.60, 3 documents;
 *   DE     INV-3 €200.00 at 1.1 → $220.00, zero-rated (exempt);  CA|ON INV-7 $40.00 saved as standard (taxable);
 *   IL     INV-8 $15.00 sold by the Israeli label;  US|NY INV-9 $70.00 no tax (exempt);
 *   unplaced INV-6 $30.00 and INV-10 $10.00 + $0.80;  unconverted INV-4 (GBP) and INV-11 (JPY), no rate.
 *   Totals: gross 40 + 220 + 15 + 70 + 130 = $475.00, taxable 40 + 80 = $120.00, exempt 220 + 15 + 70 + 50 = $355.00.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSalesTaxByPlace, type SalesTaxByPlaceDocument } from '../areas/tax/domain/tax/salesTaxByPlace';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';

const doc = (id: string, fields: Partial<SalesTaxByPlaceDocument> = {}): SalesTaxByPlaceDocument => ({ id, status: 'sent', date: '2026-02-01', amountCents: 0, taxAmountCents: 0, ...fields });
const profiles: TaxProfiles = { books: { place: { country: 'US' } }, labels: { 'entity:il': { place: { country: 'IL', city: 'Tel Aviv' } } } };
const customers = [
  { id: 'de', metadata: { taxPlace: { country: 'DE' } } },
  { id: 'cert', metadata: { taxExemption: { number: 'NY-123' } } },
];
const invoices = [
  doc('INV-1', { amountCents: 10000, taxAmountCents: 825, metadata: { taxPlace: { country: 'us', state: 'tx', county: ' Travis ', city: 'Austin' } } }),
  doc('INV-2', { amountCents: 5000, shippingAddress: { state: 'TX', county: 'travis', city: 'AUSTIN' }, issueDate: '2026-03-31', date: undefined }),
  doc('INV-3', { currency: 'EUR', exchangeRate: 1.1, amountCents: 20000, taxTreatment: 'zero_rated', customerId: 'de' }),
  doc('INV-11', { currency: 'JPY', amountCents: 5000 }),
  doc('INV-4', { currency: 'gbp', exchangeRate: 0, amountCents: 5000 }),
  doc('INV-6', { amountCents: 3000 }),
  doc('INV-7', { amountCents: 4000, taxTreatment: 'standard', shippingAddress: { country: 'CA', region: 'on' } }),
  doc('INV-8', { amountCents: 1500, dimensions: { entity: 'il' } }),
  doc('INV-9', { amountCents: 7000, customerId: 'cert', metadata: { taxPlace: { country: 'US' } }, shippingAddress: { state: 'NY' } }),
  doc('INV-10', { amountCents: 1000, taxAmountCents: 80, metadata: { taxPlace: { country: 'US', city: 'Somewhere' } }, shippingAddress: { country: 'US' } }),
  doc('DRAFT', { status: 'draft', amountCents: 999, shippingAddress: { state: 'TX' } }),
  doc('EARLY', { date: '2025-12-31', amountCents: 999, shippingAddress: { state: 'TX' } }),
  doc('LATE', { date: '2026-04-01', amountCents: 999, shippingAddress: { state: 'TX' } }),
];
const creditNotes = [doc('CN-1', { invoiceId: 'INV-1', amountCents: 2000, taxAmountCents: 165 })];
const period = { startDate: '2026-01-01', endDate: '2026-03-31', baseCurrency: 'usd', profiles, order: ['entity'], customers };
const row = (key: string, country: string, state: string, county: string, city: string, gross: number, taxable: number, exempt: number, tax: number, count: number, sample: string | null) => ({
  key, country, state, county, city, grossSalesCents: gross, taxableSalesCents: taxable, exemptSalesCents: exempt, taxCollectedCents: tax, documentCount: count, sampleInvoiceId: sample,
});

test('D-36 us-a: sales tax by place, every bucket and the totals', () => {
  assert.deepEqual(computeSalesTaxByPlace({ ...period, invoices, creditNotes }), {
    rows: [
      row('CA|ON||', 'CA', 'ON', '', '', 4000, 4000, 0, 0, 1, 'INV-7'),
      row('DE|||', 'DE', '', '', '', 22000, 0, 22000, 0, 1, 'INV-3'),
      row('IL|||tel aviv', 'IL', '', '', 'Tel Aviv', 1500, 0, 1500, 0, 1, 'INV-8'),
      row('US|NY||', 'US', 'NY', '', '', 7000, 0, 7000, 0, 1, 'INV-9'),
      row('US|TX|travis|austin', 'US', 'TX', 'Travis', 'Austin', 13000, 8000, 5000, 660, 3, 'INV-1'),
    ],
    totals: { grossSalesCents: 47500, taxableSalesCents: 12000, exemptSalesCents: 35500, taxCollectedCents: 660, documentCount: 7 },
    unplaced: { documentCount: 2, netCents: 4000, taxCents: 80 },
    unconvertedForeign: { documentCount: 2, currencies: ['GBP', 'JPY'] },
  });
});

test('D-36 us-a: the country filter, credit notes alone, and the seller fallback', () => {
  const us = computeSalesTaxByPlace({ ...period, invoices, creditNotes, countryFilter: ' us ' });
  assert.deepEqual(us.rows.map(r => r.key), ['US|NY||', 'US|TX|travis|austin']);
  assert.deepEqual(us.totals, { grossSalesCents: 20000, taxableSalesCents: 8000, exemptSalesCents: 12000, taxCollectedCents: 660, documentCount: 4 });
  // the filter runs after the unplaced count
  assert.deepEqual(us.unplaced, { documentCount: 2, netCents: 4000, taxCents: 80 });
  assert.equal(computeSalesTaxByPlace({ ...period, invoices, creditNotes, countryFilter: 'all' }).rows.length, 5);
  // a credit note with no invoice of its own place: its own place, and never the sample
  const credits = computeSalesTaxByPlace({
    ...period,
    invoices: [doc('INV-8', { status: 'draft', dimensions: { entity: 'il' } })],
    creditNotes: [
      doc('CN-FR', { amountCents: 1000, taxAmountCents: 200, shippingAddress: { country: 'fr' } }),
      // no place and no labels of its own: the credited invoice's labels choose the seller (even a draft invoice)
      doc('CN-IL', { invoiceId: 'INV-8', amountCents: 500 }),
      doc('CN-REF', { invoiceId: 'INV-3', currency: 'EUR', exchangeRate: 1.1, amountCents: 1000 }),
    ],
  });
  assert.deepEqual(credits.rows, [
    row('FR|||', 'FR', '', '', '', -1000, -1000, 0, -200, 1, null),
    row('IL|||tel aviv', 'IL', '', '', 'Tel Aviv', -500, 0, -500, 0, 1, null),
  ]);
  assert.deepEqual(credits.unplaced, { documentCount: 1, netCents: -1100, taxCents: 0 });
  // the seller's place is used only when it is complete enough: a country, and a state when it is the US
  const sold = (books: TaxProfiles['books']) => computeSalesTaxByPlace({ ...period, profiles: { books }, invoices: [doc('OTC', { amountCents: 100 })] });
  assert.deepEqual(sold({ place: { country: 'US', state: 'wa', city: 'Seattle' } }).rows.map(r => r.key), ['US|WA||seattle']);
  assert.deepEqual(sold({ place: { country: '', state: 'OR' } as never }).rows.map(r => r.key), ['US|OR||']);
  assert.deepEqual(sold({ place: { country: '', city: 'Nowhere' } as never }).unplaced.documentCount, 1);
  assert.deepEqual(sold({ place: { country: '' } as never }).unplaced.documentCount, 1);
  assert.deepEqual(sold(undefined).unplaced, { documentCount: 1, netCents: 100, taxCents: 0 });
  assert.deepEqual(computeSalesTaxByPlace({ ...period, profiles: null, order: [], customers: undefined, invoices: [doc('X', { amountCents: 100, customerId: 'gone' })] }).unplaced.documentCount, 1);
});

test('D-36 us-a: exempt or taxable, and currency conversion', () => {
  const one = (fields: Partial<SalesTaxByPlaceDocument>, extra: Partial<Parameters<typeof computeSalesTaxByPlace>[0]> = {}) => {
    const out = computeSalesTaxByPlace({ ...period, ...extra, invoices: [doc('D', { shippingAddress: { state: 'TX' }, amountCents: 1000, ...fields })] });
    const r = out.rows[0];
    return r ? [r.grossSalesCents, r.taxableSalesCents, r.exemptSalesCents, r.taxCollectedCents] : [out.unconvertedForeign.documentCount, out.unconvertedForeign.currencies];
  };
  assert.deepEqual(one({ taxTreatment: 'exempt' }), [1000, 0, 1000, 0]);
  assert.deepEqual(one({ taxTreatment: 'reduced' as never }), [1000, 1000, 0, 0]);
  assert.deepEqual(one({ taxTreatment: ' standard ' as never }), [1000, 1000, 0, 0]);
  assert.deepEqual(one({ taxTreatment: '  ' as never }), [1000, 0, 1000, 0]);
  // tax on the document makes it taxable whatever its saved treatment
  assert.deepEqual(one({ taxTreatment: 'exempt', taxAmountCents: 50 }), [1000, 1000, 0, 50]);
  assert.deepEqual(one({ taxAmountCents: 50, taxInclusive: true }), [950, 950, 0, 50]);
  // the document's own currency is used when it matches the books, whatever the rate
  assert.deepEqual(one({ currency: 'USD', exchangeRate: 2 }), [1000, 0, 1000, 0]);
  assert.deepEqual(one({ currency: ' usd ' }), [1000, 0, 1000, 0]);
  assert.deepEqual(one({ currency: 'EUR', exchangeRate: 1.25, amountCents: 1001, taxAmountCents: 101 }), [1251, 1251, 0, 126]);
  assert.deepEqual(one({ currency: 'JPY', exchangeRate: 0.0067, amountCents: 15000 }), [10050, 0, 10050, 0]);
  assert.deepEqual(one({ currency: 'EUR', exchangeRate: -1 }), [1, ['EUR']]);
  assert.deepEqual(one({ currency: 'EUR', exchangeRate: Number.NaN }), [1, ['EUR']]);
  assert.deepEqual(one({ currency: 'EUR' }, { baseCurrency: 'EUR' }), [1000, 0, 1000, 0]);
  assert.deepEqual(one({ currency: '' }, { baseCurrency: ' ' }), [1000, 0, 1000, 0]);
  assert.deepEqual(one({ currency: 'EUR' }, { baseCurrency: 'eur' }), [1000, 0, 1000, 0]);
  assert.deepEqual(computeSalesTaxByPlace({ ...period, invoices: [doc('A', { currency: '  ', exchangeRate: 0 })], baseCurrency: '' }).unconvertedForeign, { documentCount: 0, currencies: [] });
  assert.deepEqual(computeSalesTaxByPlace({ ...period, invoices: [] }), {
    rows: [], totals: { grossSalesCents: 0, taxableSalesCents: 0, exemptSalesCents: 0, taxCollectedCents: 0, documentCount: 0 },
    unplaced: { documentCount: 0, netCents: 0, taxCents: 0 }, unconvertedForeign: { documentCount: 0, currencies: [] },
  });
});

test('D-36 us-a: the seller is found through the world dimension when no order is given; an address with nothing in it is no address', () => {
  const shop: TaxProfiles = { books: { place: { country: 'US' } }, labels: { 'world:shop': { place: { country: 'GB' } } } };
  const keys = (order: string[] | undefined, fields: Partial<SalesTaxByPlaceDocument> = {}) => {
    const out = computeSalesTaxByPlace({ ...period, profiles: shop, order, invoices: [doc('W', { amountCents: 100, dimensions: { world: 'shop' }, ...fields })] });
    return [out.rows.map(r => r.key), out.unplaced.documentCount];
  };
  assert.deepEqual(keys(undefined), [['GB|||'], 0]);
  assert.deepEqual(keys([]), [['GB|||'], 0]);
  // an order that names another dimension does not reach the world label; the books are US with no state
  assert.deepEqual(keys(['entity']), [[], 1]);
  // an empty address does not stop the seller's place from answering; a county or a city alone is an address
  // with no country, which is not a place, and the seller's place does not replace it
  assert.deepEqual(keys(undefined, { shippingAddress: {} }), [['GB|||'], 0]);
  assert.deepEqual(keys(undefined, { shippingAddress: { county: 'Travis' } }), [[], 1]);
  assert.deepEqual(keys(undefined, { shippingAddress: { city: 'Austin' } }), [[], 1]);
  // the first and last days of the period count, a time of day aside
  const days = computeSalesTaxByPlace({ ...period, invoices: [
    doc('FIRST', { date: '2026-01-01', amountCents: 100, shippingAddress: { state: 'TX' } }),
    doc('LAST', { date: '2026-03-31T23:59:00Z', amountCents: 200, shippingAddress: { state: 'TX' } }),
  ] });
  assert.deepEqual([days.totals.grossSalesCents, days.totals.documentCount], [300, 2]);
});
