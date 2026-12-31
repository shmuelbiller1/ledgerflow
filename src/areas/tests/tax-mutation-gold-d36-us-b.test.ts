/**
 * D-36 (us-b): the US economic-nexus watch (`usNexusWatch.ts`) and the invoice tax answer (`usInvoiceTax.ts`, below),
 * worked by hand. As of 2026-06-30, so this year is
 * 2026-01-01..2026-06-30 and last year all of 2025. Thresholds on that day: WA, CO, FL $100,000 (sales, "or more");
 * TX $500,000; MT no test.
 *   WA (entity Alpha, which holds a WA permit): $81,000 sale less a $1,000 credit = $80,000 → 0.8 of the way: warning.
 *   CO (books): $100,000 in 2025 → exactly the threshold: crossed last year; nothing this year (ratio 0).
 *   FL: $79,999.99 → 0.7999999: no warning.  TX: ¥1,500,000 at 0.0067 → $10,050.00 → 0.0201.  MT: $5,000, no test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { US_NEXUS_SUPPORTED_STATES, usNexusWatch, type NexusSaleDocument } from '../areas/tax/domain/tax/usNexusWatch';
import { resolveSellerProfile, type TaxProfiles } from '../areas/tax/domain/tax/profile';
import { ruleRateTable } from '../areas/tax/domain/tax/ruleRateTable';
import { taxCategoryLabel } from '../areas/tax/domain/tax/taxCategories';
import { categoriesInWords, isSupportedUsState, lineTaxCategory, saleDestinationSnapshot, usInvoiceTax, US_SUPPORTED_STATES } from '../areas/tax/domain/tax/usInvoiceTax';

const sale = (id: string, fields: Partial<NexusSaleDocument> = {}): NexusSaleDocument => ({ id, status: 'sent', date: '2026-03-01', amountCents: 0, ...fields });
const profiles: TaxProfiles = {
  books: { name: 'Books Co', registrations: [{ kind: 'sales_tax', place: { country: 'US', state: 'CO' }, number: 'CO-1', validFrom: '2026-07-01' }] },
  labels: {
    'entity:a': { name: 'Alpha', registrations: [{ kind: 'sales_tax', place: { country: 'US', state: 'wa' }, number: 'WA-1' }, { kind: 'vat', place: { country: 'US', state: 'TX' }, number: 'X' }] },
    'entity:b': { registrations: [{ kind: 'sales_tax', place: { country: 'US', state: 'TX' }, number: 'TX-1', validTo: '2026-06-30' }] },
  },
};
const customers = [{ id: 'fl', metadata: { taxPlace: { country: 'US', state: 'FL' } } }, { id: 'none' }];
const alpha = [{ dimensions: { entity: 'a', project: 'p1' } }, { dimensions: { entity: 'a', project: 'p2' } }];

test('D-36 us-b: the nexus watch, state by state', () => {
  const watch = usNexusWatch({
    asOf: '2026-06-30T23:00:00Z', customers, profiles, order: ['entity'], currency: 'usd',
    invoices: [
      sale('WA-1', { amountCents: 8100000, shippingAddress: { state: 'wa' }, items: alpha }),
      sale('CO-1', { amountCents: 10000000, date: '2025-05-01', metadata: { taxPlace: { country: 'us', state: 'CO' } }, shippingAddress: { state: 'WA' } }),
      sale('FL-1', { amountCents: 7999999, customerId: 'fl', items: [] }),
      sale('TX-1', { currency: 'JPY', exchangeRate: 0.0067, amountCents: 1500000, issueDate: '2026-06-30', date: undefined, shippingAddress: { country: 'US', state: 'TX' } }),
      sale('MT-1', { amountCents: 500000, shippingAddress: { region: 'mt' } as never }),
      sale('ABROAD', { amountCents: 100, shippingAddress: { country: 'CA', state: 'ON' } }),
      sale('ABROAD-2', { amountCents: 100, customerId: 'none', metadata: { taxPlace: { country: 'IL' } } }),
      sale('NO-STATE', { amountCents: 100, metadata: { taxPlace: { country: 'US' } }, shippingAddress: { state: 'TX' } }),
      sale('NO-PLACE', { amountCents: 100, customerId: 'none' }),
      sale('MIXED', { amountCents: 100, shippingAddress: { state: 'TX' }, items: [{ dimensions: { entity: 'a' } }, { dimensions: { entity: 'b' } }] }),
      sale('MIXED-2', { amountCents: 100, shippingAddress: { state: 'TX' }, items: [{ dimensions: { entity: 'a' } }, {}] }),
      sale('DRAFT', { status: 'draft', amountCents: 99999999, shippingAddress: { state: 'TX' } }),
      sale('TOO-OLD', { date: '2024-12-31', amountCents: 99999999, shippingAddress: { state: 'TX' } }),
      sale('FUTURE', { date: '2026-07-01', amountCents: 99999999, shippingAddress: { state: 'TX' } }),
    ],
    creditNotes: [
      sale('CN-WA', { invoiceId: 'WA-1', amountCents: 100000 }),
      // credit notes are never counted as unplaced or mixed sales
      sale('CN-NONE', { amountCents: 100 }),
      sale('CN-MIXED', { amountCents: 100, shippingAddress: { state: 'TX' }, items: [{ dimensions: { entity: 'a' } }, { dimensions: { entity: 'b' } }] }),
    ],
  });
  assert.equal(watch.asOf, '2026-06-30');
  assert.equal(watch.problem, undefined);
  assert.equal(watch.unplacedDocuments, 2);
  assert.equal(watch.mixedEntityDocuments, 2);
  const view = watch.states.map(s => ({
    entity: s.entity, name: s.entityName, state: s.state, verified: s.verified, permit: s.permit, noTest: s.noTest, crossed: s.crossed, warning: s.warning,
    thisYear: s.thisYear && [s.thisYear.year, s.thisYear.startDate, s.thisYear.endDate, s.thisYear.salesCents, s.thisYear.orders, s.thisYear.ratio, s.thisYear.crossed],
    lastYear: s.lastYear && [s.lastYear.year, s.lastYear.startDate, s.lastYear.endDate, s.lastYear.salesCents, s.lastYear.orders, s.lastYear.ratio, s.lastYear.crossed],
  }));
  assert.deepEqual(view, [
    { entity: 'books', name: 'Books Co', state: 'CO', verified: true, permit: false, noTest: false, crossed: true, warning: true,
      thisYear: [2026, '2026-01-01', '2026-06-30', 0, 0, 0, false], lastYear: [2025, '2025-01-01', '2025-12-31', 10000000, 1, 1, true] },
    { entity: 'entity:a', name: 'Alpha', state: 'WA', verified: true, permit: true, noTest: false, crossed: false, warning: true,
      thisYear: [2026, '2026-01-01', '2026-06-30', 8000000, 1, 0.8, false], lastYear: [2025, '2025-01-01', '2025-12-31', 0, 0, 0, false] },
    { entity: 'books', name: 'Books Co', state: 'FL', verified: false, permit: false, noTest: false, crossed: false, warning: false,
      thisYear: [2026, '2026-01-01', '2026-06-30', 7999999, 1, 0.7999999, false], lastYear: [2025, '2025-01-01', '2025-12-31', 0, 0, 0, false] },
    { entity: 'books', name: 'Books Co', state: 'TX', verified: true, permit: false, noTest: false, crossed: false, warning: false,
      thisYear: [2026, '2026-01-01', '2026-06-30', 1005000, 1, 0.0201, false], lastYear: [2025, '2025-01-01', '2025-12-31', 0, 0, 0, false] },
    { entity: 'books', name: 'Books Co', state: 'MT', verified: false, permit: false, noTest: true, crossed: false, warning: false,
      thisYear: [2026, '2026-01-01', '2026-06-30', 500000, 1, null, false], lastYear: [2025, '2025-01-01', '2025-12-31', 0, 0, null, false] },
  ]);
  assert.equal(watch.states[0].thisYear?.stateName, 'Colorado');
  assert.deepEqual([...US_NEXUS_SUPPORTED_STATES], ['TX', 'CA', 'NY', 'WA', 'CO']);
});

test('D-36 us-b: entities, permits, credits and the books currency', () => {
  const states = (invoices: NexusSaleDocument[], extra: Partial<Parameters<typeof usNexusWatch>[0]> = {}, creditNotes: NexusSaleDocument[] = []) =>
    usNexusWatch({ asOf: '2026-06-30', customers, profiles, order: ['entity'], invoices, creditNotes, currency: 'USD', ...extra });
  // two entities' sales in one state are watched apart; ties sort by state, then entity
  const tx = states([
    sale('B', { amountCents: 100, shippingAddress: { state: 'TX' }, dimensions: { entity: 'b' }, items: alpha }),
    sale('A', { amountCents: 100, shippingAddress: { state: 'TX' }, items: alpha }),
    sale('BOOKS', { amountCents: 100, shippingAddress: { state: 'TX' }, items: [{}] }),
  ]);
  assert.deepEqual(tx.states.map(s => [s.entity, s.entityName, s.permit, s.thisYear?.salesCents]), [['books', 'Books Co', false, 100], ['entity:a', 'Alpha', false, 100], ['entity:b', 'Books Co', true, 100]]);
  assert.equal('mixedEntityDocuments' in tx, false);
  assert.equal('entityName' in states([sale('X', { amountCents: 1, shippingAddress: { state: 'TX' } })], { profiles: null }).states[0], false);
  assert.equal(states([sale('X', { amountCents: 1, shippingAddress: { state: 'TX' } })], { profiles: null, order: undefined }).states[0].entity, 'books');
  // a permit is counted only on the as-of day: B's TX permit ends on it, books' CO permit begins after it
  assert.equal(states([sale('B', { amountCents: 1, shippingAddress: { state: 'TX' }, dimensions: { entity: 'b' } })], { asOf: '2026-07-01' }).states[0].permit, false);
  assert.equal(states([sale('C', { amountCents: 1, shippingAddress: { state: 'CO' } })], { asOf: '2026-07-01' }).states[0].permit, true);
  // a credit note with labels of its own keeps them; one without follows its invoice; a credit in a year with no sale
  const credits = states(
    [sale('A', { amountCents: 500000, shippingAddress: { state: 'WA' }, items: alpha })],
    {},
    [
      sale('CN-OWN', { invoiceId: 'A', amountCents: 1000, items: [{ dimensions: { entity: 'b' } }] }),
      sale('CN-A', { invoiceId: 'A', amountCents: 2000, items: [] }),
      sale('CN-OLD', { invoiceId: 'A', amountCents: 3000, date: '2025-02-01', shippingAddress: { state: 'CO' } }),
      sale('CN-FX', { amountCents: 1000, currency: 'EUR', exchangeRate: 1.25, shippingAddress: { state: 'WA' }, items: alpha }),
      sale('CN-NOFX', { amountCents: 1000, currency: 'EUR', exchangeRate: 0, shippingAddress: { state: 'WA' }, items: alpha }),
    ],
  );
  assert.deepEqual(credits.states.map(s => [s.entity, s.state, s.thisYear?.salesCents, s.thisYear?.orders, s.lastYear?.salesCents, s.lastYear?.orders]), [
    ['entity:a', 'WA', 500000 - 2000 - 1250 - 1000, 1, 0, 0],
    // both below zero: their reach is 0, so the state decides
    ['entity:a', 'CO', 0, 0, -3000, 0],
    ['entity:b', 'WA', -1000, 0, 0, 0],
  ]);
  // books kept in another currency are refused
  assert.deepEqual(states([sale('A', { amountCents: 1, shippingAddress: { state: 'TX' } })], { currency: 'ils' }), {
    asOf: '2026-06-30', states: [], unplacedDocuments: 0,
    problem: 'The state thresholds are in US dollars and these books are kept in ILS, so the sales cannot be compared with them here. Nothing is converted at a guessed rate.',
  });
  assert.deepEqual(usNexusWatch({ currency: 'USD', asOf: '2026-06-30', invoices: [], customers: [] }), { asOf: '2026-06-30', states: [], unplacedDocuments: 0 });
});

/*
 * usInvoiceTax.ts, worked from the Texas state table (6.25% on general goods, groceries 0%, services unclear)
 * and from hand-made local rows: Texas 6.25% + Austin 2% = 8.25%; $1,000.00 at 8.25% → $82.50.
 */
