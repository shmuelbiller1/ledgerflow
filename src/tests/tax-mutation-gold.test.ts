/**
 * D-63 / D-36: hand-worked cases that kill the mutants Stryker left alive in the three tax libraries
 * (stryker.tax.config.mjs: ilVatReturn.ts, usSalesTaxReturn.ts, resolveLineTax.ts). Each test names the
 * rule it pins; every expected amount is worked out by hand in the comment above it, never by calling
 * the code under test. Tests only — no tax code changed.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { belongsTo, documentEntityLabels, israelVatReturn, type IlVatDocument } from '../areas/tax/domain/tax/ilVatReturn';
import { usSalesTaxReturn, usSalesTaxReturnBoxes, usSaleDestination, type UsSalesDocument } from '../areas/tax/domain/tax/usSalesTaxReturn';
import { resolveLineTax, taxChoiceFor, type TaxComponent } from '../areas/tax/domain/tax/resolveLineTax';
import { resolveSellerProfile, type TaxProfiles } from '../areas/tax/domain/tax/profile';

// ───────────────────────── Israel's VAT return ─────────────────────────

const ilProfiles: TaxProfiles = {
  books: { place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '514000000', place: { country: 'IL' } }] },
  labels: {
    // a second Israeli company in the same books, with its own VAT number
    'world:b': { place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '515999999', place: { country: 'IL' } }] },
    // registered only for the second half of 2026
    'world:h2': { place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '516000000', place: { country: 'IL' }, validFrom: '2026-07-01', validTo: '2026-12-31' }] },
  },
};
const il = (id: string, date: string, amountCents: number, taxAmountCents: number, extra: Partial<IlVatDocument> = {}): IlVatDocument =>
  ({ id, date, status: 'sent', taxVersion: 2, amountCents, taxAmountCents, taxTreatment: 'standard', ...extra }) as IlVatDocument;

describe('D-63 Israel VAT return', () => {
  /**
   * September 2026, 18%:
   *   sale     11,800.00 incl. 1,800.00 VAT                → output 1,800.00
   *   bills    machine 11,800.00 incl. 1,800.00 (fixed)    → input 1,800.00 fixed
   *            stationery 2,360.00 incl. 360.00            → input   360.00 other
   *   credits  machine 1,180.00 incl. 180.00 (fixed)       → input  −180.00 fixed
   *            stationery 590.00 incl. 90.00               → input   −90.00 other
   *   fixed-asset input = 1,800 − 180 = 1,620.00 · other = 360 − 90 = 270.00
   *   to pay = 1,800 − (1,620 + 270) = −90.00 (a refund)
   */
  test('a vendor credit on a fixed asset reduces the fixed-asset input VAT, any other credit the other input VAT', () => {
    const r = israelVatReturn({
      registration: 'vat:IL:514000000', profiles: ilProfiles, order: ['world'], startDate: '2026-09-01', endDate: '2026-09-30',
      invoices: [il('s1', '2026-09-05', 1180000, 180000)],
      bills: [
        il('b1', '2026-09-06', 1180000, 180000, { status: 'unpaid', fixedAsset: true }),
        il('b2', '2026-09-07', 236000, 36000, { status: 'unpaid' }),
      ],
      vendorCredits: [
        il('vc1', '2026-09-20', 118000, 18000, { status: 'applied', fixedAsset: true }),
        il('vc2', '2026-09-21', 59000, 9000, { status: 'applied' }),
      ],
    });
    assert.deepEqual(
      [r.outputVatCents, r.fixedAssetInputVatCents, r.otherInputVatCents, r.toPayCents],
      [180000, 162000, 27000, -9000],
    );
  });

  /**
   * A second currency (yen, 0 decimals) and a third (dinar, 3 decimals) in shekel books, rate per major unit:
   *   sale  ¥118,000 incl. ¥18,000 VAT at 0.025     → ₪2,950.00 incl. ₪450.00  (118,000 × 0.025 = 2,950; 18,000 × 0.025 = 450)
   *   bill  KWD 1.180 incl. KWD 0.180 at 12.0      → ₪14.16 incl. ₪2.16       (1.180 × 12 = 14.16; 0.180 × 12 = 2.16)
   *   output 450.00 − input 2.16 = to pay 447.84 → 44,784 agorot
   */
  test('yen and dinar documents convert at their own decimals before the boxes are added', () => {
    const r = israelVatReturn({
      registration: 'vat:IL:514000000', profiles: ilProfiles, order: ['world'], startDate: '2026-09-01', endDate: '2026-09-30', baseCurrency: 'ILS',
      invoices: [il('jpy', '2026-09-05', 118000, 18000, { currency: 'JPY', exchangeRate: 0.025 })],
      bills: [il('kwd', '2026-09-06', 1180, 180, { status: 'unpaid', currency: 'KWD', exchangeRate: 12 })],
    });
    assert.deepEqual([r.taxableSalesCents, r.outputVatCents, r.otherInputVatCents, r.toPayCents], [250000, 45000, 216, 44784]);
  });

  test('a document of a second Israeli company (its own VAT number) is not in this registration’s return', () => {
    // 1,180.00 incl. 180.00 by world:b — the 514000000 return stays empty; the 515999999 return has it
    const docs = [il('x', '2026-09-10', 118000, 18000, { dimensions: { world: 'b' } })];
    const mine = israelVatReturn({ registration: 'vat:IL:514000000', profiles: ilProfiles, order: ['world'], startDate: '2026-09-01', endDate: '2026-09-30', invoices: docs, bills: [] });
    const theirs = israelVatReturn({ registration: 'vat:IL:515999999', profiles: ilProfiles, order: ['world'], startDate: '2026-09-01', endDate: '2026-09-30', invoices: docs, bills: [] });
    assert.deepEqual([mine.outputVatCents, mine.documentCount], [0, 0]);
    assert.deepEqual([theirs.outputVatCents, theirs.taxableSalesCents, theirs.documentCount], [18000, 100000, 1]);
  });

  test('belongsTo reads the document’s day (issueDate when there is no date; a timestamp cut to its day)', () => {
    const order = ['world'];
    const h2 = { dimensions: { world: 'h2' } };
    // the registration runs 1 Jul – 31 Dec 2026: the last day, written as a timestamp, is inside it
    assert.equal(belongsTo({ id: 'a', issueDate: '2026-12-31T10:00:00Z', ...h2 } as IlVatDocument, ilProfiles, order, 'vat:IL:516000000'), true);
    assert.equal(belongsTo({ id: 'b', date: '2026-08-01', ...h2 } as IlVatDocument, ilProfiles, order, 'vat:IL:516000000'), true);
    assert.equal(belongsTo({ id: 'c', date: '2027-01-01', ...h2 } as IlVatDocument, ilProfiles, order, 'vat:IL:516000000'), false, 'after the registration ended');
    assert.equal(belongsTo({ id: 'd', ...h2 } as IlVatDocument, ilProfiles, order, 'vat:IL:516000000'), false, 'an undated document is not placed in a dated registration');
  });

  test('entity labels: a null first line or a non-object label set falls back to the document’s own labels', () => {
    assert.deepEqual(documentEntityLabels({ items: [null], dimensions: { world: 'b' } }), { world: 'b' });
    assert.deepEqual(documentEntityLabels({ items: [{ dimensions: 'world:b' }], dimensions: { world: 'h2' } }), { world: 'h2' });
    assert.deepEqual(documentEntityLabels({ splits: [{ dimensions: { world: 'b' } }], dimensions: { world: 'h2' } }), { world: 'b' }, 'a bill’s first split wins');
  });
});

