/**
 * D-36 (intl): the edges of `returnsByRegistration.ts`, worked by hand.
 *
 * The books are in shekels and the period is the single day 31 January 2026, the day the Texas permit starts. That
 * way one document dated that day tests both ends of the period.
 *
 * Israel VAT 514000111:
 * - inv-ok is ₪1,000.00 + ₪180.00, its currency written " ils ". It is in shekels, so it is counted.
 * - The sales are converted ones only: a $100.00 + $18.00 sale at 3.7, dated 31 January 10:00, adds ₪370.00 + ₪66.60.
 * - The credit, bill and vendor credit in euro with no usable rate are left out of the return and counted apart:
 *   rate 0, rate Infinity, rate "3.7" written as text, and no rate at all. A euro issue-date-only invoice (no `date`)
 *   is counted apart too.
 * - Not counted at all: a draft, a document of 30 January or 1 February, and one sold by the Texas label.
 * - Output 180.00 + 66.60 = ₪246.60, and nothing to deduct. The return is open, with 5 documents unconverted.
 *
 * Mutants left on purpose, because they change nothing that can be seen:
 * - A document with no date: its `''` fallback and any other string both fall outside the period.
 * - `typeof exchangeRate === 'number'` → true, since `Number.isFinite` is false for anything else.
 * - The permit-state regex anchor and its `''` fallback: only a `sales_tax:` key matches a registration, and a
 *   sale with no state never reaches the state test.
 * - `filter(i => i.id)` on the invoice maps, since a credit with no `invoiceId` never looks one up.
 * - The `'USD'` written on a dollar document, since a document with no rate is never converted.
 * - The other metadata kept beside an inherited place (`normalized.metadata || {}`), since only the place is read.
 * - The `filedReturns || []` fallback, since a placeholder string never matches a period.
 * - `registration.place?.country`, since `registrationKey` has already read the place.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { IlVatDocument } from '../areas/tax/domain/tax/ilVatReturn';
import type { TaxProfiles, TaxRegistration } from '../areas/tax/domain/tax/profile';
import { buildReturnsByRegistration, prepareUsSalesTaxReturn, type BuildRegistrationReturnsInput } from '../areas/tax/domain/tax/returnsByRegistration';
import type { UsSalesDocument } from '../areas/tax/domain/tax/usSalesTaxReturn';

const TX = 'sales_tax:US-TX:3200';
const profiles: TaxProfiles = {
  books: { name: 'Acme IL Ltd', place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '514000111', place: { country: 'IL' } }] },
  labels: {
    'world:us-tx': { name: 'Acme Texas LLC', place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '3200', place: { country: 'US', state: 'TX' }, validFrom: '2026-01-31' }] },
    'world:us-other': { place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '7777', place: { country: 'US', state: 'TX' }, validTo: '2025-12-31' }] },
  },
};
const day = '2026-01-31';
const il = (id: string, fields: Record<string, unknown> = {}) => ({ id, status: 'sent', date: day, currency: 'ILS', taxVersion: 2, ...fields }) as IlVatDocument;
const eur = (id: string, fields: Record<string, unknown> = {}) => il(id, { currency: 'EUR', amountCents: 11800, taxAmountCents: 1800, ...fields });
const us = (id: string, fields: Record<string, unknown> = {}) =>
  ({ id, status: 'sent', date: day, currency: 'EUR', taxVersion: 2, amountCents: 1100, taxAmountCents: 100, dimensions: { world: 'us-tx' }, shippingAddress: { state: 'TX' }, ...fields }) as UsSalesDocument;
const base = (): BuildRegistrationReturnsInput => ({
  profiles, order: ['world'], startDate: day, endDate: day, baseCurrency: 'ILS',
  invoices: [
    il('inv-ok', { currency: ' ils ', amountCents: 118000, taxAmountCents: 18000 }),
    il('inv-usd', { date: `${day}T10:00:00Z`, currency: 'USD', exchangeRate: 3.7, amountCents: 11800, taxAmountCents: 1800 }),
    eur('inv-issue', { date: undefined, issueDate: day }),
    eur('inv-draft', { status: 'draft' }), eur('inv-early', { date: '2026-01-30' }), eur('inv-late', { date: '2026-02-01' }),
    eur('inv-texas', { dimensions: { world: 'us-tx' } }),
  ],
  creditNotes: [eur('cn', { exchangeRate: 0 })],
  bills: [eur('bill', { status: 'open', exchangeRate: Number.POSITIVE_INFINITY })],
  vendorCredits: [eur('vc', { status: 'open', exchangeRate: '3.7' }), eur('vc2', { status: 'open', exchangeRate: -2 })],
  usInvoices: [], usCreditNotes: [], customers: [],
});

test('D-36 intl: an Israeli return counts only documents in shekels or with a rate to them', () => {
  const [row] = buildReturnsByRegistration(base());
  assert.deepEqual([row.status, row.unconvertedCount, row.documentCount], ['open', 5, 2]);
  assert.deepEqual([row.ilVat?.outputVatCents, row.ilVat?.otherInputVatCents, row.ilVat?.toPayCents], [24660, 0, 24660]);
});

const tx = (fields: Partial<BuildRegistrationReturnsInput>) => prepareUsSalesTaxReturn(TX, { ...base(), ...fields }, 'ILS');

test('D-36 intl: the documents a Texas return cannot put in dollars, counted one by one', () => {
  const customers = [{ id: 'c-de', metadata: { taxPlace: { country: 'DE' } } }];
  // each of these is in euro on shekel books, so it would be counted if it belonged to the Texas return
  const counted = tx({ customers, usInvoices: [
    us('on-the-day', { date: `${day}T09:00:00Z` }),
    us('blank-currency', { currency: ' usd ', amountCents: 1100, taxAmountCents: 100 }),
    us('abroad', { customerId: 'c-de', shippingAddress: null }),
    us('other-permit', { dimensions: { world: 'us-other' } }),
    us('not-a-credit', { dimensions: undefined, invoiceId: 'on-the-day' }),
  ], usCreditNotes: [us('empty-labels', { dimensions: {}, invoiceId: 'on-the-day' })] });
  // on-the-day and the credit only; " usd " is dollars; the sale to Germany is abroad; another permit's sale and an
  // invoice that names an invoice (only a credit note follows one) are not Texas's
  assert.equal(counted.unconvertedCount, 2);
  assert.deepEqual([counted.usSales.documentCount, counted.usSales.taxCollectedCents], [1, 100]);
});

test('D-36 intl: a dollar credit note on a euro invoice keeps its own customer, address and place', () => {
  const parent = us('parent', { customerId: 'c-tx', shippingAddress: undefined });
  const customers = [{ id: 'c-tx', metadata: { taxPlace: { country: 'US', state: 'TX' } } }, { id: 'c-ca', metadata: { taxPlace: { country: 'US', state: 'CA' } } }];
  const credit = (fields: Record<string, unknown>) => tx({ customers, usInvoices: [parent], usCreditNotes: [us('cn', { currency: 'USD', invoiceId: 'parent', dimensions: undefined, shippingAddress: undefined, ...fields })] }).usSales;
  // its own Californian customer, address or place takes it out of the Texas return
  assert.equal(credit({ customerId: 'c-ca' }).taxCollectedCents, 0);
  assert.equal(credit({ shippingAddress: { state: 'CA' } }).taxCollectedCents, 0);
  // with none of its own it takes the invoice's: here a Californian place, not the Texan seller's
  const caParent = { ...parent, customerId: undefined, dimensions: undefined, items: [{ dimensions: { world: 'us-tx' } }], metadata: { note: 'x', taxPlace: { country: 'US', state: 'CA' } } };
  assert.equal(tx({ usInvoices: [caParent], usCreditNotes: [us('cn', { currency: 'USD', invoiceId: 'parent', dimensions: {}, shippingAddress: undefined, metadata: { note: 'y' } })] }).usSales.taxCollectedCents, 0);
  assert.equal(credit({}).taxCollectedCents, -100);
});

test('D-36 intl: a credit note saved with empty labels follows its dollar invoice into the Texas return', () => {
  // $11.00 + $1.00 sale, $1.10 + $0.10 credit: $0.90 collected (the credit was left out, so $1.00 was shown)
  // the same in dollars whatever the books are kept in (shekels, yen, dinars)
  for (const books of ['ILS', 'JPY', 'KWD']) {
    const r = prepareUsSalesTaxReturn(TX, { ...base(), usInvoices: [us('usd', { currency: 'USD', exchangeRate: 150 })], usCreditNotes: [us('cn', { currency: 'USD', amountCents: 110, taxAmountCents: 10, dimensions: {}, invoiceId: 'usd' })] }, books);
    assert.deepEqual([r.usSales.taxCollectedCents, r.usSales.grossSalesCents, r.unconvertedCount], [90, 900, 0], books);
  }
});

test('D-36 intl: which engine each registration gets, and the whole-workspace filed copy', () => {
  const reg = (kind: TaxRegistration['kind'], number: string, country: string, state?: string): TaxRegistration =>
    ({ kind, number, place: state ? { country, state } : { country } });
  const rows = (registrations: TaxRegistration[], filedReturns: BuildRegistrationReturnsInput['filedReturns'] = []) =>
    buildReturnsByRegistration({ ...base(), profiles: { books: { place: { country: 'IL' }, registrations } }, filedReturns });
  assert.deepEqual(rows([reg('vat', '1', 'CA', 'ON'), reg('vat', '2', 'US', 'TX'), reg('sales_tax', '3', 'CA', 'ON'), reg('sales_tax', '4', 'US', 'TX')]).map(r => r.engine),
    ['schedule_only', 'schedule_only', 'schedule_only', 'us_sales_tax']);
  const whole = (id: string, kind?: string, startDate = day) => ({ id, ...(kind ? { kind } : {}), startDate, endDate: day });
  const filed = (registrations: TaxRegistration[], copies: NonNullable<BuildRegistrationReturnsInput['filedReturns']>) =>
    rows(registrations, copies).map(r => r.filedCopy?.id || '-');
  const vat = reg('vat', '1', 'IL');
  const tax = reg('sales_tax', '3', 'US', 'TX');
  // a VAT copy belongs to the only VAT registration, never to a sales-tax one
  assert.deepEqual(filed([vat, tax], [whole('v', 'vat')]), ['v', '-']);
  // two employer registrations do not make a second VAT registration
  assert.deepEqual(filed([vat, reg('employer', '4', 'IL'), reg('employer', '5', 'IL')], [whole('v', 'vat')]), ['v', '-', '-']);
  // a copy of no kind belongs to a lone sales-tax permit
  assert.deepEqual(filed([tax], [whole('any')]), ['any']);
  // a copy filed for this registration but another start date is not this period's
  assert.deepEqual(filed([vat], [{ id: 'wrong-start', registration: 'vat:IL:1', startDate: '2026-01-01', endDate: day }, { id: 'right', registration: 'vat:IL:1', startDate: day, endDate: day }]), ['right']);
});