const DATE = '2026-08-10';
const txSeller = resolveSellerProfile({ books: { name: 'Austin Goods LLC', place: { country: 'US', state: 'TX' }, registrations: [
  { kind: 'sales_tax', number: '320001', place: { country: 'US', state: 'TX' } },
  { kind: 'sales_tax', number: 'IL-1', place: { country: 'US', state: 'IL' } },
] } }, {}, ['world']);
const packs = ruleRateTable();
const austin = { country: 'US', state: 'TX', city: 'Austin' };
const ask = (lineCategories: Array<string | null | undefined>, extra: Partial<Parameters<typeof usInvoiceTax>[0]> = {}) =>
  usInvoiceTax({ seller: txSeller, buyer: austin, date: DATE, lineCategories, fallback: packs, ...extra });
const austinTables = { 'US-TX': (_place: unknown, _date: string, category?: string) => category === 'groceries'
  ? [{ level: 'state' as const, name: 'TX groceries', rate: 0 }]
  : [{ level: 'state' as const, name: 'Texas', rate: 0.0625 }, { level: 'city' as const, name: 'Austin', rate: 0.02 }] };

test('D-36 us-b: the invoice tax answer, kind by kind', () => {
  assert.deepEqual([...US_SUPPORTED_STATES], ['TX', 'CA', 'NY', 'WA', 'CO']);
  assert.deepEqual(['tx', 'CO', 'IL', '', undefined].map(isSupportedUsState), [true, true, false, false, false]);
  const texasState = [{ level: 'state', name: 'Texas state sales tax', rate: 0.0625, code: 'us-sales-tx-2000-01-01', ids: ['us-sales-tx-2000-01-01'] }];
  // no lines at all count as one line with no item
  assert.deepEqual(ask([]), { kind: 'rate', state: 'TX', verified: true, linesWithoutItem: 1, rate: 0.0625, components: texasState, localIncluded: false, categories: ['general'] });
  assert.deepEqual(ask(['general', '', null]), { kind: 'rate', state: 'TX', verified: true, linesWithoutItem: 1, rate: 0.0625, components: texasState, localIncluded: false, categories: ['general'] });
  const local = ask(['general'], { tables: austinTables });
  assert.deepEqual(local?.kind === 'rate' && [local.rate, local.localIncluded, local.components.length], [0.0825, true, 2]);
  assert.equal(Math.round(100_000 * 0.0825), 8_250);
  // the rate is the components' sum, rounded to six places (0.1 + 0.2 is not 0.30000000000000004)
  const sum = ask(['general'], { tables: { 'US-TX': () => [{ level: 'state' as const, name: 'a', rate: 0.1 }, { level: 'state' as const, name: 'b', rate: 0.2 }] } });
  assert.deepEqual(sum?.kind === 'rate' && [sum.rate, sum.localIncluded], [0.3, false]);
  // lines taxed differently: one group per category, in the lines' order, local rows included
  assert.deepEqual(ask(['groceries', 'general', null, 'groceries'], { tables: austinTables }), {
    kind: 'mixed', state: 'TX', verified: true, linesWithoutItem: 1, localIncluded: true,
    groups: [
      { category: 'groceries', rate: 0, components: [{ level: 'state', name: 'TX groceries', rate: 0 }], lines: 2 },
      { category: 'general', rate: 0.0825, components: austinTables['US-TX'](null, DATE), lines: 2 },
    ],
  });
  // every line taxed alike in two categories: one rate, both categories named
  const alike = ask(['general', 'groceries'], { tables: { 'US-TX': () => [{ level: 'state' as const, name: 'Flat', rate: 0.05 }] } });
  assert.deepEqual(alike?.kind === 'rate' && [alike.rate, alike.categories], [0.05, ['general', 'groceries']]);
  // a person decides: unclear in the table, an unknown category (named once), an item not loaded
  assert.deepEqual(ask(['services', 'furniture', 'furniture', undefined, undefined, 'general']), {
    kind: 'confirm', state: 'TX', verified: true, linesWithoutItem: 0, unclear: ['services'], unknown: ['furniture'], unloaded: 2,
  });
  assert.deepEqual(ask([undefined]), { kind: 'confirm', state: 'TX', verified: true, linesWithoutItem: 0, unclear: [], unknown: [], unloaded: 1 });
  assert.deepEqual(ask(['groceries'], { date: '2025-12-31' }), { kind: 'confirm', state: 'TX', verified: true, linesWithoutItem: 0, unclear: ['groceries'], unknown: [], unloaded: 0 });
  // reasons that do not depend on what is sold
  assert.deepEqual(ask(['general'], { buyer: { country: 'US', state: 'NY' } }), { kind: 'none', reason: 'not-registered' });
  assert.deepEqual(ask(['general'], { exempt: true }), { kind: 'none', reason: 'exempt-certificate' });
  assert.deepEqual(ask(['general'], { buyer: { country: 'DE' } }), { kind: 'none', reason: 'export' });
  const illinois = ask(['general'], { buyer: { country: 'US', state: 'IL' } });
  assert.deepEqual(illinois?.kind === 'rate' && [illinois.state, illinois.verified], ['IL', false]);
  // no buyer country: the seller's own place; no table for the place: said, with the state
  assert.deepEqual(ask(['general'], { buyer: null })?.kind === 'rate' && ask(['general'], { buyer: null }), { kind: 'rate', state: 'TX', verified: true, linesWithoutItem: 0, rate: 0.0625, components: texasState, localIncluded: false, categories: ['general'] });
  assert.deepEqual(ask(['general'], { buyer: { state: 'IL' } as never }), ask(['general'], { buyer: null }));
  assert.deepEqual(ask(['general'], { fallback: undefined, buyer: { country: 'US', state: 'IL' } }), { kind: 'none', reason: 'no-rate-table', state: 'IL' });
  assert.equal(usInvoiceTax({ seller: resolveSellerProfile({ books: { place: { country: 'IL' } } }, {}, []), date: DATE, lineCategories: [] }), undefined);
  assert.equal(usInvoiceTax({ seller: resolveSellerProfile(null, {}, []), date: DATE, lineCategories: [] }), undefined);
});

