/**
 * D-36 (rules-tools): the C-57 rule outcome viewer (`evaluateWorkspaceRuleOutcomes`) and its rule selection, worked
 * through with small hand-made rule sets so each entry can be read in full: which rules applied, were displaced,
 * blocked or undecided and why, and every composed fact with where it came from — the invoice place replacing
 * the seller's sub-national facts, the buyer's country and VAT number, holiday caps (under, at and over), bill
 * use tax by item taxability, label entities, per-line dimensions and loops of overrides. No amounts are worked
 * out here: the viewer shows rules and rates, it computes no tax.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWorkspaceRuleOutcomes, type OutcomeViewerEntry } from '../lib/rules/outcomeViewer';
import {
  isUsForeignExport,
  resolveBillLineTaxCategory,
  resolveLineUnitPriceUsdCents,
  selectBillLineRules,
} from '../lib/rules/outcomeRuleSelection';
import type { ComposedFacts } from '../lib/rules/facts';
import type { TaxEffect } from '../lib/rules/packs';
import type { Rule } from '../lib/rules/rules';
import { textTable } from './helpers/textTable';

const src = { authority: 'Test', url: 'https://example.test/' };
type When = Rule<TaxEffect>['when'];
const rate = (id: string, scope: Rule<TaxEffect>['scope'], when: When, r: number, extra: Partial<Rule<TaxEffect>> = {}): Rule<TaxEffect> =>
  ({ id, name: id, scope, when, combine: 'accumulate', effect: { kind: 'rate', level: 'state', name: id, rate: r }, validFrom: '2020-01-01', source: src, status: 'calculation', ...extra }) as Rule<TaxEffect>;
const hol = (id: string, holiday: string, when: When = []): Rule<TaxEffect> =>
  ({ id, name: id, scope: 'line', when, combine: 'accumulate', effect: { kind: 'sales-tax-holiday', holiday }, validFrom: '2020-01-01', source: src, status: 'calculation' }) as unknown as Rule<TaxEffect>;
const levyUseTax = (id: string, state: string, r: number, extra: Partial<Rule<TaxEffect>> = {}): Rule<TaxEffect> =>
  ({ id, name: id, scope: 'line', when: [{ attribute: 'country', op: 'in', values: ['US'] }], combine: 'accumulate', effect: { kind: 'use-tax', state, stateName: state, rate: r, note: '' }, validFrom: '2020-01-01', source: src, status: 'calculation', ...extra }) as Rule<TaxEffect>;
const inUs: When = [{ attribute: 'country', op: 'in', values: ['US'] }];

// id | scope | attribute | value | rate: one "attribute in [value]" condition each (RULES[1..6] and RULES[8])
const ONE_CONDITION_RULES = textTable(`
  city-austin | line | city | Austin | 0.01
  county-travis | line | county | Travis | 0.005
  district-x | line | district | mta | 0.00375
  svc | line | supplyKind | services | 0.02
  cat-clothing | line | productCategory | clothing | 0.03
  buyer-de | document | buyerCountry | DE | 0
  mkt | document | channel | marketplace | 0
`).map(([id, scope, attribute, value, r]) =>
  rate(id, scope as Rule<TaxEffect>['scope'], [{ attribute, op: 'in', values: [value] }] as When, Number(r)));

const RULES: Array<Rule<TaxEffect>> = [
  rate('us-tx', 'line', [...inUs, { attribute: 'state', op: 'in', values: ['TX'] }], 0.0625),
  ...ONE_CONDITION_RULES.slice(0, 6),
  rate('rc', 'document', [{ attribute: 'buyerVatStatus', op: 'in', values: ['valid'] }], 0, { requiresVerified: ['buyerVatStatus'] }),
  ...ONE_CONDITION_RULES.slice(6),
  rate('ent', 'entity-period', inUs, 0),
  hol('hol-tx', 'tx-back-to-school-2026', inUs),
];

/** One entry as the viewer shows it: counts, each rule line (bucket|rule|reason|effect) and each fact (in order). */
const view = (e: OutcomeViewerEntry) => ({
  id: e.id, kind: e.kind, recordId: 'recordId' in e ? e.recordId : null, label: e.label, date: e.date,
  counts: [e.appliedCount, e.displacedCount, e.blockedCount, e.undecidedCount],
  items: e.items.map(i => `${i.bucket}|${i.rule.id}|${i.reason}|${i.effectSummary}`),
  facts: Object.values(e.composed.facts).map(f => `${f!.attribute}=${f!.values.join(',')}<${f!.from.join(',')}>${f!.verified ? ' verified' : ''}`),
  conflicts: e.composed.conflicts,
});
/** An entity line where only the entity-period rule `ent` applies (country in US), with no conflicts. */
const entityWithEnt = (id: string, label: string, date: string, facts: string[]) =>
  ({ id, kind: 'entity', recordId: null, label, date, counts: [1, 0, 0, 0], items: ['applied|ent|country in US|ent (0%)'], facts, conflicts: [] });