// ───────────────────────── a US state sales-tax return ─────────────────────────

const usProfiles: TaxProfiles = {
  books: { place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '3200', place: { country: 'US', state: 'TX' } }] },
  labels: {
    // an Oklahoma company in the same books: permit in Oklahoma only
    'world:ok': { place: { country: 'US', state: 'OK' }, registrations: [{ kind: 'sales_tax', number: '77', place: { country: 'US', state: 'OK' } }] },
  },
};
const TX = { country: 'US', state: 'TX' };
const customers = [
  { id: 'tx', metadata: { taxPlace: TX } },
  { id: 'ok', metadata: { taxPlace: { country: 'US', state: 'OK' } } },
  { id: 'resale', metadata: { taxPlace: TX, taxExemption: { number: 'RESALE-9', expires: '2027-12-31' } } },
  { id: 'nowhere', metadata: { taxPlace: { country: 'US' } } },
];
const us = (id: string, net: number, tax: number, extra: Partial<UsSalesDocument> = {}): UsSalesDocument =>
  ({ id, date: '2026-08-10', status: 'sent', taxVersion: 2, amountCents: net + tax, taxAmountCents: tax, customerId: 'tx', taxTreatment: 'standard',
     taxBreakdown: tax ? [{ name: 'Texas state sales tax', rate: 0, taxCents: tax }] : [], ...extra }) as UsSalesDocument;