test('D-36 us-b: categories in words, a line\'s category, and the sale destination snapshot', () => {
  assert.equal(categoriesInWords(['groceries', 'services', 'furniture', '']), `${taxCategoryLabel('groceries')}, ${taxCategoryLabel('services')}, furniture, `);
  assert.equal(categoriesInWords([]), '');
  const items = [
    { id: 'i1', name: 'Rice 5kg', productTaxCategory: 'groceries' },
    { id: 'i2', name: 'Installation', itemType: 'service' },
    { id: 'i3', name: 'Chair', sku: 'CH-1' },
    { id: 'i4', name: 'CH-1 copy', sku: '' },
    { id: 'i5', name: 'Support', itemType: 'service', productTaxCategory: 'saas' },
  ];
  assert.equal(lineTaxCategory({ itemId: 'i1', description: 'Chair' }, items), 'groceries');
  assert.equal(lineTaxCategory({ description: ' Installation ' }, items), 'services');
  assert.equal(lineTaxCategory({ description: 'CH-1' }, items), '');
  assert.equal(lineTaxCategory({ description: 'Chair' }, items), '');
  assert.equal(lineTaxCategory({ itemId: 'i5' }, items), 'saas');
  assert.equal(lineTaxCategory({ description: 'Custom work' }, items), null);
  assert.equal(lineTaxCategory({ description: '   ' }, [{ id: 'blank', name: '' }, ...items]), null);
  assert.equal(lineTaxCategory({}, items), null);
  assert.equal(lineTaxCategory({}, items, false), undefined);
  assert.equal(lineTaxCategory({ itemId: 'gone' }, items), undefined);
  assert.equal(lineTaxCategory({ description: 'Custom work' }, items, false), undefined);
  assert.equal(lineTaxCategory({ description: '' }, [{ id: 'nosku', name: 'x', sku: '' }]), null);

  const customers = [{ id: 'tx', metadata: { taxPlace: { country: 'US', state: 'TX' } } }, { id: 'ny', metadata: { taxPlace: { country: 'US', state: 'NY' } } }, { id: 'blank', metadata: { taxPlace: { state: 'CA' } } }, { id: 'none' }];
  const snap = (fields: Partial<Parameters<typeof saleDestinationSnapshot>[0]>) => saleDestinationSnapshot({ status: 'sent', customerId: 'tx', customers, ...fields });
  const kept = { country: 'US', state: 'CO' };
  assert.deepEqual(snap({}), { taxPlace: { country: 'US', state: 'TX' } });
  assert.notEqual(snap({}).taxPlace, customers[0].metadata?.taxPlace, 'a copy, not the customer\'s own object');
  for (const status of ['draft', 'void', 'cancelled']) assert.deepEqual(snap({ status }), {});
  assert.deepEqual(snap({ status: undefined }), { taxPlace: { country: 'US', state: 'TX' } });
  assert.deepEqual(snap({ customerId: undefined }), {});
  assert.deepEqual(snap({ initial: { customerId: 'tx', metadata: { taxPlace: kept } } }), { taxPlace: kept });
  assert.deepEqual(snap({ customerId: 'ny', initial: { customerId: 'tx', metadata: { taxPlace: kept } } }), { taxPlace: { country: 'US', state: 'NY' } });
  assert.deepEqual(snap({ customerId: 'none', initial: { customerId: 'tx', metadata: { taxPlace: kept } } }), { taxPlace: null });
  assert.deepEqual(snap({ customerId: 'blank', initial: { customerId: 'tx', metadata: { taxPlace: kept } } }), { taxPlace: null });
  assert.deepEqual(snap({ customerId: 'none' }), {});
  assert.deepEqual(snap({ customerId: 'gone', initial: { customerId: 'gone', metadata: null } }), {});
  assert.deepEqual(snap({ initial: { customerId: 'tx', metadata: {} } }), { taxPlace: { country: 'US', state: 'TX' } });
});