const items = (entries: OutcomeViewerEntry[]) => Object.fromEntries(entries.map(e => [e.id, e.items.map(i => `${i.bucket}|${i.rule.id}`)]));

test('D-36 rules-tools: a Texas seller\'s August invoices — place, channel, supply kinds, holiday lines and an export', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-08-01', endDate: '2026-08-31', bookCurrency: 'usd',
    profiles: { books: { name: 'Austin Co', place: { country: 'US', state: 'TX', city: 'Round Rock' } } },
    customers: [{ id: 'c-de', country: 'DE', metadata: { vatNumber: 'DE1', vatVerifiedBy: 'vies', vatVerifiedAt: '2026-08-01' } }, { id: 'c-us', country: 'US' }],
    items: [{ id: 'it-shirt', name: 'Shirt', taxCategory: 'clothing' }],
    invoices: [
      // the shirt is under the $100 clothing cap (active); the consulting line has no category, so the
      // holiday's unmapped school-supplies band might fit its $25.00 unit price (5,000 / 2): blocked
      { id: 'i1', status: 'sent', invoiceNumber: 'INV-1', customerName: 'Local', customerId: 'c-us', date: '2026-08-08T10:00:00Z', metadata: { taxPlace: { country: 'US', state: 'TX', city: 'Austin', county: 'Travis' }, channel: 'marketplace', supplyKind: 'goods' },
        items: [{ itemId: 'it-shirt', rateCents: 9999 }, { description: 'Consulting', supplyKind: 'services', amountCents: 5000, quantity: 2 }] },
      // a German buyer with a checked VAT number: an export, so the domestic US rules (us-tx, hol-tx) are left out
      { id: 'i2', status: 'sent', customerId: 'c-de', issueDate: '2026-08-09', items: [] },
      { id: 'i3', status: 'sent', date: '2026-07-31' },
      { id: 'i4', status: 'sent', date: '2026-09-01' },
      { id: 'i5', status: 'sent' },
    ],
    rules: RULES,
  });
  assert.deepEqual(entries.map(view), [
    entityWithEnt('entity:books', 'Austin Co', '2026-08-31', ['country=US<books>', 'state=TX<books>', 'city=Round Rock<books>']),
    {
      id: 'invoice:i1',
      kind: 'invoice',
      recordId: 'i1',
      label: 'INV-1 · Local',
      date: '2026-08-08',
      counts: [7, 0, 1, 0],
      items: [
        'applied|cat-clothing|productCategory in clothing|cat-clothing (3%)',
        'applied|city-austin|city in Austin|city-austin (1%)',
        'applied|county-travis|county in Travis|county-travis (0.5%)',
        'applied|hol-tx|country in US|Sales tax holiday (tx-back-to-school-2026)',
        'applied|mkt|channel in marketplace|mkt (0%)',
        'applied|svc|supplyKind in services|svc (2%)',
        'applied|us-tx|country in US; state in TX|us-tx (6.25%)',
        'blocked|hol-tx|productCategory|Sales tax holiday (tx-back-to-school-2026)',
      ],
      facts: [
        'buyerCountry=US<customer>',
        'channel=marketplace<invoice>',
        'city=Austin<invoice.place>',
        'country=US<invoice.place>',
        'county=Travis<invoice.place>',
        'productCategory=clothing<item>',
        'state=TX<invoice.place>',
        'supplyKind=goods,services<invoice,line>',
      ],
      conflicts: [],
    },
    {
      id: 'invoice:i2',
      kind: 'invoice',
      recordId: 'i2',
      label: 'i2',
      date: '2026-08-09',
      counts: [2, 0, 0, 0],
      items: ['applied|buyer-de|buyerCountry in DE|buyer-de (0%)', 'applied|rc|buyerVatStatus in valid|rc (0%)'],
      facts: [
        'country=US<books>',
        'state=TX<books>',
        'city=Round Rock<books>',
        'buyerCountry=DE<customer>',
        'buyerVatStatus=valid<customer.taxId> verified',
      ],
      conflicts: [],
    },
  ]);
});