const q3 = (invoices: UsSalesDocument[], creditNotes: UsSalesDocument[] = [], registration = 'sales_tax:US-TX:3200') =>
  usSalesTaxReturn({ registration, profiles: usProfiles, order: ['world'], customers, startDate: '2026-07-01', endDate: '2026-09-30', invoices, creditNotes });

describe('D-63 US state sales-tax return', () => {
  /** Each sale 100.00 + 8.25: the first and last day of the quarter count, the days either side do not. */
  test('the period is inclusive at both ends; a timestamp counts on its day; issueDate stands in for date', () => {
    const r = q3([
      us('jun30', 10000, 825, { date: '2026-06-30' }),
      us('jul01', 10000, 825, { date: '2026-07-01' }),
      us('sep30', 10000, 825, { date: '2026-09-30T23:30:00Z' }),
      us('oct01', 10000, 825, { date: '2026-10-01' }),
      us('issued', 10000, 825, { date: undefined, issueDate: '2026-08-15' }),
    ]);
    // 3 sales × 100.00 = 300.00 gross; 3 × 8.25 = 24.75 tax
    assert.deepEqual([r.documentCount, r.grossSalesCents, r.taxCollectedCents], [3, 30000, 2475]);
    assert.deepEqual(r.invoiceIds, ['jul01', 'sep30', 'issued']);
  });

  test('a draft is not a sale, wherever its date', () => {
    const r = q3([us('d', 10000, 825, { status: 'draft' }), us('v', 10000, 825, { status: 'void' })]);
    assert.deepEqual([r.documentCount, r.grossSalesCents, r.taxCollectedCents, r.invoiceIds.length], [0, 0, 0, 0]);
  });

  /**
   * Which sales are exempt (all Q3, all to Texas):
   *   a standard, 100.00 + 8.25                   → taxable 100.00, tax 8.25
   *   b exempt treatment, 50.00                   → exempt   50.00
   *   c zero-rated treatment, 30.00               → exempt   30.00
   *   d standard treatment but 0 tax, 20.00       → taxable  20.00 (a taxable sale is never reclassified)
   *   e no treatment and 0 tax, 10.00             → exempt   10.00
   *   f resale certificate, standard 80.00 + 6.60 → exempt   80.00, the 6.60 collected still reported
   *   gross 290.00 · exempt 170.00 · taxable 120.00 · tax 14.85
   */
  test('exempt sales: certificate, exempt or zero-rated treatment, or no tax without a standard treatment', () => {
    const r = q3([
      us('a', 10000, 825),
      us('b', 5000, 0, { taxTreatment: 'exempt' }),
      us('c', 3000, 0, { taxTreatment: 'zero_rated' }),
      us('d', 2000, 0, { taxTreatment: 'standard' }),
      us('e', 1000, 0, { taxTreatment: undefined }),
      us('f', 8000, 660, { customerId: 'resale' }),
    ]);
    assert.deepEqual([r.grossSalesCents, r.exemptSalesCents, r.taxableSalesCents, r.taxCollectedCents], [29000, 17000, 12000, 1485]);
  });

  test('an exempt or zero-rated treatment is exempt even when the document carries tax (the treatment decides)', () => {
    // 40.00 net with a 3.30 tax figure, marked exempt; 60.00 net with 4.95, marked zero-rated → both exempt, 8.25 still reported
    const r = q3([us('x', 4000, 330, { taxTreatment: 'exempt' }), us('z', 6000, 495, { taxTreatment: 'zero_rated' })]);
    assert.deepEqual([r.grossSalesCents, r.exemptSalesCents, r.taxableSalesCents, r.taxCollectedCents], [10000, 10000, 0, 825]);
  });

  test('a sale that carries tax is taxable whatever its treatment says, unless that is exempt or zero-rated', () => {
    // 100.00 + 8.25 with no treatment recorded, and 50.00 + 4.13 marked out of scope: both taxable (tax was charged)
    const r = q3([us('nt', 10000, 825, { taxTreatment: undefined }), us('oos', 5000, 413, { taxTreatment: 'out_of_scope' })]);
    assert.deepEqual([r.grossSalesCents, r.exemptSalesCents, r.taxableSalesCents, r.taxCollectedCents], [15000, 0, 15000, 1238]);
  });

  /**
   * Dollar return, sales booked in yen and in dinars (rate per major unit, rounded to the cent):
   *   ¥10,000 + ¥825 tax at 0.0067 USD   → $67.00 net (10,000 × 0.0067), $5.53 tax (825 × 0.0067 = 5.5275)
   *   KWD 1.000 + 0.083 at 3.25 USD      → $3.25 net (1.000 × 3.25), $0.27 tax (0.083 × 3.25 = 0.26975)
   *   gross 70.25 · tax 5.80
   */
  test('yen and dinar sales come into the dollar return at their own decimals', () => {
    const r = q3([
      us('jpy', 10000, 825, { currency: 'JPY', exchangeRate: 0.0067 }),
      us('kwd', 1000, 83, { currency: 'KWD', exchangeRate: 3.25 }),
    ]);
    assert.deepEqual([r.grossSalesCents, r.taxableSalesCents, r.taxCollectedCents], [7025, 7025, 580]);
  });

  test('a company without this permit is not in this return, even selling into the state', () => {
    // the Oklahoma company sells 100.00 + 8.25 to a Texas customer: not in Texas permit 3200's return
    const r = q3([us('okco', 10000, 825, { dimensions: { world: 'ok' } })]);
    assert.deepEqual([r.documentCount, r.grossSalesCents], [0, 0]);
  });

  test('only a credit note follows its invoice; an invoice that names another invoice keeps its own destination', () => {
    const texasSale = us('i1', 10000, 825, { metadata: { taxPlace: TX } });
    // an Oklahoma customer's invoice that happens to carry invoiceId → still Oklahoma, not in Texas
    const r = q3([texasSale, us('i2', 5000, 0, { customerId: 'ok', invoiceId: 'i1' })]);
    assert.deepEqual([r.documentCount, r.grossSalesCents], [1, 10000]);
    // a credit note of 10.00 + 0.83 on i1, for a customer who has moved to Oklahoma, still reduces Texas
    const withCredit = q3([texasSale], [us('c1', 1000, 83, { customerId: 'ok', invoiceId: 'i1', status: 'applied', taxBreakdown: [] })]);
    assert.deepEqual([withCredit.grossSalesCents, withCredit.taxCollectedCents, withCredit.invoiceIds], [9000, 742, ['i1']]);
  });

  test('a credit note on an invoice saved without metadata does not break the return', () => {
    const bare = us('i9', 10000, 825, { metadata: undefined });
    const r = q3([bare], [us('c9', 1000, 83, { invoiceId: 'i9', status: 'applied' })]);
    // 100.00 − 10.00 = 90.00; 8.25 − 0.83 = 7.42; the Texas part 8.25 − 0.83 = 7.42
    assert.deepEqual([r.grossSalesCents, r.taxCollectedCents], [9000, 742]);
    assert.deepEqual(r.byJurisdiction, [{ name: 'Texas state sales tax', taxCents: 742 }]);
  });

  test('a document without a tax breakdown adds no nameless jurisdiction', () => {
    const r = q3([us('n', 10000, 825, { taxBreakdown: undefined })]);
    assert.deepEqual(r.byJurisdiction, []);
    assert.equal(r.taxCollectedCents, 825);
  });

  test('an unplaced credit note is listed as a credit, with negative figures', () => {
    // no state anywhere: the customer is "US" only, the sale and credit record no place
    const r = q3([us('u1', 10000, 825, { customerId: 'nowhere' })], [us('u2', 2000, 165, { customerId: 'nowhere', status: 'applied' })]);
    assert.deepEqual(r.unplaced.documents, [
      { id: 'invoice:u1', netCents: 10000, taxCents: 825 },
      { id: 'credit:u2', netCents: -2000, taxCents: -165 },
    ]);
    assert.deepEqual([r.unplaced.documentCount, r.unplaced.netCents, r.unplaced.taxCents], [2, 8000, 660]);
  });

  test('an exchange rate of zero or below is no rate: the amount stays as recorded', () => {
    const r = q3([us('r0', 10000, 825, { exchangeRate: 0 }), us('rneg', 10000, 825, { exchangeRate: -2 })]);
    assert.deepEqual([r.grossSalesCents, r.taxCollectedCents], [20000, 1650]);
  });

  test('a ship-to address with a state and no country is a US address', () => {
    assert.deepEqual(usSaleDestination(us('s', 1, 0, { shippingAddress: { state: 'TX' } }), undefined, undefined, 'OK'), { abroad: false, state: 'TX' });
    const r = q3([us('ship', 10000, 825, { customerId: 'ok', shippingAddress: { state: 'TX' } })]);
    assert.deepEqual([r.documentCount, r.grossSalesCents], [1, 10000]);
  });

  test('the state comes only from a sales-tax permit key; anything else has no state', () => {
    assert.equal(q3([], [], 'vat:IL:514000000').state, '');
    assert.equal(q3([], [], 'old-sales_tax:US-TX:3200').state, '', 'the key must start with sales_tax');
    assert.equal(q3([], [], 'sales_tax:US-TX:3200').state, 'TX');
  });

  test('the nine filed boxes carry the server’s labels and only the sales figures', () => {
    // gross 1,400.00 · exempt 500.00 · tax 74.25
    assert.deepEqual(usSalesTaxReturnBoxes({ grossSalesCents: 140000, exemptSalesCents: 50000, taxCollectedCents: 7425 }), [
      { key: '1', label: 'Sales tax collected', cents: 7425 },
      { key: '2', label: 'Reverse charge', cents: 0 },
      { key: '3', label: 'Total tax due', cents: 7425 },
      { key: '4', label: 'Input tax', cents: 0 },
      { key: '5', label: 'Net tax payable', cents: 7425 },
      { key: '6', label: 'Gross sales', cents: 140000 },
      { key: '7', label: 'Purchases', cents: 0 },
      { key: '8', label: 'Zero-rated sales', cents: 0 },
      { key: '9', label: 'Exempt sales', cents: 50000 },
    ]);
  });
});

