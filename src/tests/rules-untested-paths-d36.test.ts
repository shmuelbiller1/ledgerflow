/**
 * D-36 follow-up: rules-engine paths no test walked yet (the src/lib/rules coverage gate, 88%), each with its
 * answer written out by hand: every kind of rule effect in words, the rule-pack change report with added, ended and
 * changed rules, the lint summary line, a combined local rate displacing only the component rows it overlaps, and the
 * unit price the sales-tax-holiday caps compare (converted to US cents from yen, euro and dinar invoices), and one
 * Tennessee bill whose two lines take the use tax at two rates and carry facts of their own. Tests only.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWorkspaceRuleOutcomes, summarizeTaxEffect } from '../lib/rules/outcomeViewer';
import { diffRuleSnapshots, packDiffMarkdown, type RuleSnapshot } from '../lib/rules/packDiff';
import { ruleLintSummary } from '../lib/rules/lint';
import { localRateKey, usLocalRatePack } from '../lib/rules/packs/usLocalRatePack';
import { resolveInvoiceDestination, resolveLineUnitPriceUsdCents } from '../lib/rules/outcomeRuleSelection';
import type { StateLocalRateRow } from '../areas/tax/domain/tax/stateLocalRateImporters';

describe('D-36 every rule effect in words', () => {
  test('each of the thirteen kinds reads as the outcome viewer shows it', () => {
    const cases: Array<[Parameters<typeof summarizeTaxEffect>[0], string]> = [
      [{ kind: 'rate', level: 'state', name: 'Texas state sales tax', rate: 0.0625 }, 'Texas state sales tax (6.25%)'],
      // 8.875% shows to two places: 887.5 hundredths of a percent round to 888
      [{ kind: 'rate', level: 'city', name: 'New York City sales tax', rate: 0.08875 }, 'New York City sales tax (8.88%)'],
      [{ kind: 'filing', form: 'VAT return', frequency: 'quarterly', due: 'one month and seven days after the period' }, 'VAT return (quarterly)'],
      [{ kind: 'nexus', thresholdCents: 50_000_000, transactions: null, test: 'either' }, 'Nexus threshold (either)'],
      [{ kind: 'registration-threshold', scheme: 'uk-vat', currency: 'GBP', thresholdCents: 9_000_000, activityValue: 'taxable-turnover', window: 'rolling-12-months', note: '' }, 'uk-vat (GBP)'],
      [{ kind: 'marketplace', state: 'TX', stateName: 'Texas', assertedFrom: '2019-10-01', note: '' }, 'Marketplace facilitator (Texas)'],
      [{ kind: 'withholding-default', paymentType: 'services', residence: 'foreign', ratePercent: 30, base: 'payment-less-vat', note: '' }, 'Withholding 30% (services)'],
      [{ kind: 'reverse-charge', supplierCountry: 'DE', supply: 'services', basis: 'Article 196', taxedBy: 'buyer', note: '' }, 'Reverse charge (services, DE)'],
      [{ kind: 'flat-rate-scheme', category: 'hairdressing', categoryName: 'Hairdressing or other beauty treatment services', percent: 13, firstYearDiscountPoints: 1, note: '' }, 'Flat rate 13% (Hairdressing or other beauty treatment services)'],
      [{ kind: 'use-tax', state: 'TN', stateName: 'Tennessee', rate: 0.07, note: '' }, 'Use tax (7%)'],
      [{ kind: 'scheme-threshold', scheme: 'uk-cash-accounting', currency: 'GBP', thresholdCents: 135_000_000, measure: 'estimated taxable turnover', note: '' }, 'uk-cash-accounting (GBP)'],
      [{ kind: 'import-vat', supply: 'goods', collectedBy: 'customs', rate: 0.18, basis: 'customs value plus duty', note: '' }, 'Import VAT (goods, customs)'],
      [{ kind: 'il-foreign-resident-service', zeroRate: 0, ordinaryRate: 0.18, basis: '§30(a)(5)', exclusions: [], reg12ADocuments: [], note: '' }, '§30(a)(5) foreign-resident zero-rating (fallback 18%)'],
      [{ kind: 'sales-tax-holiday', holiday: 'tx-back-to-school', bands: [], note: '' }, 'Sales tax holiday (tx-back-to-school)'],
    ];
    for (const [effect, words] of cases) assert.equal(summarizeTaxEffect(effect), words, effect.kind);
  });
});

describe('D-36 the rule-pack change report', () => {
  const snapshot = (over: Partial<RuleSnapshot> & Pick<RuleSnapshot, 'id' | 'name'>): RuleSnapshot => ({
    pack: 'us-sales-tax', scope: 'line', combine: 'accumulate', validFrom: '2025-01-01', isRate: true, effectKind: 'rate',
    sourceUrl: `https://example.gov/${over.id}`, when: ['state=TX'], ...over,
  });

  test('added, ended and changed rules each get their table, with rates in percent and blanks where there is none', () => {
    const before = [
      snapshot({ id: 'a', name: 'State rate', rate: 0.06 }),
      snapshot({ id: 'b', name: 'Old city rate', rate: 0.05, validTo: '2026-03-31' }),
    ];
    const after = [
      snapshot({ id: 'a', name: 'State rate', rate: 0.065 }),
      snapshot({ id: 'c', name: 'Transit district', rate: 0.1, validFrom: '2026-04-01' }),
      snapshot({ id: 'd', name: 'Quarterly return', isRate: false, effectKind: 'filing', validFrom: '2026-04-01' }),
    ];
    const diff = diffRuleSnapshots(before, after, { beforeDate: '2026-01-01', afterDate: '2026-04-01' });
    assert.deepEqual([diff.added.map(r => r.id), diff.ended.map(r => r.id), diff.changed.map(r => r.id), diff.unchanged], [['c', 'd'], ['b'], ['a'], 0]);
    assert.equal(packDiffMarkdown(diff), [
      '# Rule pack changes — 2026-01-01 → 2026-04-01',
      '',
      '2 added, 1 ended, 1 changed (0 unchanged). Check each row below against the source it names before a filing position: a change here is what the packs now say, not a reviewed tax answer.',
      '',
      '## Added rules',
      '',
      '| rule | pack | from | rate | source |',
      '| --- | --- | --- | --- | --- |',
      '| Transit district | us-sales-tax | 2026-04-01 | 10% | https://example.gov/c |',
      '| Quarterly return | us-sales-tax | 2026-04-01 |  | https://example.gov/d |',
      '',
      '## Rules that ended (no longer in the packs)',
      '',
      '| rule | pack | was from | was to | rate |',
      '| --- | --- | --- | --- | --- |',
      '| Old city rate | us-sales-tax | 2025-01-01 | 2026-03-31 | 5% |',
      '',
      '## Changed rules',
      '',
      '| rule | field | was | is now |',
      '| --- | --- | --- | --- |',
      '| State rate | rate | 6% | 6.5% |',
      '',
    ].join('\n'));
  });

  test('the lint summary counts the rules checked and the problems found', () => {
    assert.equal(ruleLintSummary([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ rule: 'b', field: 'name', problem: 'the rule needs a name' }]), '3 rule(s) checked, 1 problem(s)');
    assert.equal(ruleLintSummary([], []), '0 rule(s) checked, 0 problem(s)');
  });
});

describe('D-36 local rates', () => {
  const row = (over: Partial<StateLocalRateRow> & Pick<StateLocalRateRow, 'validFrom' | 'basis' | 'rate' | 'sourceRow'>): StateLocalRateRow => ({
    state: 'TX', jurisdiction: 'Austin', validTo: null, source: 'https://comptroller.texas.gov/taxes/sales/', ...over,
  });

  test('a combined figure displaces the component rows of its place that overlap it, and not one that ended before', () => {
    const pack = usLocalRatePack([
      row({ rate: 0.01, basis: 'component', validFrom: '2024-01-01', validTo: '2025-12-31', sourceRow: 2 }),
      row({ rate: 0.01, basis: 'component', validFrom: '2026-01-01', sourceRow: 3 }),
      row({ rate: 0.0825, basis: 'combined', validFrom: '2026-02-01', validTo: '2026-12-31', sourceRow: 4 }),
    ]);
    const combined = pack.rules.find(r => r.id === 'us-local-tx-austin-2026-02-01');
    assert.ok(combined);
    assert.equal(combined.name, 'Austin combined local sales tax 8.25%');
    assert.equal(combined.combine, 'override');
    // the 2024 row ended on 31 Dec 2025, a month before the combined figure starts: it is not named
    assert.deepEqual(combined.targets?.filter(id => id.startsWith('us-local-')), ['us-local-tx-austin-2026-01-01']);
    assert.ok(combined.targets?.some(id => !id.startsWith('us-local-')), 'the Texas state rate rule is named too');
    const components = pack.rules.filter(r => r.combine === 'accumulate').map(r => r.id);
    assert.deepEqual(components, ['us-local-tx-austin-2024-01-01', 'us-local-tx-austin-2026-01-01']);
  });

  test('a New York row whose own name says city is keyed as a city; any other New York row is a county', () => {
    const ny = (jurisdiction: string) => localRateKey(row({ state: 'NY', jurisdiction, rate: 0.045, basis: 'component', validFrom: '2026-03-01', sourceRow: 5 }));
    assert.deepEqual(ny('New York City'), { key: { attribute: 'city', value: 'new-york-city' } });
    assert.deepEqual(ny('Albany County'), { key: { attribute: 'county', value: 'albany' } });
  });
});

describe('D-36 the unit price a holiday cap compares, in US cents', () => {
  const inv = (currency: string, exchangeRate?: number) => ({ id: 'i1', currency, ...(exchangeRate ? { exchangeRate } : {}) }) as Parameters<typeof resolveLineUnitPriceUsdCents>[1];

  test('a foreign invoice converts at its own rate, in each currency\'s minor units', () => {
    // ¥1,500 at 0.0067 = $10.05: yen have no minor unit, cents have two, so 1,500 x 0.0067 x 100 = 1,005
    assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1500 }, inv('JPY', 0.0067), 'USD'), 1005);
    // €10.00 at 1.1 = $11.00
    assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1000 }, inv('EUR', 1.1), 'USD'), 1100);
    // KWD 12.345 at 3.25 = $40.12125: 12,345 fils x 3.25 / 10 = 4,012.125, so 4,012 cents
    assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 12345 }, inv('KWD', 3.25), 'USD'), 4012);
  });

  test('a line amount is split over its quantity; with no rate, or books not in dollars, there is no price to compare', () => {
    // $29.99 for two: 2,999 / 2 = 1,499.5, rounded half up to 1,500
    assert.equal(resolveLineUnitPriceUsdCents({ amountCents: 2999, quantity: 2 }, inv('USD'), 'USD'), 1500);
    assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1000 }, inv('EUR'), 'USD'), null);
    assert.equal(resolveLineUnitPriceUsdCents({ rateCents: 1000 }, inv('EUR', 1.1), 'GBP'), null);
    assert.equal(resolveLineUnitPriceUsdCents({}, inv('USD'), 'USD'), null);
  });

  test('an invoice place with only a city is used, and with no country of its own the party\'s country is not assumed', () => {
    const { place, buyerCountry, effectiveDestCountry } = resolveInvoiceDestination(
      { id: 'i1', metadata: { taxPlace: { city: 'Austin' } } } as Parameters<typeof resolveInvoiceDestination>[0],
      { id: 'c1', country: 'CA' } as Parameters<typeof resolveInvoiceDestination>[1],
    );
    assert.deepEqual(place, { city: 'Austin' });
    assert.equal(buyerCountry, 'CA');
    assert.equal(effectiveDestCountry, '');
  });
});

describe('D-36 one bill, two lines, two use-tax rates', () => {
  test('Tennessee use tax applies at 7% and at the 4% grocery rate; the line facts and the label conflict are kept once', () => {
    const entries = evaluateWorkspaceRuleOutcomes({
      startDate: '2026-06-01',
      endDate: '2026-06-30',
      profiles: { books: { name: 'Nashville Store', place: { country: 'US', state: 'TN' } } },
      // two label dimensions that disagree on a single-valued fact: neither is nearer, so it is a conflict
      extraFacts: { labels: { 'entity:a': [{ attribute: 'legalForm', value: 'llc' }], 'location:b': [{ attribute: 'legalForm', value: 'corp' }] } },
      dimensionOrder: ['entity', 'location'],
      items: [
        { id: 'it-desk', name: 'Office desk', productTaxCategory: 'general' },
        { id: 'it-bread', name: 'Bread', productTaxCategory: 'groceries' },
      ],
      bills: [{
        id: 'b1', number: 'B-TN-1', status: 'approved', date: '2026-06-10', amountCents: 20_000, taxAmountCents: 0,
        metadata: { supplyKind: 'goods' },
        splits: [
          { itemId: 'it-desk', supplyKind: 'goods', paymentType: 'goods', dimensions: { entity: 'a', location: 'b' } },
          { itemId: 'it-bread', supplyKind: 'goods', paymentType: 'goods', dimensions: { entity: 'a', location: 'b' } },
        ],
      }],
    });
    // the books and each label are entries of their own; the bill comes after them
    assert.deepEqual(entries.map(e => e.id), ['entity:books', 'entity:entity:a', 'entity:location:b', 'bill:b1']);
    const bill = entries[3];
    const useTax = bill.items.filter(i => i.bucket === 'applied' && i.rule.effect.kind === 'use-tax');
    // one rule, two lines: listed once, with both rates it took
    assert.equal(useTax.length, 1);
    assert.equal(useTax[0].effectSummary, 'Use tax (7%); Use tax (4%)');
    assert.deepEqual(bill.composed.facts.supplyKind?.values, ['goods']);
    assert.deepEqual(bill.composed.facts.paymentType?.values, ['goods']);
    assert.deepEqual(bill.composed.facts.productCategory?.values, ['general', 'groceries']);
    assert.deepEqual(bill.composed.facts.taxCollectedBySeller?.values, ['no']);
    // the same conflict on both lines is reported once, with each candidate once
    assert.deepEqual(bill.composed.conflicts, [{ attribute: 'legalForm', candidates: [{ value: 'llc', from: 'entity:a' }, { value: 'corp', from: 'location:b' }] }]);
  });
});