test('D-36 rules-tools: Texas and Florida back-to-school caps, below, at and above, by band and by category', () => {
  const one = (id: string, date: string, line: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id, status: 'sent', date, items: [line], ...extra });
  const fl = { metadata: { taxPlace: { country: 'US', state: 'FL' } } };
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-01-01', endDate: '2026-12-31', bookCurrency: 'USD',
    profiles: { books: { name: 'B', place: { country: 'US', state: 'TX' } } },
    invoices: [
      one('at-cap', '2026-08-07', { taxCategory: 'clothing', rateCents: 10000 }), // Texas: under $100, not at it
      one('under-cap', '2026-08-09', { taxCategory: 'clothing', unitPriceCents: 9999 }),
      one('band-id', '2026-08-08', { holidayBandId: 'school-supplies', priceCents: 500, taxCategory: 'general' }),
      one('band-no-price', '2026-08-08', { holidayBandId: 'clothing-footwear' }, { currency: 'EUR' }), // euros with no rate
      one('cat-no-band', '2026-08-08', { taxCategory: 'general', rateCents: 1 }),
      one('uncat-over', '2026-08-08', { rateCents: 10000 }),
      one('uncat-under', '2026-08-08', { rateCents: 9999 }),
      one('before', '2026-08-06', { taxCategory: 'clothing', rateCents: 1 }),
      one('after', '2026-08-10', { taxCategory: 'clothing', rateCents: 1 }),
      one('ca', '2026-08-08', { taxCategory: 'clothing', rateCents: 1 }, { metadata: { taxPlace: { country: 'US', state: 'CA' } } }),
      one('fl-cap', '2026-08-08', { taxCategory: 'clothing', rateCents: 10000 }, fl), // Florida: $100 or less
      one('fl-over', '2026-08-08', { taxCategory: 'clothing', rateCents: 10001 }, fl),
      // a holiday rule with no country condition is not a domestic US rule, so an export keeps it
      one('uk', '2026-08-08', { taxCategory: 'clothing', rateCents: 1 }, { metadata: { taxPlace: { country: 'GB' } } }),
    ],
    rules: [hol('h-tx', 'tx-back-to-school-2026'), hol('h-fl', 'fl-back-to-school-2026'), hol('h-gone', 'no-such-holiday')],
  });
  assert.deepEqual(items(entries), {
    'entity:books': [],
    'invoice:at-cap': [],
    'invoice:under-cap': ['applied|h-tx'],
    'invoice:band-id': ['applied|h-tx'],
    'invoice:band-no-price': ['blocked|h-tx'],
    'invoice:cat-no-band': [],
    'invoice:uncat-over': [],
    'invoice:uncat-under': ['blocked|h-tx'],
    'invoice:before': [],
    'invoice:after': [],
    'invoice:ca': [],
    'invoice:fl-cap': ['applied|h-fl'],
    'invoice:fl-over': [],
    'invoice:uk': ['applied|h-tx'],
  });
});

