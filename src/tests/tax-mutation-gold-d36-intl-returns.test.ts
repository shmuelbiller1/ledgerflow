/**
 * D-36 (intl): one return per registration (`returnsByRegistration.ts`), worked by hand. ILS books, January 2026.
 *
 * Israel VAT 514000111: inv-1 ₪1,000.00 + ₪180.00 VAT; inv-2 $100.00 + $18.00 at 3.7 → ₪370.00 + ₪66.60; bill-1
 * ₪200.00 + ₪36.00 input VAT on equipment. To pay 180.00 + 66.60 − 36.00 = ₪210.60. inv-3 (EUR, no rate) cannot be
 * put in shekels: counted apart and the return stays open.
 * Texas permit 3200: usInv-1 $1,000.00 + $82.50 (its USD→ILS rate 3.7 is not a rate to dollars and is dropped);
 * usCn-1 −$100.00 − $8.25 on it → tax collected $74.25. usInv-2 in EUR on shekel books cannot be put in dollars.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { israelVatReturnWithBoxes, type IlVatDocument } from '../areas/tax/domain/tax/ilVatReturn';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';
import {
  buildReturnsByRegistration,
  listActiveRegistrations,
  prepareUsSalesTaxReturn,
  type BuildRegistrationReturnsInput,
} from '../areas/tax/domain/tax/returnsByRegistration';
import { usSalesTaxReturnBoxes, type UsSalesDocument } from '../areas/tax/domain/tax/usSalesTaxReturn';

const profiles: TaxProfiles = {
  books: {
    name: 'Acme IL Ltd', place: { country: 'IL' },
    registrations: [
      { kind: 'vat', number: '514000111', place: { country: 'IL' }, filing: 'monthly' },
      { kind: 'employer', number: '900111222', place: { country: 'IL' } },
      { kind: 'vat', number: '514000111', place: { country: 'IL' }, filing: 'bimonthly' },
      { kind: 'vat', number: '999', place: { country: 'IL' }, validTo: '2025-12-31' },
      { kind: 'vat', number: '888', place: { country: 'IL' }, validFrom: '2026-02-01' },
    ],
  },
  labels: {
    'world:us-tx': { name: 'Acme Texas LLC', place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '3200', place: { country: 'US', state: 'TX' }, filing: 'quarterly', validFrom: '2026-01-31', validTo: '2026-12-31' }] },
    'world:a-uk': { registrations: [{ kind: 'vat', number: 'GB123', place: { country: 'GB' }, validTo: '2026-01-01' }, { kind: 'sales_tax', number: 'X', place: { country: 'US' } }] },
  },
};
const il = (id: string, fields: Partial<IlVatDocument> = {}): IlVatDocument => ({ id, status: 'sent', date: '2026-01-10', currency: 'ILS', taxVersion: 2, ...fields }) as IlVatDocument;
const us = (id: string, fields: Partial<UsSalesDocument> = {}): UsSalesDocument => ({ id, status: 'sent', date: '2026-01-31', currency: 'USD', taxVersion: 2, dimensions: { world: 'us-tx' }, ...fields }) as UsSalesDocument;
const base = (): BuildRegistrationReturnsInput => ({
  profiles, order: ['world'], startDate: '2026-01-01', endDate: '2026-01-31', baseCurrency: ' ils ',
  invoices: [
    il('inv-1', { amountCents: 118000, taxAmountCents: 18000 }),
    il('inv-2', { currency: 'USD', exchangeRate: 3.7, amountCents: 11800, taxAmountCents: 1800 }),
    il('inv-3', { currency: 'EUR', amountCents: 11800, taxAmountCents: 1800 }),
  ],
  creditNotes: [],
  bills: [il('bill-1', { status: 'open', date: '2026-01-12', amountCents: 23600, taxAmountCents: 3600, fixedAsset: true } as Partial<IlVatDocument>)],
  vendorCredits: [],
  usInvoices: [
    us('usInv-1', { exchangeRate: 3.7, amountCents: 108250, taxAmountCents: 8250, shippingAddress: { country: 'US', state: 'TX' }, taxBreakdown: [{ name: 'Texas state sales tax', rate: 0.0625, taxCents: 6250 }, { name: 'Austin', rate: 0.02, taxCents: 2000 }] }),
    us('usInv-2', { currency: 'EUR', exchangeRate: 4, amountCents: 1000, taxAmountCents: 0, shippingAddress: { state: 'TX' } }),
    us('usInv-abroad', { currency: 'EUR', exchangeRate: 4, amountCents: 1000, shippingAddress: { country: 'DE', state: 'BE' } }),
    us('usInv-ca', { currency: 'EUR', exchangeRate: 4, amountCents: 1000, shippingAddress: { state: 'CA' } }),
    us('usInv-israeli', { currency: 'EUR', exchangeRate: 4, amountCents: 1000, dimensions: undefined, shippingAddress: { state: 'TX' } }),
    us('usInv-early', { currency: 'EUR', date: '2025-12-31', amountCents: 1000, shippingAddress: { state: 'TX' } }),
    us('usInv-draft', { currency: 'EUR', status: 'draft', amountCents: 1000, shippingAddress: { state: 'TX' } }),
  ],
  usCreditNotes: [us('usCn-1', { invoiceId: 'usInv-1', amountCents: 10825, taxAmountCents: 825, dimensions: undefined })],
  customers: [],
});

test('D-36 intl: the registrations in force, each once, books first then labels by key', () => {
  assert.deepEqual(listActiveRegistrations(profiles, '2026-01-01', '2026-01-31').map(r => [r.key, r.holderLabel, r.registration.filing]), [
    ['vat:IL:514000111', 'Acme IL Ltd', 'monthly'],
    ['employer:IL:900111222', 'Acme IL Ltd', undefined],
    ['vat:GB:GB123', 'world:a-uk', undefined],
    ['sales_tax:US:X', 'world:a-uk', undefined],
    ['sales_tax:US-TX:3200', 'Acme Texas LLC', 'quarterly'],
  ]);
  assert.deepEqual(listActiveRegistrations(profiles, '2026-01-02', '2026-01-30').map(r => r.key), ['vat:IL:514000111', 'employer:IL:900111222', 'sales_tax:US:X']);
  assert.deepEqual(listActiveRegistrations({ books: { registrations: [{ kind: 'vat', number: '1', place: { country: 'IL' } }] } }, '2026-01-01', '2026-01-31').map(r => r.holderLabel), ['Books']);
  assert.deepEqual(listActiveRegistrations(null, '2026-01-01', '2026-01-31'), []);
  assert.deepEqual(listActiveRegistrations({ labels: { 'w:x': {} } }, '2026-01-01', '2026-01-31'), []);
});

test('D-36 intl: the rows, worked by hand', () => {
  const input = base();
  const rows = buildReturnsByRegistration(input);
  assert.deepEqual(rows.map(r => [r.key, r.holderLabel, r.kind, r.number, r.engine, r.outputCurrency, r.status, r.documentCount, r.netPayableCents, r.unconvertedCount, r.changesSinceFiling, r.filing]), [
    ['vat:IL:514000111', 'Acme IL Ltd', 'vat', '514000111', 'il_vat', 'ILS', 'open', 3, 21060, 1, null, 'monthly'],
    ['employer:IL:900111222', 'Acme IL Ltd', 'employer', '900111222', 'schedule_only', 'ILS', 'open', 0, null, 0, null, undefined],
    ['vat:GB:GB123', 'world:a-uk', 'vat', 'GB123', 'schedule_only', 'ILS', 'open', 0, null, 0, null, undefined],
    ['sales_tax:US:X', 'world:a-uk', 'sales_tax', 'X', 'schedule_only', 'ILS', 'open', 0, null, 0, null, undefined],
    ['sales_tax:US-TX:3200', 'Acme Texas LLC', 'sales_tax', '3200', 'us_sales_tax', 'USD', 'open', 2, 7425, 1, null, 'quarterly'],
  ]);
  const [ilRow, employer, , , tx] = rows;
  assert.deepEqual(employer, {
    key: 'employer:IL:900111222', holderLabel: 'Acme IL Ltd', kind: 'employer', number: '900111222', place: { country: 'IL' }, filing: undefined,
    engine: 'schedule_only', outputCurrency: 'ILS', status: 'open', documentCount: 0, netPayableCents: null, boxes: [], unconvertedCount: 0, filedCopy: undefined, changesSinceFiling: null,
  });
  // the Israeli return is the VAT engine's over the documents that are in shekels or carry a rate
  const engine = israelVatReturnWithBoxes({ registration: 'vat:IL:514000111', profiles, order: ['world'], invoices: input.invoices.slice(0, 2), creditNotes: [], bills: input.bills, vendorCredits: [], startDate: '2026-01-01', endDate: '2026-01-31', baseCurrency: 'ILS' });
  assert.deepEqual(ilRow.ilVat, engine.return);
  assert.deepEqual(ilRow.boxes, engine.boxes);
  assert.deepEqual([ilRow.ilVat?.outputVatCents, ilRow.ilVat?.fixedAssetInputVatCents, ilRow.ilVat?.toPayCents], [24660, 3600, 21060]);
  assert.equal(ilRow.usSales, undefined);
  // the Texas return: dollars only, the credit note on its invoice
  assert.deepEqual([tx.usSales?.taxCollectedCents, tx.usSales?.grossSalesCents, tx.usSales?.invoiceIds, tx.usSales?.byJurisdiction], [
    // the parts of the invoice less the credit note's 8.25, taken from them as the invoice splits its tax: they are the 74.25
    7425, 90000, ['usInv-1'], [{ name: 'Austin', taxCents: 1800 }, { name: 'Texas state sales tax', taxCents: 5625 }],
  ]);
  assert.deepEqual(tx.boxes, usSalesTaxReturnBoxes(tx.usSales!));
  assert.equal(tx.ilVat, undefined);
  assert.deepEqual(tx.place, { country: 'US', state: 'TX' });
});

test('D-36 intl: ready, filed and open, and which filed copy belongs to a row', () => {
  const ready = base();
  ready.invoices = ready.invoices.slice(0, 2);
  ready.usInvoices = [ready.usInvoices[0]];
  const rows = buildReturnsByRegistration(ready);
  assert.deepEqual(rows.map(r => r.status), ['ready', 'open', 'open', 'open', 'ready']);
  assert.deepEqual([rows[0].changesSinceFiling, rows[4].changesSinceFiling], [null, null]);
  assert.deepEqual(buildReturnsByRegistration({ ...ready, provisional: true }).map(r => [r.status, r.changesSinceFiling]), [['open', null], ['open', null], ['open', null], ['open', null], ['open', null]]);
  // a Texas sale with no state recorded keeps the Texas return open
  const unplaced = buildReturnsByRegistration({ ...ready, usInvoices: [...ready.usInvoices, us('usInv-nowhere', { amountCents: 500, metadata: { taxPlace: { country: 'US' } } })] });
  assert.deepEqual([unplaced[4].status, unplaced[4].usSales?.unplaced.documentCount], ['open', 1]);

  const boxes = (cents: number) => [{ key: '1', label: 'Sales tax collected', cents }];
  const filed = buildReturnsByRegistration({ ...ready, filedReturns: [
    { id: 'old-period', registration: 'sales_tax:US-TX:3200', startDate: '2026-01-01', endDate: '2026-01-30', boxes: boxes(1) },
    { id: 'tx', registration: 'sales_tax:US-TX:3200', startDate: '2026-01-01', endDate: '2026-01-31', boxes: boxes(7000) },
    { id: 'emp', registration: 'employer:IL:900111222', startDate: '2026-01-01', endDate: '2026-01-31' },
    { id: 'whole-vat', kind: 'vat', startDate: '2026-01-01', endDate: '2026-01-31' },
  ] });
  assert.deepEqual(filed.map(r => [r.status, r.filedCopy?.id]), [['ready', undefined], ['filed', 'emp'], ['open', undefined], ['open', undefined], ['filed', 'tx']]);
  assert.deepEqual(filed[4].changesSinceFiling?.map(c => [c.key, c.label]).slice(0, 1), [['1', 'Sales tax collected']]);
  assert.ok((filed[4].changesSinceFiling || []).length >= 1);
  // the same filed copy on an incomplete return is not compared
  assert.equal(buildReturnsByRegistration({ ...ready, provisional: true, filedReturns: [{ id: 'tx', registration: 'sales_tax:US-TX:3200', startDate: '2026-01-01', endDate: '2026-01-31', boxes: boxes(7000) }] })[4].changesSinceFiling, null);
  const ilFiled = buildReturnsByRegistration({ ...ready, filedReturns: [{ id: 'il', registration: 'vat:IL:514000111', startDate: '2026-01-01', endDate: '2026-01-31', boxes: rows[0].boxes }] });
  assert.deepEqual([ilFiled[0].status, ilFiled[0].changesSinceFiling], ['filed', []]);
  assert.equal(buildReturnsByRegistration({ ...ready, provisional: true, filedReturns: [{ id: 'il', registration: 'vat:IL:514000111', startDate: '2026-01-01', endDate: '2026-01-31', boxes: rows[0].boxes }] })[0].changesSinceFiling, null);

  // a copy filed for the whole workspace (no registration) belongs to the only registration of its kind
  const solo = (registrations: NonNullable<TaxProfiles['books']>['registrations'], filedReturns: BuildRegistrationReturnsInput['filedReturns']) =>
    buildReturnsByRegistration({ ...ready, profiles: { books: { place: { country: 'IL' }, registrations } }, filedReturns }).map(r => `${r.key}:${r.filedCopy?.id || '-'}`);
  const vat = { kind: 'vat' as const, number: '1', place: { country: 'IL' } };
  const vat2 = { ...vat, number: '2' };
  const tax = { kind: 'sales_tax' as const, number: '3', place: { country: 'US', state: 'TX' } };
  const emp = { kind: 'employer' as const, number: '4', place: { country: 'IL' } };
  const whole = (id: string, kind?: string, fields: Record<string, string> = {}) => ({ id, ...(kind ? { kind } : {}), startDate: '2026-01-01', endDate: '2026-01-31', ...fields });
  assert.deepEqual(solo([vat, emp], [whole('v', 'vat')]), ['vat:IL:1:v', 'employer:IL:4:-']);
  assert.deepEqual(solo([vat, vat2], [whole('v', 'vat')]), ['vat:IL:1:-', 'vat:IL:2:-']);
  assert.deepEqual(solo([vat, tax], [whole('s', 'sales_tax')]), ['vat:IL:1:-', 'sales_tax:US-TX:3:s']);
  assert.deepEqual(solo([tax, { ...tax, number: '5' }], [whole('s', 'sales_tax')]), ['sales_tax:US-TX:3:-', 'sales_tax:US-TX:5:-']);
  assert.deepEqual(solo([vat, emp], [whole('any')]), ['vat:IL:1:any', 'employer:IL:4:-']);
  assert.deepEqual(solo([vat, tax], [whole('any')]), ['vat:IL:1:-', 'sales_tax:US-TX:3:-']);
  assert.deepEqual(solo([vat], [whole('other', 'employer')]), ['vat:IL:1:-']);
  assert.deepEqual(solo([vat], [whole('late', 'vat', { endDate: '2026-02-28' }), whole('early', 'vat', { startDate: '2025-12-01' })]), ['vat:IL:1:-']);
  assert.deepEqual(solo([vat], [whole('named', 'vat', { registration: 'vat:IL:9' })]), ['vat:IL:1:-']);
  assert.deepEqual(solo([vat], [whole('first', 'vat'), whole('exact', undefined, { registration: 'vat:IL:1' })]), ['vat:IL:1:exact']);
});

test('D-36 intl: a US return is in dollars, whatever the books are kept in', () => {
  const input = base();
  // USD books: a euro invoice with its rate to dollars is converted (€100.00 at 1.1 = $110.00, tax €10.00 = $11.00)
  const usdBooks = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [us('eur', { currency: 'eur', exchangeRate: 1.1, amountCents: 11000, taxAmountCents: 1000, shippingAddress: { state: 'TX' } })], usCreditNotes: [] }, 'USD');
  assert.deepEqual([usdBooks.unconvertedCount, usdBooks.usSales.taxCollectedCents, usdBooks.usSales.grossSalesCents], [0, 1100, 11000]);
  const noRate = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [us('eur', { currency: 'EUR', exchangeRate: 0, amountCents: 11000, taxAmountCents: 1000, shippingAddress: { state: 'TX' } }), us('nan', { currency: 'EUR', exchangeRate: Number.NaN, amountCents: 1, shippingAddress: { state: 'TX' } })], usCreditNotes: [] }, 'USD');
  assert.deepEqual([noRate.unconvertedCount, noRate.usSales.documentCount], [2, 0]);
  // a document with no currency is in the books' currency
  const blank = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [us('blank', { currency: undefined, amountCents: 10825, taxAmountCents: 825, shippingAddress: { state: 'TX' } })], usCreditNotes: [] }, 'USD');
  assert.deepEqual([blank.unconvertedCount, blank.usSales.taxCollectedCents], [0, 825]);
  const blankIls = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [us('blank', { currency: undefined, amountCents: 10825, taxAmountCents: 825, shippingAddress: { state: 'TX' } })], usCreditNotes: [] }, 'ILS');
  assert.deepEqual([blankIls.unconvertedCount, blankIls.usSales.taxCollectedCents], [1, 0]);
  // a USD credit note on an invoice that cannot be put in dollars takes that invoice's seller, customer and place
  const parent = us('parent', { currency: 'EUR', exchangeRate: 4, amountCents: 1000, items: [{ dimensions: { world: 'us-tx' } }], dimensions: undefined, customerId: 'c-tx' } as Partial<UsSalesDocument>);
  const customers = [{ id: 'c-tx', metadata: { taxPlace: { country: 'US', state: 'TX' } } }];
  const credit = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, customers, usInvoices: [parent], usCreditNotes: [us('cn', { invoiceId: 'parent', amountCents: 1100, taxAmountCents: 100, dimensions: undefined })] }, 'ILS');
  assert.deepEqual([credit.unconvertedCount, credit.usSales.taxCollectedCents, credit.usSales.grossSalesCents, credit.usSales.unplaced.documentCount], [1, -100, -1000, 0]);
  const placed = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [{ ...parent, customerId: undefined, metadata: { taxPlace: { country: 'US', state: 'TX' } } }], usCreditNotes: [us('cn', { invoiceId: 'parent', amountCents: 1100, taxAmountCents: 100, dimensions: undefined })] }, 'ILS');
  assert.deepEqual([placed.usSales.taxCollectedCents, placed.usSales.unplaced.documentCount], [-100, 0]);
  const shipped = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [{ ...parent, customerId: undefined, shippingAddress: { state: 'TX' } }], usCreditNotes: [us('cn', { invoiceId: 'parent', amountCents: 1100, taxAmountCents: 100, dimensions: undefined })] }, 'ILS');
  assert.equal(shipped.usSales.taxCollectedCents, -100);
  // its own place and labels win over the invoice's; a credit on an invoice not in the list stays as it is
  const own = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, customers, usInvoices: [{ ...parent, dimensions: { world: 'other' }, items: undefined } as UsSalesDocument], usCreditNotes: [us('cn', { invoiceId: 'parent', amountCents: 1100, taxAmountCents: 100, metadata: { taxPlace: { country: 'US', state: 'CA' } } })] }, 'ILS');
  assert.deepEqual([own.usSales.taxCollectedCents, own.usSales.documentCount], [0, 0]);
  const orphan = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [], usCreditNotes: [us('cn', { invoiceId: 'gone', amountCents: 1100, taxAmountCents: 100, shippingAddress: { state: 'TX' } })] }, 'ILS');
  assert.deepEqual([orphan.unconvertedCount, orphan.usSales.taxCollectedCents], [0, -100]);
  // credit notes that cannot be put in dollars are counted too, following their invoice's seller
  const euroCredit = prepareUsSalesTaxReturn('sales_tax:US-TX:3200', { ...input, usInvoices: [us('usd', { shippingAddress: { state: 'TX' }, amountCents: 100 })], usCreditNotes: [us('cn', { invoiceId: 'usd', currency: 'EUR', amountCents: 50, dimensions: undefined, shippingAddress: { state: 'TX' } })] }, 'ILS');
  assert.equal(euroCredit.unconvertedCount, 1);
  const unknownPermit = prepareUsSalesTaxReturn('sales_tax:US:X', { ...input, usInvoices: [us('eur', { currency: 'EUR', shippingAddress: { state: 'TX' } })], usCreditNotes: [] }, 'ILS');
  assert.equal(unknownPermit.unconvertedCount, 0);
});
