/**
 * D-36 (rules-tools): the C-57 rule outcome viewer's edges, beyond tax-mutation-gold-d36-rules-viewer.test.ts —
 * conflicting labels merged across lines (and cleared by an invoice's own place), lines in other dimensions, which
 * dimension wins by default, label entities in name order, two rules displaced or blocked in one entry, loops of
 * overrides, holiday rules kept off the document, padded places and currencies, items found by name, first and last
 * days of the period, and bills with no lines or no tax figure. The viewer shows rules and facts; it computes no tax.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWorkspaceRuleOutcomes, type OutcomeViewerEntry } from '../lib/rules/outcomeViewer';
import { isDomesticUsRule, resolveInvoiceDestination, selectBillLineRules, selectInvoiceLineRules } from '../lib/rules/outcomeRuleSelection';
import type { TaxEffect } from '../lib/rules/packs';
import type { Rule } from '../lib/rules/rules';
import type { Fact } from '../lib/rules/facts';
import type { TaxPlace, TaxProfile } from '../areas/tax/domain/tax/profile';

const src = { authority: 'Test', url: 'https://example.test/' };
type When = Rule<TaxEffect>['when'];
const rate = (id: string, scope: Rule<TaxEffect>['scope'], when: When, extra: Partial<Rule<TaxEffect>> = {}): Rule<TaxEffect> =>
  ({ id, name: id, scope, when, combine: 'accumulate', effect: { kind: 'rate', level: 'state', name: id, rate: 0.01 }, validFrom: '2020-01-01', source: src, status: 'calculation', ...extra }) as Rule<TaxEffect>;
const is = (attribute: string, ...values: string[]) => ({ attribute, op: 'in', values }) as When[number];
const ov = (id: string, scope: Rule<TaxEffect>['scope'], targets: string[], when: When = []): Rule<TaxEffect> => rate(id, scope, when, { combine: 'override', targets });

const facts = (e: OutcomeViewerEntry) => Object.values(e.composed.facts).map(f => `${f!.attribute}=${f!.values.join(',')}<${f!.from.join(',')}>${f!.verified ? ' verified' : ''}`);
const view = (e: OutcomeViewerEntry) => ({ id: e.id, label: e.label, facts: facts(e), conflicts: e.composed.conflicts.map(c => `${c.attribute}: ${c.candidates.map(x => `${x.value}<${x.from}>`).join(' ')}`), items: e.items.map(i => `${i.bucket}|${i.rule.id}|${i.reason}`) });

const LABELS: Record<string, TaxProfile> = {
  'branch:b1': { name: 'One', place: { country: 'US', state: 'TX' }, basis: 'cash' as const },
  'branch:b3': { name: 'Three', place: { country: 'US', state: 'TX' } },
  'region:r': { name: 'R', place: { country: 'US', state: 'CA' }, basis: 'accrual' as const },
  'region:r2': { name: 'R2', place: { city: 'Austin' } as unknown as TaxPlace },
};

/** How the four LABELS read on their own when the books' profile names only the United States. */
const LABEL_ENTRIES_UNDER_US_BOOKS = [
  {
    id: 'entity:branch:b1',
    label: 'One',
    facts: ['country=US<branch:b1>', 'state=TX<branch:b1>', 'accountingMethod=cash<branch:b1>'],
    conflicts: [],
    items: [],
  },
  {
    id: 'entity:branch:b3',
    label: 'Three',
    facts: ['country=US<branch:b3>', 'state=TX<branch:b3>'],
    conflicts: [],
    items: [],
  },
  {
    id: 'entity:region:r',
    label: 'R',
    facts: ['country=US<region:r>', 'state=CA<region:r>', 'accountingMethod=accrual<region:r>'],
    conflicts: [],
    items: [],
  },
  {
    id: 'entity:region:r2',
    label: 'R2',
    facts: ['city=Austin<region:r2>', 'country=US<books>'],
    conflicts: [],
    items: [],
  },
];