// ───────────────────────── the line-tax resolver ─────────────────────────

const ilBooks: TaxProfiles = {
  books: { place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '514000000', place: { country: 'IL' } }] },
  labels: {
    'world:eilat': { place: { country: 'IL', city: 'Eilat' }, registrations: [{ kind: 'vat', number: '517000000', place: { country: 'IL' } }] },
    'world:eilat-he': { place: { country: 'IL', city: 'אילת' }, registrations: [{ kind: 'vat', number: '517000000', place: { country: 'IL' } }] },
    'world:eilat-district': { place: { country: 'IL', district: 'Eilat' }, registrations: [{ kind: 'vat', number: '517000000', place: { country: 'IL' } }] },
    'world:de': { place: { country: 'DE' }, registrations: [{ kind: 'vat', number: 'DE123', place: { country: 'DE' } }] },
    'world:fr': { place: { country: 'FR' }, registrations: [{ kind: 'vat', number: 'FR9', place: { country: 'FR' } }] },
    'world:gb': { place: { country: 'GB' }, registrations: [{ kind: 'vat', number: 'GB5', place: { country: 'GB' } }] },
    // a British company holding only an Irish VAT number: no VAT registration in its own country
    'world:gb-ie': { place: { country: 'GB' }, registrations: [{ kind: 'vat', number: 'IE7', place: { country: 'IE' } }] },
  },
};
const seller = (label?: string) => resolveSellerProfile(ilBooks, label ? { world: label } : {}, ['world']);
const date = '2026-10-11';
const vat = (name: string, rate: number): TaxComponent[] => [{ level: 'country', name, rate }];