test('D-36 rules-tools: an Eilat seller — Tel Aviv clears the Eilat district, an Eilat address sets it, a US buyer changes nothing', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01', endDate: '2026-05-31',
    profiles: { books: { name: 'Eilat', place: { country: 'IL', city: 'Eilat', district: 'eilat' } } },
    customers: [{ id: 'c1', taxId: ' 123 ' }, { id: 'c2', metadata: { taxPlace: { country: 'US', state: 'NY' }, taxId: 'X9', vatVerifiedBy: 'vies' } }],
    invoices: [
      { id: 'tlv', status: 'sent', date: '2026-05-02', metadata: { taxPlace: { country: 'il', city: 'Tel Aviv' } }, customerId: 'c1' },
      { id: 'eil', status: 'sent', date: '2026-05-02', shippingAddress: { city: 'Eilat' } },
      { id: 'ny', status: 'sent', date: '2026-05-02', customerId: 'c2' },
      // a blank invoice place is passed over for the shipping address; "north" is no VAT area
      { id: 'blank-place', status: 'sent', date: '2026-05-02', metadata: { taxPlace: { country: ' ', city: '' } }, shippingAddress: { county: 'Haifa', district: 'north' } },
    ],
    rules: RULES,
  });
  assert.deepEqual(entries.map(e => [e.id, view(e).facts, view(e).items]), [
    ['entity:books', ['country=IL<books>', 'city=Eilat<books>', 'district=eilat<books>'], []],
    [
      'invoice:tlv',
      [
        'country=IL<invoice.place>',
        'city=Tel Aviv<invoice.place>',
        'buyerCountry=IL<customer>',
        'buyerVatStatus=valid<customer.taxId>',
      ],
      ['blocked|rc|buyerVatStatus|rc (0%)'],
    ],
    ['invoice:eil', ['country=IL<books>', 'city=Eilat<invoice.place>', 'district=eilat<invoice.place>'], []],
    [
      'invoice:ny',
      [
        'country=IL<books>',
        'city=Eilat<books>',
        'district=eilat<books>',
        'buyerCountry=US<customer>',
        'buyerVatStatus=valid<customer.taxId>',
      ],
      ['blocked|rc|buyerVatStatus|rc (0%)'],
    ],
    ['invoice:blank-place', ['country=IL<books>', 'county=Haifa<invoice.place>'], []],
  ]);
});

test('D-36 rules-tools: a US place with a district, a place with only a state, and books with no place', () => {
  const ny = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01', endDate: '2026-05-31',
    profiles: { books: { name: 'NY', place: { country: 'US', state: 'NY', county: 'Kings' } } },
    invoices: [
      { id: 'mta', status: 'sent', date: '2026-05-02', metadata: { taxPlace: { country: 'US', district: 'mta' } } },
      { id: 'ca-only', status: 'sent', date: '2026-05-02', metadata: { taxPlace: { region: 'CA' } as never } },
    ],
    rules: RULES,
  });
  assert.deepEqual(ny.map(e => [e.id, view(e).facts, view(e).items]), [
    [
      'entity:books',
      ['country=US<books>', 'state=NY<books>', 'county=Kings<books>'],
      ['applied|ent|country in US|ent (0%)'],
    ],
    [
      'invoice:mta',
      ['country=US<invoice.place>', 'district=mta<invoice.place>', 'buyerCountry=US<customer>'],
      ['applied|district-x|district in mta|district-x (0.38%)'],
    ],
    ['invoice:ca-only', ['country=US<books>', 'state=CA<invoice.place>'], []],
  ]);
  const none = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01', endDate: '2026-05-31',
    invoices: [{ id: 'x', status: 'sent', date: '2026-05-02', metadata: { taxPlace: { country: 'DE', city: 'Berlin' } } }],
    rules: RULES,
  });
  assert.deepEqual(none.map(e => [e.id, view(e).facts, view(e).items]), [
    [
      'invoice:x',
      ['country=DE<invoice.place>', 'city=Berlin<invoice.place>', 'buyerCountry=DE<customer>'],
      ['applied|buyer-de|buyerCountry in DE|buyer-de (0%)'],
    ],
  ]);
});