test('D-36 rules-tools: lines whose labels conflict — candidates merged across lines without repeats, attributes in name order', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30', dimensionOrder: ['branch', 'region'],
    profiles: { books: { name: 'B', place: { country: 'US', state: 'NY' } }, labels: LABELS },
    extraFacts: { books: [{ attribute: 'activity', value: 'retail' }], labels: { 'branch:b1': [{ attribute: 'activity', value: 'online' }], 'branch:xregion=y': [{ attribute: 'activity', value: 'odd' }] } },
    invoices: [
      // b1 and r disagree on the state and the accounting method; b3 and r on the state. TX from b1 and TX from b3 are two candidates
      { id: 'c1', status: 'sent', date: '2026-06-10', items: [{ dimensions: { branch: 'b1', region: 'r' } }, { dimensions: { branch: 'b3', region: 'r' } }] },
      // the document's branch and the line's region both count
      { id: 'c2', status: 'sent', date: '2026-06-10', dimensions: { branch: 'b1' }, items: [{ dimensions: { region: 'r2' } }] },
      // two lines in different single labels are composed apart
      { id: 'c3', status: 'sent', date: '2026-06-10', items: [{ dimensions: { branch: 'b3' } }, { dimensions: { branch: 'b1' } }] },
      { id: 'c4', status: 'sent', date: '2026-06-10', items: [{ dimensions: { branch: 'x', region: 'y' } }, { dimensions: { branch: 'xregion=y' } }] },
    ],
    rules: [rate('tx', 'line', [is('state', 'TX')]), rate('both', 'line', [is('state', 'TX'), is('accountingMethod', 'cash')]), rate('city', 'line', [is('city', 'Austin')])],
  });
  assert.deepEqual(entries.filter(e => e.kind === 'invoice').map(view), [
    {
      id: 'invoice:c1',
      label: 'c1',
      facts: [
        'accountingMethod=accrual,cash<region:r,branch:b1>',
        'activity=online,retail<branch:b1,books>',
        'country=US<branch:b1>',
        'state=TX<branch:b1>',
      ],
      conflicts: [
        'accountingMethod: cash<branch:b1> accrual<region:r>',
        'state: TX<branch:b1> CA<region:r> TX<branch:b3>',
      ],
      items: ['undecided|both|state, accountingMethod', 'undecided|tx|state'],
    },
    {
      id: 'invoice:c2',
      label: 'c2',
      facts: [
        'activity=online,retail<branch:b1,books>',
        'country=US<branch:b1>',
        'state=TX<branch:b1>',
        'accountingMethod=cash<branch:b1>',
        'city=Austin<region:r2>',
      ],
      conflicts: [],
      items: [
        'applied|both|state in TX; accountingMethod in cash',
        'applied|city|city in Austin',
        'applied|tx|state in TX',
      ],
    },
    {
      id: 'invoice:c3',
      label: 'c3',
      facts: [
        'accountingMethod=cash<branch:b1>',
        'activity=online,retail<branch:b1,books>',
        'country=US<branch:b3>',
        'state=TX<branch:b3>',
      ],
      conflicts: [],
      items: ['applied|both|state in TX; accountingMethod in cash', 'applied|tx|state in TX'],
    },
    {
      id: 'invoice:c4',
      label: 'c4',
      facts: ['activity=odd,retail<branch:xregion=y,books>', 'country=US<books>', 'state=NY<books>'],
      conflicts: [],
      items: [],
    },
  ]);
});