describe('D-63 line tax', () => {
  test('a sale into Eilat by a dealer from outside is zero-rated, on the s.5 conditions, with the ordinary rate beside it', () => {
    const r = resolveLineTax({ seller: seller(), buyer: { country: 'IL', city: 'Eilat' }, date });
    assert.deepEqual([r.reason, r.rate, r.treatment, r.registration, r.ordinaryRate], ['zero-area', 0, 'zero_rated', 'vat:IL:514000000', 0.18]);
    assert.match(String(r.conditions), /^goods sold to a dealer resident in Eilat for its business there \(Eilat Free Trade Zone Law, s\.5\)/);
  });

  test('a dealer resident in Eilat selling there is exempt — however its own place is written (city, Hebrew, district)', () => {
    for (const label of ['eilat', 'eilat-he', 'eilat-district']) {
      const r = resolveLineTax({ seller: seller(label), buyer: { country: 'IL', city: 'Eilat' }, date });
      assert.deepEqual([r.reason, r.treatment, r.registration, r.ordinaryRate], ['exempt-area', 'exempt', 'vat:IL:517000000', 0.18], label);
      assert.match(String(r.conditions), /^the seller is a dealer resident in Eilat and the goods or services are supplied and used in Eilat/, label);
    }
  });

  test('an Eilat dealer selling into another zero area is zero-rated on that area’s conditions, not exempt', () => {
    const dutyFree = resolveLineTax({ seller: seller('eilat'), buyer: { country: 'IL', district: 'duty-free' }, date });
    assert.deepEqual([dutyFree.reason, dutyFree.treatment], ['zero-area', 'zero_rated']);
    assert.match(String(dutyFree.conditions), /^a sale to a traveller leaving the country/);
    // Gaza and Judea–Samaria have no text of their own: the export-area conditions apply
    for (const district of ['gaza', 'judea-samaria']) {
      const r = resolveLineTax({ seller: seller(), buyer: { country: 'IL', district }, date });
      assert.deepEqual([r.reason, r.treatment], ['zero-area', 'zero_rated'], district);
      assert.match(String(r.conditions), /treated as an export\)$/, district);
    }
  });

  test('an Israeli sale abroad is zero-rated on the s.30 conditions, never on the EU/UK export text', () => {
    const r = resolveLineTax({ seller: seller(), buyer: { country: 'DE' }, date });
    assert.deepEqual([r.reason, r.treatment, r.ordinaryRate, r.registration], ['export', 'zero_rated', 0.18, 'vat:IL:514000000']);
    assert.match(String(r.conditions), /as VAT Law s\.30 sets out/);
  });

  test('a rate table that taxes a place in Eilat at 18% is taxed: only a 0% line is a special area', () => {
    const r = resolveLineTax({ seller: seller(), buyer: { country: 'IL', city: 'Eilat' }, date, tables: { IL: () => vat('VAT', 0.18) } });
    assert.deepEqual([r.reason, r.rate, r.treatment], ['taxed', 0.18, undefined]);
  });

  test('outside Israel: a 0% district is a zero area; a 0% line without a district, or a taxed district, is "taxed"', () => {
    const gbTable = { GB: (place: { district?: string }) => (place.district === 'Zone' ? vat('Zone', 0) : place.district === 'Kent' ? vat('VAT', 0.2) : vat('Zero', 0)) };
    const gb = seller('gb');
    const zone = resolveLineTax({ seller: gb, buyer: { country: 'GB', district: 'Zone' }, date, tables: gbTable });
    assert.deepEqual([zone.reason, zone.rate, zone.registration, 'treatment' in zone], ['zero-area', 0, 'vat:GB:GB5', false]);
    assert.equal(resolveLineTax({ seller: gb, buyer: { country: 'GB' }, date, tables: gbTable }).reason, 'taxed');
    assert.equal(resolveLineTax({ seller: gb, buyer: { country: 'GB', district: 'Kent' }, date, tables: gbTable }).reason, 'taxed');
  });

  test('every EU member state: a German sale there is intra-EU at 19%; outside the EU it is an export', () => {
    const members = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DK', 'EE', 'EL', 'GR', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
    const tables = { DE: () => vat('DE VAT', 0.19) };
    for (const country of members) {
      const r = resolveLineTax({ seller: seller('de'), buyer: { country }, date, tables });
      assert.deepEqual([r.reason, r.rate, r.treatment, r.ordinaryRate, r.registration], ['intra-eu', 0.19, 'zero_rated', 0.19, 'vat:DE:DE123'], country);
    }
    // a lower-case code is the same country
    assert.equal(resolveLineTax({ seller: seller('de'), buyer: { country: 'nl' }, date, tables }).reason, 'intra-eu');
    for (const country of ['GB', 'CH', 'NO', 'US', 'IL']) {
      assert.equal(resolveLineTax({ seller: seller('de'), buyer: { country }, date, tables }).reason, 'export', country);
    }
  });

  test('intra-EU without the seller’s own rate table: nothing is guessed', () => {
    assert.deepEqual(resolveLineTax({ seller: seller('fr'), buyer: { country: 'DE' }, date }), { reason: 'no-rate-table', components: [], rate: 0, registration: 'vat:FR:FR9' });
  });

  test('an export with no home table names no ordinary rate (the field is absent, not undefined)', () => {
    const r = resolveLineTax({ seller: seller('gb'), buyer: { country: 'US', state: 'NY' }, date });
    assert.deepEqual([r.reason, r.treatment, r.registration], ['export', 'zero_rated', 'vat:GB:GB5']);
    assert.equal('ordinaryRate' in r, false);
    assert.match(String(r.conditions), /UK VATA 1994 s\.30\(6\)/);
  });

  test('a home sale with no table: no rate is guessed, the registration is still named', () => {
    assert.deepEqual(resolveLineTax({ seller: seller('gb'), buyer: { country: 'GB' }, date }), { reason: 'no-rate-table', components: [], rate: 0, registration: 'vat:GB:GB5' });
  });

  test('a VAT number in another country does not register a seller at home', () => {
    assert.deepEqual(resolveLineTax({ seller: seller('gb-ie'), buyer: { country: 'GB' }, date, tables: { GB: () => vat('VAT', 0.2) } }), { reason: 'not-registered', components: [], rate: 0 });
  });

  test('a seller with no place has no table, even when the buyer has one', () => {
    const placeless = { ...seller(), place: undefined } as unknown as ReturnType<typeof seller>;
    assert.deepEqual(resolveLineTax({ seller: placeless, buyer: { country: 'IL' }, date }), { reason: 'no-rate-table', components: [], rate: 0 });
  });
});