const BILL_RULES = [
  levyUseTax('ut-tx', 'TX', 0.0625), levyUseTax('ut-tn', 'TN', 0.07), levyUseTax('ut-tx-old', 'TX', 0.05, { validTo: '2025-12-31' }), levyUseTax('ut-tx-new', 'TX', 0.07, { validFrom: '2026-07-01' }),
  rate('pay-roy', 'document', [{ attribute: 'paymentType', op: 'in', values: ['royalties'] }], 0),
  rate('res-non', 'document', [{ attribute: 'payeeResidence', op: 'in', values: ['nonresident'] }], 0),
  rate('svc', 'line', [{ attribute: 'supplyKind', op: 'in', values: ['services'] }], 0.02),
  hol('h-tx', 'tx-back-to-school-2026'),
];

test('D-36 rules-tools: Texas purchase bills — use tax by item taxability, vendor facts, and whether the seller collected tax', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    profiles: { books: { name: 'B', place: { country: 'US', state: 'TX' } } },
    vendors: [{ id: 'v1', metadata: { payeeResidence: 'nonresident', paymentType: 'royalties' } }],
    items: [{ id: 'food', productTaxCategory: 'groceries' }, { id: 'desk', type: 'inventory' }, { id: 'odd', taxCategory: 'unknown-cat' }],
    bills: [
      // groceries are exempt in Texas (no use tax), a desk with no category is general goods (taxable), clothing
      // is taxable, and an unknown category or a missing item cannot be told: blocked
      { id: 'b1', status: 'approved', billNumber: 'BN-1', vendorName: 'Acme', vendorId: 'v1', date: '2026-06-02', taxRate: 0, amountCents: 1000,
        items: [{ itemId: 'food' }, { itemId: 'desk', supplyKind: 'services', paymentType: 'services' }, { itemId: 'odd' }, { taxCategory: 'clothing' }, { itemId: 'missing' }] },
      // 5.00 of tax on the bill: the seller collected it, so no use tax; the bill's own facts beat the vendor's
      { id: 'b2', status: 'approved', vendorId: 'v1', date: '2026-06-03', taxAmountCents: 500, amountCents: 1000, metadata: { payeeResidence: 'resident', paymentType: 'goods', supplyKind: 'services' } },
      { id: 'b3', status: 'approved', issueDate: '2026-06-04', amountCents: 1000, metadata: { taxCollectedBySeller: 'no' }, splits: [{ description: 'x' }], items: [{ itemId: 'food' }] },
      { id: 'b4', status: 'approved', date: '2026-06-04', amountCents: 1000, taxCents: 0 },
      { id: 'b5', status: 'approved', date: '2026-06-04', amountCents: 1000, salesTaxCents: 0, splits: [] },
      { id: 'b6', status: 'approved', date: '2026-07-01', amountCents: 1000 },
    ],
    rules: BILL_RULES,
  });
  assert.deepEqual(entries.map(e => [e.id, e.label, view(e).facts, view(e).items]), [
    ['entity:books', 'B', ['country=US<books>', 'state=TX<books>'], []],
    [
      'bill:b1',
      'BN-1 · Acme',
      [
        'country=US<books>',
        'payeeResidence=nonresident<vendor>',
        'paymentType=royalties,services<bill,line>',
        'productCategory=clothing,groceries,unknown-cat<item,item,item>',
        'state=TX<books>',
        'supplyKind=services<line>',
        'taxCollectedBySeller=no<bill>',
      ],
      [
        'applied|pay-roy|paymentType in royalties|pay-roy (0%)',
        'applied|res-non|payeeResidence in nonresident|res-non (0%)',
        'applied|svc|supplyKind in services|svc (2%)',
        'applied|ut-tx|country in US|Use tax (6.25%)',
        'blocked|ut-tx|productCategory|Use tax (6.25%)',
      ],
    ],
    [
      'bill:b2',
      'b2',
      [
        'country=US<books>',
        'state=TX<books>',
        'payeeResidence=resident<vendor>',
        'paymentType=goods<bill>',
        'supplyKind=services<bill>',
        'taxCollectedBySeller=yes<bill>',
      ],
      ['applied|svc|supplyKind in services|svc (2%)'],
    ],
    [
      'bill:b3',
      'b3',
      ['country=US<books>', 'state=TX<books>', 'taxCollectedBySeller=no<bill>'],
      ['blocked|ut-tx|productCategory|Use tax (6.25%)'],
    ],
    [
      'bill:b4',
      'b4',
      ['country=US<books>', 'state=TX<books>', 'taxCollectedBySeller=no<bill>'],
      ['blocked|ut-tx|productCategory|Use tax (6.25%)'],
    ],
    [
      'bill:b5',
      'b5',
      ['country=US<books>', 'state=TX<books>', 'taxCollectedBySeller=no<bill>'],
      ['blocked|ut-tx|productCategory|Use tax (6.25%)'],
    ],
  ]);
});