test('D-36 rules-tools: an invoice\'s own place clears the labels\' state conflict but not the others; padded places are trimmed', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30', dimensionOrder: ['branch', 'region'],
    profiles: { books: { name: 'B', place: { country: 'US' } }, labels: LABELS },
    invoices: [
      { id: 'p1', status: 'sent', date: '2026-06-10', dimensions: { branch: 'b1', region: 'r' }, metadata: { taxPlace: { country: ' us ', state: 'TX', county: ' Travis ', city: ' Austin ', district: ' mta ' } } },
      { id: 'p2', status: 'sent', date: '2026-06-10', dimensions: { branch: 'b1', region: 'r' } },
    ],
    rules: [rate('travis', 'line', [is('county', 'Travis')]), rate('austin', 'line', [is('city', 'Austin')]), rate('mta', 'line', [is('district', 'mta')]), rate('m', 'line', [is('accountingMethod', 'cash')])],
  });
  assert.deepEqual(entries.map(view), [
    { id: 'entity:books', label: 'B', facts: ['country=US<books>'], conflicts: [], items: [] },
    ...LABEL_ENTRIES_UNDER_US_BOOKS,
    {
      id: 'invoice:p1',
      label: 'p1',
      facts: [
        'country=US<invoice.place>',
        'accountingMethod=cash<branch:b1>',
        'state=TX<invoice.place>',
        'county=Travis<invoice.place>',
        'city=Austin<invoice.place>',
        'district=mta<invoice.place>',
        'buyerCountry=US<customer>',
      ],
      conflicts: ['accountingMethod: cash<branch:b1> accrual<region:r>'],
      items: [
        'applied|austin|city in Austin',
        'applied|mta|district in mta',
        'applied|travis|county in Travis',
        'undecided|m|accountingMethod',
      ],
    },
    {
      id: 'invoice:p2',
      label: 'p2',
      facts: ['country=US<branch:b1>', 'state=TX<branch:b1>', 'accountingMethod=cash<branch:b1>'],
      conflicts: ['state: TX<branch:b1> CA<region:r>', 'accountingMethod: cash<branch:b1> accrual<region:r>'],
      items: ['undecided|m|accountingMethod'],
    },
  ]);
  // books in " us " are a US seller: a US invoice place is the same country, so it replaces the books' state
  const padded = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    extraFacts: { books: [{ attribute: 'country', value: ' us ' }, { attribute: 'state', value: 'NY' }] },
    invoices: [{ id: 'p3', status: 'sent', date: '2026-06-10', metadata: { taxPlace: { country: 'US', state: 'TX' } } }],
    rules: [],
  });
  assert.deepEqual(padded.map(facts), [
    ['country= us <books>', 'state=NY<books>'],
    ['country=US<invoice.place>', 'state=TX<invoice.place>', 'buyerCountry=US<customer>'],
  ]);
});

test('D-36 rules-tools: entities in name order; the first dimension wins by default; no profile name falls back', () => {
  const labels: Record<string, Fact[]> = { 'zeta:1': [{ attribute: 'activity', value: 'z' }], 'branch:b1': [{ attribute: 'state', value: 'TX' }], 'world:w': [{ attribute: 'state', value: 'CA' }] };
  const a = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    extraFacts: { books: [{ attribute: 'country', value: 'US' }], labels },
    // "world" comes first unless an order is given, then the label dimensions as they were added
    invoices: [{ id: 'w', status: 'sent', date: '2026-06-10', dimensions: { branch: 'b1', world: 'w' } }],
    rules: [],
  });
  assert.deepEqual(a.map(e => [e.id, e.label, facts(e)]), [
    ['entity:books', 'Books', ['country=US<books>']],
    ['entity:branch:b1', 'branch:b1', ['state=TX<branch:b1>', 'country=US<books>']],
    ['entity:world:w', 'world:w', ['state=CA<world:w>', 'country=US<books>']],
    ['entity:zeta:1', 'zeta:1', ['activity=z<zeta:1>', 'country=US<books>']],
    ['invoice:w', 'w', ['state=CA<world:w>', 'country=US<books>']],
  ]);
  // a profile with labels but no books profile still names the books entity
  const b = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    profiles: { labels: { 'branch:b1': { name: 'One', place: { country: 'US' } } } },
    extraFacts: { books: [{ attribute: 'country', value: 'IL' }] },
    rules: [],
  });
  assert.deepEqual(b.map(e => [e.id, e.label]), [['entity:books', 'Books'], ['entity:branch:b1', 'One']]);
});