describe('D-63 the tax choice for a rate', () => {
  const eff = (c: Array<{ rate: number }>) => c.reduce((s, x) => s + x.rate, 0);

  test('0% prefers the exempt code over an earlier zero-rated one; with no exempt code, any code worth 0%', () => {
    const zr = { id: 'zr0', treatment: 'zero_rated', components: [] as Array<{ rate: number }> };
    const ex = { id: 'ex', treatment: 'exempt', components: [] as Array<{ rate: number }> };
    const std = { id: 'vat18', treatment: 'standard', components: [{ rate: 0.18 }] };
    assert.deepEqual(taxChoiceFor(0, [zr, ex, std], eff), { taxCodeId: 'ex', taxRate: 0 });
    assert.deepEqual(taxChoiceFor(0, [std, zr], eff), { taxCodeId: 'zr0', taxRate: 0 });
  });

  test('a positive rate takes a taxing code only, and a code without a treatment is taxing', () => {
    const oddZr = { id: 'zr', treatment: 'zero_rated', components: [{ rate: 0.18 }] };
    const std = { id: 'vat18', treatment: 'standard', components: [{ rate: 0.18 }] };
    assert.deepEqual(taxChoiceFor(0.18, [oddZr, std], eff), { taxCodeId: 'vat18', taxRate: 0 });
    assert.deepEqual(taxChoiceFor(0.17, [{ id: 'plain', components: [{ rate: 0.17 }] }], eff), { taxCodeId: 'plain', taxRate: 0 });
    // no code at 0.18 among the non-taxing: a custom 18%
    assert.deepEqual(taxChoiceFor(0.18, [oddZr], eff), { taxCodeId: undefined, taxRate: 18 });
  });

  test('a special-area treatment decides only a 0% line; without the code it is named as missing', () => {
    const std = { id: 'vat18', treatment: 'standard', components: [{ rate: 0.18 }] };
    const ex = { id: 'ex', treatment: 'exempt', components: [] as Array<{ rate: number }> };
    assert.deepEqual(taxChoiceFor(0.18, [ex, std], eff, 'exempt'), { taxCodeId: 'vat18', taxRate: 0 }, 'a positive rate ignores the treatment');
    assert.deepEqual(taxChoiceFor(0, [ex, std], eff, 'zero_rated'), { taxCodeId: undefined, taxRate: 0, missing: 'zero_rated' });
    assert.deepEqual(taxChoiceFor(0, [std, ex], eff, 'exempt'), { taxCodeId: 'ex', taxRate: 0 });
  });
});