test('D-36 rules-tools: label entities, lines in other dimensions merged for display, and a loop of overrides', () => {
  const ov = (id: string, targets: string[]): Rule<TaxEffect> => ({ ...rate(id, 'document', [], 0), combine: 'override', targets }) as Rule<TaxEffect>;
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    profiles: { books: { name: '', place: { country: 'US', state: 'TX' } }, labels: { 'branch:b1': { name: 'Branch One', place: { country: 'US', state: 'TX', city: 'Austin' } } } },
    extraFacts: { labels: {
      'branch:b2': [{ attribute: 'activity', value: 'retail', evidence: { kind: 'authority', ref: 'r', verifiedBy: 'me', verifiedAt: '2026-01-01' } }],
      'nocolon': [{ attribute: 'activity', value: 'x' }],
      ':lead': [{ attribute: 'activity', value: 'y' }],
    } },
    items: [{ id: 'sh', name: 'Shirt', productTaxCategory: 'clothing' }],
    invoices: [{
      id: 'm', status: 'sent', number: 'M-1', date: '2026-06-05', dimensions: { branch: 'b1' },
      items: [
        { itemId: 'sh', rateCents: 1 },
        { description: 'Shirt', dimensions: { branch: 'b2' }, rateCents: 1 },
        { productTaxCategory: 'clothing', dimensions: { branch: 'b2', region: 'r' }, rateCents: 1 },
        { taxCategory: 'groceries', dimensions: {}, rateCents: 1 },
      ],
    }],
    rules: [...RULES, ov('ov-a', ['ov-b']), ov('ov-b', ['ov-a']), ov('ov-c', ['mkt'])],
  });
  assert.deepEqual(entries.map(view), [
    entityWithEnt('entity:books', 'Books', '2026-06-30', ['country=US<books>', 'state=TX<books>']),
    entityWithEnt('entity:branch:b1', 'Branch One', '2026-06-30', ['country=US<branch:b1>', 'state=TX<branch:b1>', 'city=Austin<branch:b1>']),
    entityWithEnt('entity:branch:b2', 'branch:b2', '2026-06-30', ['activity=retail<branch:b2> verified', 'country=US<books>', 'state=TX<books>']),
    {
      id: 'invoice:m',
      kind: 'invoice',
      recordId: 'm',
      label: 'M-1',
      date: '2026-06-05',
      counts: [4, 0, 0, 2],
      items: [
        'applied|cat-clothing|productCategory in clothing|cat-clothing (3%)',
        'applied|city-austin|city in Austin|city-austin (1%)',
        'applied|ov-c||ov-c (0%)',
        'applied|us-tx|country in US; state in TX|us-tx (6.25%)',
        'undecided|ov-a|ov-b|ov-a (0%)',
        'undecided|ov-b|ov-a|ov-b (0%)',
      ],
      facts: [
        'activity=retail<branch:b2> verified',
        'city=Austin<branch:b1>',
        'country=US<branch:b1>',
        'productCategory=clothing,groceries<item,item>',
        'state=TX<branch:b1>',
      ],
      conflicts: [],
    },
  ]);
});