test('D-36 rules-tools: two rules displaced and two blocked in one entry, a rule on two conflicting facts, and a loop of three', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30', dimensionOrder: ['branch', 'region'],
    profiles: { books: { name: 'B', place: { country: 'US' } }, labels: LABELS },
    customers: [{ id: 'c', vatNumber: 'V', country: 'US' }],
    invoices: [{ id: 'x', status: 'sent', date: '2026-06-10', customerId: 'c', dimensions: { branch: 'b1', region: 'r' }, metadata: { channel: 'web' } }],
    rules: [
      rate('r1', 'document', []), rate('r2', 'document', []), ov('top', 'document', ['r1', 'r2']),
      rate('v1', 'document', [], { requiresVerified: ['buyerVatStatus', 'buyerCountry'] }), rate('v2', 'document', [is('channel', 'web')], { requiresVerified: ['channel'] }),
      rate('two', 'document', [is('state', 'TX'), is('accountingMethod', 'cash')]),
      ov('la', 'document', ['lb', 'lc']), ov('lb', 'document', ['la']), ov('lc', 'document', ['la']),
    ],
  });
  assert.deepEqual(entries.map(view), [
    { id: 'entity:books', label: 'B', facts: ['country=US<books>'], conflicts: [], items: [] },
    ...LABEL_ENTRIES_UNDER_US_BOOKS,
    {
      id: 'invoice:x',
      label: 'x',
      facts: [
        'country=US<branch:b1>',
        'state=TX<branch:b1>',
        'accountingMethod=cash<branch:b1>',
        'buyerCountry=US<customer>',
        'buyerVatStatus=valid<customer.taxId>',
        'channel=web<invoice>',
      ],
      conflicts: ['state: TX<branch:b1> CA<region:r>', 'accountingMethod: cash<branch:b1> accrual<region:r>'],
      items: [
        'applied|top|',
        'displaced|r1|top',
        'displaced|r2|top',
        'blocked|v1|buyerVatStatus, buyerCountry',
        'blocked|v2|channel',
        'undecided|la|lb -> lc',
        'undecided|lb|la',
        'undecided|lc|la',
        'undecided|two|state, accountingMethod',
      ],
    },
  ]);
});

test('D-36 rules-tools: holiday rules never apply to a document; an export leaves out US document rules', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-08-01', endDate: '2026-08-31', bookCurrency: ' usd ',
    profiles: { books: { name: 'B', place: { country: 'US', state: 'TX' } } },
    customers: [{ id: 'de', country: 'DE' }],
    items: [{ id: 'svc', name: 'Consulting', type: 'service' }, { id: 'tee', name: 'Tee', itemType: 'inventory', taxCategory: 'clothing' }],
    invoices: [
      // " usd " books: a line with no currency is in dollars, so the $50 shirt fits the Texas cap
      { id: 'h1', status: 'sent', date: '2026-08-08', items: [{ description: 'Tee', rateCents: 5000 }] },
      { id: 'h2', status: 'sent', date: '2026-08-08', items: [{ description: 'Consulting', rateCents: 5000 }] },
      { id: 'ex', status: 'sent', date: '2026-08-08', customerId: 'de' },
      { id: 'dom', status: 'sent', date: '2026-08-08' },
    ],
    rules: [
      { ...rate('hol-doc', 'document', []), effect: { kind: 'sales-tax-holiday', holiday: 'tx-back-to-school-2026' } } as unknown as Rule<TaxEffect>,
      { ...rate('hol', 'line', []), effect: { kind: 'sales-tax-holiday', holiday: 'tx-back-to-school-2026' } } as unknown as Rule<TaxEffect>,
      rate('us-doc', 'document', [is('country', 'US')]), rate('svc', 'line', [is('productCategory', 'services')]),
    ],
  });
  assert.deepEqual(entries.filter(e => e.kind === 'invoice').map(view), [
    {
      id: 'invoice:h1',
      label: 'h1',
      facts: ['country=US<books>', 'state=TX<books>', 'productCategory=clothing<item>'],
      conflicts: [],
      items: ['applied|hol|', 'applied|us-doc|country in US'],
    },
    {
      id: 'invoice:h2',
      label: 'h2',
      facts: ['country=US<books>', 'state=TX<books>', 'productCategory=services<item>'],
      conflicts: [],
      items: ['applied|svc|productCategory in services', 'applied|us-doc|country in US'],
    },
    {
      id: 'invoice:ex',
      label: 'ex',
      facts: ['country=US<books>', 'state=TX<books>', 'buyerCountry=DE<customer>'],
      conflicts: [],
      items: ['blocked|hol|productCategory', 'blocked|hol-doc|productCategory'],
    },
    {
      id: 'invoice:dom',
      label: 'dom',
      facts: ['country=US<books>', 'state=TX<books>'],
      conflicts: [],
      items: ['applied|us-doc|country in US', 'blocked|hol|productCategory', 'blocked|hol-doc|productCategory'],
    },
  ]);
});

test('D-36 rules-tools: a label\'s category and the line\'s are a set; the first and last days count; bills with no lines or a NaN tax', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30',
    extraFacts: { books: [{ attribute: 'country', value: 'US' }], labels: { 'branch:b1': [{ attribute: 'productCategory', value: 'clothing', evidence: { kind: 'authority', ref: 'r', verifiedBy: 'me', verifiedAt: '2026-01-01' } }] } },
    invoices: [
      { id: 'first', status: 'sent', date: '2026-06-01', dimensions: { branch: 'b1' }, items: [{ taxCategory: 'clothing' }, { taxCategory: 'books' }] },
      { id: 'last', status: 'sent', date: '2026-06-30', dimensions: { branch: 'b1' }, items: [{ taxCategory: 'clothing' }] },
      { id: 'before', status: 'sent', date: '2026-05-31' },
    ],
    bills: [
      { id: 'b-first', status: 'approved', date: '2026-06-01', amountCents: 100, items: [] },
      { id: 'b-last', status: 'approved', date: '2026-06-30T23:00:00Z', amountCents: 100, taxAmountCents: Number.NaN },
      { id: 'b-before', status: 'approved', date: '2026-05-31', amountCents: 100 },
      { id: 'b-after', status: 'approved', date: '2026-07-01', amountCents: 100 },
    ],
    rules: [rate('cl', 'line', [is('productCategory', 'clothing')], { requiresVerified: ['productCategory'] })],
  });
  assert.deepEqual(entries.map(view), [
    { id: 'entity:books', label: 'Books', facts: ['country=US<books>'], conflicts: [], items: [] },
    {
      id: 'entity:branch:b1',
      label: 'branch:b1',
      facts: ['productCategory=clothing<branch:b1> verified', 'country=US<books>'],
      conflicts: [],
      items: [],
    },
    {
      id: 'invoice:first',
      label: 'first',
      facts: ['country=US<books>', 'productCategory=books,clothing<item,branch:b1>'],
      conflicts: [],
      items: ['blocked|cl|productCategory'],
    },
    {
      id: 'invoice:last',
      label: 'last',
      facts: ['productCategory=clothing<branch:b1>', 'country=US<books>'],
      conflicts: [],
      items: ['blocked|cl|productCategory'],
    },
    { id: 'bill:b-first', label: 'b-first', facts: ['country=US<books>'], conflicts: [], items: [] },
    { id: 'bill:b-last', label: 'b-last', facts: ['country=US<books>'], conflicts: [], items: [] },
  ]);
});

test('D-36 rules-tools: a domestic US rule names the United States alone, with "in"', () => {
  const r = (when: When) => isDomesticUsRule(rate('r', 'line', when));
  assert.equal(r([is('state', 'TX'), is('country', 'US')]), true);
  assert.equal(r([is('country', 'US', 'CA')]), false);
  assert.equal(r([is('country', 'CA')]), false);
  assert.equal(r([is('state', 'US')]), false);
  assert.equal(r([{ attribute: 'country', op: 'not-in', values: ['US'] } as unknown as When[number]]), false);
  assert.equal(r([{ attribute: 'country', op: 'in' } as When[number]]), false);
  assert.equal(r([]), false);
});

test('D-36 rules-tools: where an invoice went — its own place, the shipping address, then the customer\'s; a place with no country is inside one', () => {
  const dest = (inv: Record<string, unknown>, customer?: Record<string, unknown>) => resolveInvoiceDestination({ id: 'i', ...inv }, customer ? { id: 'c', ...customer } : undefined);
  assert.deepEqual(dest({ metadata: { taxPlace: { country: ' de ' } } }, { id: 'c', country: 'FR' }), { place: { country: ' de ' }, buyerCountry: 'DE', effectiveDestCountry: 'DE' });
  // blank fields are no place: the shipping address is used
  assert.deepEqual(dest({ metadata: { taxPlace: { county: '  ', city: ' ', district: ' ', country: '' } }, shippingAddress: { country: 'GB' } }), { place: { country: 'GB' }, buyerCountry: 'GB', effectiveDestCountry: 'GB' });
  for (const place of [{ county: 'Kings' }, { city: 'Austin' }, { district: 'mta' }, { state: 'TX' }]) {
    assert.deepEqual(dest({ shippingAddress: place }, { country: ' us ' }), { place, buyerCountry: 'US', effectiveDestCountry: '' });
  }
  // no place at all: the customer's country (its tax place first) is the destination
  assert.deepEqual(dest({}, { country: ' de ' }), { place: undefined, buyerCountry: 'DE', effectiveDestCountry: 'DE' });
  assert.deepEqual(dest({}, { country: 'DE', metadata: { taxPlace: { country: 'fr' } } }), { place: { country: 'fr' }, buyerCountry: 'FR', effectiveDestCountry: 'FR' });
  assert.deepEqual(dest({}), { place: undefined, buyerCountry: '', effectiveDestCountry: '' });
});