test('D-36 rules-tools: one rule displaced on two lines by two rules lists both; a VAT number checked by no one is declared', () => {
  const ov = (id: string, cat: string): Rule<TaxEffect> =>
    ({ ...rate(id, 'line', [{ attribute: 'productCategory', op: 'in', values: [cat] }], 0), combine: 'override', targets: ['us-tx'] }) as Rule<TaxEffect>;
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    extraFacts: { books: [{ attribute: 'country', value: 'US' }, { attribute: 'state', value: 'TX' }] },
    customers: [{ id: 'c', vatNumber: 'V1', metadata: { vatVerifiedAt: '2026-01-01' } }],
    invoices: [{ id: 'd', status: 'sent', date: '2026-06-05', customerName: 'Pat', customerId: 'c', items: [{ taxCategory: 'clothing' }, { taxCategory: 'groceries' }] }],
    rules: [RULES[0], RULES[7], ov('ov-cl', 'clothing'), ov('ov-gr', 'groceries')],
  });
  assert.deepEqual(entries.map(view), [
    {
      id: 'entity:books',
      kind: 'entity',
      recordId: null,
      label: 'Books',
      date: '2026-06-30',
      counts: [0, 0, 0, 0],
      items: [],
      facts: ['country=US<books>', 'state=TX<books>'],
      conflicts: [],
    },
    {
      id: 'invoice:d',
      kind: 'invoice',
      recordId: 'd',
      label: 'd · Pat',
      date: '2026-06-05',
      counts: [2, 1, 1, 0],
      items: [
        'applied|ov-cl|productCategory in clothing|ov-cl (0%)',
        'applied|ov-gr|productCategory in groceries|ov-gr (0%)',
        'displaced|us-tx|ov-cl; ov-gr|us-tx (6.25%)',
        'blocked|rc|buyerVatStatus|rc (0%)',
      ],
      facts: [
        'buyerVatStatus=valid<customer.taxId>',
        'country=US<books>',
        'productCategory=clothing,groceries<item,item>',
        'state=TX<books>',
      ],
      conflicts: [],
    },
  ]);
});

test('D-36 rules-tools: the unit price a holiday cap compares falls back from rate to unit price to price to amount', () => {
  const usd = { id: 'i', currency: 'USD' };
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1, unitPriceCents: 2, priceCents: 3, amountCents: 4 }, usd, 'USD'), 1);
  assert.equal(resolveLineUnitPriceUsdCents({ unitPriceCents: 2, priceCents: 3, amountCents: 4 }, usd, 'USD'), 2);
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: Number.NaN, priceCents: 3, amountCents: 4 }, usd, 'USD'), 3);
  // a quantity of zero or below counts as one: 4 / 1
  assert.equal(resolveLineUnitPriceUsdCents({ amountCents: 4, quantity: 0 }, usd, 'USD'), 4);
  assert.equal(resolveLineUnitPriceUsdCents({ amountCents: 4, quantity: -2 }, usd, 'USD'), 4);
  // an invoice with no currency is in the books' currency; " usd " is dollars
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 7 }, { id: 'i' }, 'USD'), 7);
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 7 }, { id: 'i', currency: ' usd ' }, 'EUR'), 7);
  // a rate of zero is no rate; with books in euros there is nothing to convert to
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1000 }, { id: 'i', currency: 'EUR', exchangeRate: 0 }, 'USD'), null);
  assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1000 }, { id: 'i', exchangeRate: 1.1 }, 'EUR'), null);
});

test('D-36 rules-tools: a US seller\'s export is a sale to any other recorded country', () => {
  const facts = (country?: string): ComposedFacts =>
    ({ facts: country === undefined ? {} : { country: { attribute: 'country', values: [country], from: ['books'], verified: false } }, conflicts: [] });
  assert.equal(isUsForeignExport(facts(' us '), 'DE'), true);
  assert.equal(isUsForeignExport(facts('US'), 'US'), false);
  assert.equal(isUsForeignExport(facts('US'), ''), false);
  assert.equal(isUsForeignExport(facts('IL'), 'DE'), false);
  assert.equal(isUsForeignExport(facts(), 'DE'), false);
});