test('D-36 rules-tools: holiday lines on the first day, an unknown band, and Florida\'s bands with no category', () => {
  const place = (country?: string, state?: string) => ({ facts: {
    ...(country ? { country: { attribute: 'country' as const, values: [country], from: ['books'], verified: false } } : {}),
    ...(state ? { state: { attribute: 'state' as const, values: [state], from: ['books'], verified: false } } : {}),
  }, conflicts: [] });
  const hol = (holiday: string) => ({ ...rate('h', 'line', []), effect: { kind: 'sales-tax-holiday', holiday } }) as unknown as Rule<TaxEffect>;
  const pick = (r: ReturnType<typeof selectInvoiceLineRules>) => [r.activeRules.map(x => x.id), r.conditionalBlocked.map(x => `${x.rule.id}:${x.unverified.join(',')}`)];
  const tx = [hol('tx-back-to-school-2026'), rate('plain', 'line', [])];
  const fl = [hol('fl-back-to-school-2026')];
  // Texas starts on Friday 7 August: a $99.99 shirt that day is in
  assert.deepEqual(pick(selectInvoiceLineRules(tx, place('US', 'TX'), '2026-08-07', 'clothing', undefined, 9999, false)), [['h', 'plain'], []]);
  assert.deepEqual(pick(selectInvoiceLineRules(tx, place('US', 'TX'), '2026-08-08', 'clothing', 'no-such-band', 1, false)), [['plain'], []]);
  // with no country or state recorded no holiday applies
  assert.deepEqual(pick(selectInvoiceLineRules(tx, place(), '2026-08-08', 'clothing', undefined, 1, false)), [['plain'], []]);
  // Florida's school supplies ($50 or less) and learning aids ($30 or less) have no category: $40.00 might be supplies
  assert.deepEqual(pick(selectInvoiceLineRules(fl, place('US', 'FL'), '2026-08-01', undefined, undefined, 4000, false)), [[], ['h:productCategory']]);
  // $1,400.00 fits neither; only a computer ("general", up to $1,500) is in at that price
  assert.deepEqual(pick(selectInvoiceLineRules(fl, place('US', 'FL'), '2026-08-01', undefined, undefined, 140000, false)), [[], []]);
  assert.deepEqual(pick(selectInvoiceLineRules(fl, place('US', 'FL'), '2026-08-01', 'general', undefined, 140000, false)), [['h'], []]);
  const bill = selectBillLineRules([rate('plain', 'line', [])], place(), '2026-08-01', 'general');
  assert.deepEqual([bill.activeRules.map(x => x.id), bill.conditionalBlocked], [['plain'], []]);
});

// W8: only counted documents belong to this workspace outcome report.
test('W8: draft, void and missing-status documents are not counted as posted outcomes', () => {
  const rows = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01', endDate: '2026-06-30', rules: [],
    invoices: [{ id: 'posted', date: '2026-06-10', status: 'sent' }, { id: 'draft', date: '2026-06-10', status: 'draft' }, { id: 'void', date: '2026-06-10', status: 'void' }, { id: 'unknown', date: '2026-06-10' }],
    bills: [{ id: 'posted-bill', date: '2026-06-10', status: 'approved' }, { id: 'draft-bill', date: '2026-06-10', status: 'draft' }],
  });
  assert.deepEqual(rows.filter(row => row.kind !== 'entity').map(row => row.id).sort(), ['bill:posted-bill', 'invoice:posted']);
});