test('D-36 rules-tools: a bill line\'s category — its own first, then its item, general for an item with none', () => {
  const itemById = new Map([['a', { productTaxCategory: 'groceries' }], ['b', {}], ['c', { productTaxCategory: 'nope' }]]);
  assert.equal(resolveBillLineTaxCategory(undefined, itemById), undefined);
  assert.equal(resolveBillLineTaxCategory({ productTaxCategory: 'clothing', taxCategory: 'books', itemId: 'a' }, itemById), 'clothing');
  assert.equal(resolveBillLineTaxCategory({ taxCategory: 'books' }, itemById), 'books');
  assert.equal(resolveBillLineTaxCategory({ taxCategory: 'nope', itemId: 'a' }, itemById), undefined);
  assert.equal(resolveBillLineTaxCategory({ itemId: 'a' }, itemById), 'groceries');
  assert.equal(resolveBillLineTaxCategory({ itemId: 'b' }, itemById), 'general');
  assert.equal(resolveBillLineTaxCategory({ itemId: 'c' }, itemById), undefined);
  assert.equal(resolveBillLineTaxCategory({ itemId: 'zz' }, itemById), undefined);
  assert.equal(resolveBillLineTaxCategory({}, itemById), undefined);
});

test('D-36 rules-tools: bill use tax needs a US buyer in the rule\'s state, tax not collected, and the rule in force that day', () => {
  const facts = (country: string, state: string, collected?: string): ComposedFacts => ({
    facts: {
      country: { attribute: 'country', values: [country], from: ['books'], verified: false },
      state: { attribute: 'state', values: [state], from: ['books'], verified: false },
      ...(collected ? { taxCollectedBySeller: { attribute: 'taxCollectedBySeller', values: [collected], from: ['bill'], verified: false } } : {}),
    },
    conflicts: [],
  });
  const rules = [
    levyUseTax('from', 'TX', 0.0625, { validFrom: '2026-06-10' }),
    levyUseTax('to', 'TX', 0.0625, { validFrom: '2020-01-01', validTo: '2026-06-10' }),
    levyUseTax('open', 'TX', 0.0625, { validFrom: '' }),
    rate('plain', 'line', [], 0),
    hol('h', 'tx-back-to-school-2026'),
  ];
  const ids = (r: ReturnType<typeof selectBillLineRules>) => [r.activeRules.map(x => x.id), r.conditionalBlocked.map(x => x.rule.id)];
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'no'), '2026-06-10', 'general')), [['from', 'to', 'open', 'plain'], []]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'no'), '2026-06-09', 'general')), [['to', 'open', 'plain'], []]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'no'), '2026-06-11', undefined)), [['plain'], ['from', 'open']]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'yes'), '2026-06-10', 'general')), [['plain'], []]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX'), '2026-06-10', 'general')), [['plain'], []]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'CA', 'no'), '2026-06-10', 'general')), [['plain'], []]);
  assert.deepEqual(ids(selectBillLineRules(rules, facts('CA', 'TX', 'no'), '2026-06-10', 'general')), [['plain'], []]);
  // groceries are exempt in Texas; in Tennessee they are taxed at the reduced 4%
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'no'), '2026-06-10', 'groceries')), [['plain'], []]);
  const tn = selectBillLineRules([levyUseTax('tn', 'TN', 0.07)], facts('US', 'TN', 'no'), '2026-06-10', 'groceries');
  assert.deepEqual(tn.activeRules.map(r => r.effect), [{ kind: 'use-tax', state: 'TN', stateName: 'TN', rate: 0.04, note: '' }]);
  // unclear (software as a service in Texas) is not taxable: blocked until someone decides
  assert.deepEqual(ids(selectBillLineRules(rules, facts('US', 'TX', 'no'), '2026-06-10', 'saas')), [['plain'], ['from', 'to', 'open']]);
});

// W8: only documents with counted statuses contribute to the rule outcome report.
test('rule outcomes exclude draft, void, rejected and missing-status documents', () => {
  const date = '2026-06-15';
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30', bookCurrency: 'USD',
    invoices: [{ id: 'sent', date, status: 'sent' }, { id: 'draft', date, status: 'draft' }, { id: 'void', date, status: 'void' }, { id: 'missing', date }],
    bills: [{ id: 'approved', date, status: 'approved' }, { id: 'rejected', date, status: 'rejected' }, { id: 'draft', date, status: 'draft' }, { id: 'missing', date }],
    rules: [],
  });
  assert.deepEqual(entries.map(e => e.id).sort(), ['bill:approved', 'invoice:sent']);
});
