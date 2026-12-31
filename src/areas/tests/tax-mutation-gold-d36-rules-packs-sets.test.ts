/**
 * D-36 (rules-packs): what the whole set of packs checks about itself (a pack with no id or name, a rule the
 * linter refuses, a duplicate id, a target no pack defines, two rules of one pack answering the same facts with two
 * rates at once) fed packs that are wrong on purpose, and the local-rate pack fed reviewed rows of every kind. The
 * shipped packs are clean, so these are the only places the refusals are seen.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { taxRulePackProblems } from '../lib/rules/packs/index';
import { localRateKey, usLocalRatePack } from '../lib/rules/packs/usLocalRatePack';
import { marketplaceChannelPack, marketplaceRuleId } from '../lib/rules/packs/marketplacePack';
import { overlappingStateSalesRuleIds, productTaxabilityPack, stateSalesRuleIds } from '../lib/rules/packs/productTaxabilityPack';
import { percentInWords, rateRule, slug, where, type TaxRulePack } from '../lib/rules/packs/shared';
import { canadaVatPack } from '../lib/rules/packs/canadaVatPack';
import type { Rule } from '../lib/rules/rules';
import type { TaxEffect } from '../lib/rules/packs/shared';
import type { StateLocalRateRow } from '../areas/tax/domain/tax/stateLocalRateImporters';

const SOURCE = { authority: 'Test authority', url: 'https://example.gov/a' };
/** A rate rule the linter accepts: 5% of the same tax on the US, from 1 January 2026. */
const rule = (id: string, over: Partial<Rule<TaxEffect>> = {}): Rule<TaxEffect> => ({
  ...rateRule({ id, name: `${id} 5%`, when: [where('country', ['US'])], effect: { kind: 'rate', level: 'country', name: 'Test tax', rate: 0.05 }, validFrom: '2026-01-01', source: SOURCE }),
  ...over,
});
const pack = (id: string, rules: Array<Rule<TaxEffect>>, name = `Pack ${id}`): TaxRulePack => ({ id, name, rules, unmapped: [] });
const rate = (value: number) => ({ effect: { kind: 'rate' as const, level: 'country' as const, name: 'Test tax', rate: value } });

test('D-36 rules-packs: a clean set says nothing; a pack with no id or no name, and a refused rule, are named', () => {
  assert.deepEqual(taxRulePackProblems([pack('p', [rule('a')])]), []);
  assert.deepEqual(taxRulePackProblems([pack('', [], 'Named')]), [{ pack: '', problem: 'the pack needs an id and a name' }]);
  assert.deepEqual(taxRulePackProblems([pack('p', [], '')]), [{ pack: 'p', problem: 'the pack needs an id and a name' }]);
  // the linter's own words, with the rule when the linter names one and without it when it cannot (a numeric id)
  assert.deepEqual(taxRulePackProblems([pack('p', [rule('a', { name: '' })])]), [{ pack: 'p', rule: 'a', problem: 'the rule needs a name' }]);
  assert.deepEqual(taxRulePackProblems([pack('p', [rule('a', { id: 5 as never })])]), [{ pack: 'p', problem: 'the rule needs an id' }]);
});

test('D-36 rules-packs: a duplicate id across packs and a target no pack defines are named; a target in another pack is fine', () => {
  assert.deepEqual(taxRulePackProblems([pack('p', [rule('a')]), pack('q', [rule('a', rate(0.07))])]), [{ pack: 'q', rule: 'a', problem: 'duplicate rule id' }]);
  assert.deepEqual(taxRulePackProblems([
    pack('p', [rule('a')]),
    pack('q', [rule('b', { combine: 'override', targets: ['a', 'nope', 'b'] })]),
  ]), [{ pack: 'q', rule: 'b', problem: 'targets nope, which no pack defines' }]);
});

test('D-36 rules-packs: two accumulating rates of one tax on the same facts at once are a conflict, both ways', () => {
  const both = (a: Rule<TaxEffect>, b: Rule<TaxEffect>) => taxRulePackProblems([pack('p', [a, b])]).filter(p => /overlaps/.test(p.problem));
  const conflict = [
    { pack: 'p', rule: 'a', problem: 'overlaps b with a different rate' },
    { pack: 'p', rule: 'b', problem: 'overlaps a with a different rate' },
  ];
  assert.deepEqual(both(rule('a'), rule('b', rate(0.07))), conflict);
  // the same rate twice is not a conflict
  assert.deepEqual(both(rule('a'), rule('b')), []);
  // the last day of one is the first day of the other: both apply that day
  assert.deepEqual(both(rule('a', { validTo: '2026-06-30' }), rule('b', { ...rate(0.07), validFrom: '2026-06-30' })), conflict);
  assert.deepEqual(both(rule('a', { validTo: '2026-06-29' }), rule('b', { ...rate(0.07), validFrom: '2026-06-30' })), []);
  assert.deepEqual(both(rule('a', { validFrom: '2026-07-01' }), rule('b', { ...rate(0.07), validTo: '2026-06-30' })), []);
  assert.deepEqual(both(rule('a', { validFrom: '2026-06-30' }), rule('b', { ...rate(0.07), validTo: '2026-06-30' })), conflict);
  // an override replaces, so it never conflicts; nor does another tax, another scope, other facts or another kind
  assert.deepEqual(both(rule('a'), rule('b', { ...rate(0.07), combine: 'override' })), []);
  assert.deepEqual(both(rule('a', { combine: 'override' }), rule('b', rate(0.07))), []);
  assert.deepEqual(both(rule('a'), rule('b', { effect: { kind: 'rate', level: 'country', name: 'Other tax', rate: 0.07 } })), []);
  assert.deepEqual(both(rule('a'), rule('b', { ...rate(0.07), scope: 'document' })), []);
  assert.deepEqual(both(rule('a'), rule('b', { ...rate(0.07), when: [where('country', ['CA'])] })), []);
  assert.deepEqual(both(rule('a'), rule('b', { ...rate(0.07), when: [where('country', ['US']), where('state', ['NY'])] })), []);
  // the facts are compared value by value and condition by condition, not as one run-together string
  assert.deepEqual(both(rule('a', { when: [where('state', ['N', 'Y'])] }), rule('b', { ...rate(0.07), when: [where('state', ['NY'])] })), []);
  assert.deepEqual(both(rule('a', { when: [where('state', ['N', 'Y'])] }), rule('b', { ...rate(0.07), when: [where('state', ['N', 'Y'])] })), [
    { pack: 'p', rule: 'a', problem: 'overlaps b with a different rate' },
    { pack: 'p', rule: 'b', problem: 'overlaps a with a different rate' },
  ]);
  assert.deepEqual(both(rule('a', { when: [where('state', ['N']), where('city', ['Y'])] }), rule('b', { ...rate(0.07), when: [where('state', ['Ncity:Y'])] })), []);
  const nexus = { kind: 'nexus', name: 'Test tax' } as unknown as TaxEffect;
  assert.deepEqual(both(rule('a', { effect: nexus }), rule('b', { effect: { ...nexus } })), []);
  // only rules of one pack are compared
  assert.deepEqual(taxRulePackProblems([pack('p', [rule('a')]), pack('q', [rule('b', rate(0.07))])]), []);
});

test('D-36 rules-packs: slug keeps letters and digits, lower-cased, one dash between, none at the ends', () => {
  assert.equal(slug('  New York, NY!! '), 'new-york-ny');
  assert.equal(slug('--2026-01-01--'), '2026-01-01');
  assert.equal(slug('A__b'), 'a-b');
});

const row = (over: Partial<StateLocalRateRow> = {}): StateLocalRateRow => ({
  state: 'TX', jurisdiction: 'Austin', rate: 0.01, validFrom: '2026-01-01', validTo: null,
  source: 'https://comptroller.texas.gov/taxes/sales/', basis: 'component', sourceRow: 7, ...over,
});

test('D-36 rules-packs: a local row is keyed only by its own wording', () => {
  const key = (over: Partial<StateLocalRateRow>) => localRateKey(row(over));
  // Texas and Colorado: the name says district, county (Co, County, Parish) or city
  assert.deepEqual(key({ jurisdiction: 'Houston MTA' }), { key: { attribute: 'district', value: 'houston-mta' } });
  assert.deepEqual(key({ jurisdiction: '\u200fTaylor Co.' }), { key: { attribute: 'county', value: 'taylor' } });
  assert.deepEqual(key({ jurisdiction: 'Mt.Pleasant Co' }), { key: { attribute: 'county', value: 'mt-pleasant' } });
  assert.deepEqual(key({ jurisdiction: 'Fort Bend County' }), { key: { attribute: 'county', value: 'fort-bend' } });
  assert.deepEqual(key({ jurisdiction: 'Orleans Parish' }), { key: { attribute: 'county', value: 'orleans' } });
  assert.deepEqual(key({ jurisdiction: 'Round Rock' }), { key: { attribute: 'city', value: 'round-rock' } });
  assert.deepEqual(key({ jurisdiction: '' }), { reason: 'the row has no jurisdiction name to key by' });
  assert.deepEqual(key({ jurisdiction: '   ' }), { reason: 'the row has no jurisdiction name to key by' });
  // California: the Type column decides
  assert.deepEqual(key({ state: 'CA', jurisdiction: 'Fresno', code: 'City' }), { key: { attribute: 'city', value: 'fresno' } });
  assert.deepEqual(key({ state: 'CA', jurisdiction: 'Alameda County', code: 'County' }), { key: { attribute: 'county', value: 'alameda' } });
  assert.deepEqual(key({ state: 'CA', jurisdiction: 'Fresno TD', code: 'Special District' }), { key: { attribute: 'district', value: 'fresno-td' } });
  assert.deepEqual(key({ state: 'CA', jurisdiction: ' Alpine ', code: ' ' }), { reason: 'the California row "Alpine" does not say whether it is a city, county or district (Type: blank)' });
  assert.deepEqual(key({ state: 'CA', jurisdiction: 'Alpine', code: 'Unincorporated' }), { reason: 'the California row "Alpine" does not say whether it is a city, county or district (Type: Unincorporated)' });
  // Washington: the location code is the key
  assert.deepEqual(key({ state: 'WA', jurisdiction: 'Seattle', code: ' 1726 ' }), { key: { attribute: 'district', value: '1726' } });
  assert.deepEqual(key({ state: 'WA', jurisdiction: 'Seattle', code: '  ', zip: '98101' }), { reason: 'the Washington row for ZIP 98101 has no location code to key the district by' });
  assert.deepEqual(key({ state: 'WA', jurisdiction: 'Seattle' }), { reason: 'the Washington row for ZIP ? has no location code to key the district by' });
  // New York: a county unless the name says city
  assert.deepEqual(key({ state: 'NY', jurisdiction: 'New York City' }), { key: { attribute: 'city', value: 'new-york-city' } });
  assert.deepEqual(key({ state: 'NY', jurisdiction: 'Albany County' }), { key: { attribute: 'county', value: 'albany' } });
});

test('D-36 rules-packs: a component row adds to the state rate; a row with no key is listed with its reason', () => {
  const result = usLocalRatePack([row(), row({ jurisdiction: '', sourceRow: 9 }), row({ state: 'CA', jurisdiction: 'Alpine', sourceRow: 4 })]);
  assert.equal(result.id, 'us-local-rates');
  assert.equal(result.name, 'US county, city and district rates (reviewed import rows)');
  assert.deepEqual(result.rules, [{
    id: 'us-local-tx-austin-2026-01-01',
    name: 'Austin component local sales tax 1%',
    scope: 'line',
    when: [where('country', ['US']), where('state', ['TX']), where('city', ['austin'])],
    combine: 'accumulate',
    effect: { kind: 'rate', level: 'city', name: 'Austin local sales tax', rate: 0.01, basis: 'component', jurisdictionLabel: 'Austin', sourceRow: 7 },
    validFrom: '2026-01-01',
    source: { authority: 'TX local rate publication', url: 'https://comptroller.texas.gov/taxes/sales/', retrieved: '2026-01-01' },
    status: 'calculation',
  }]);
  assert.deepEqual(result.unmapped, [
    { row: 'TX row 9 (blank)', reason: 'the row has no jurisdiction name to key by' },
    { row: 'CA row 4 (Alpine)', reason: 'the California row "Alpine" does not say whether it is a city, county or district (Type: blank)' },
  ]);
  // the percentage in the name: 8.25%, 10%, 10.5%, 0.125%
  const names = usLocalRatePack([0.0825, 0.1, 0.105, 0.00125].map((r, i) => row({ jurisdiction: `Place ${i}`, rate: r }))).rules.map(r => r.name);
  assert.deepEqual(names, ['Place 0 component local sales tax 8.25%', 'Place 1 component local sales tax 10%', 'Place 2 component local sales tax 10.5%', 'Place 3 component local sales tax 0.125%']);
});

test('D-36 rules-packs: a combined row replaces the state rule and the same place\'s components it overlaps, nothing else', () => {
  const rows = [
    row({ jurisdiction: 'Dallas', sourceRow: 2, validTo: '2025-12-31', validFrom: '2025-01-01' }),
    row({ jurisdiction: 'Dallas', sourceRow: 3, validFrom: '2025-06-01', validTo: '2026-01-01' }),
    row({ jurisdiction: 'Dallas', sourceRow: 4, validFrom: '2026-04-01' }),
    row({ jurisdiction: 'Dallas', sourceRow: 5, validFrom: '2026-04-02' }),
    row({ jurisdiction: 'Plano', sourceRow: 6 }),
    row({ state: 'CO', jurisdiction: 'Dallas', sourceRow: 7 }),
    row({ jurisdiction: 'Dallas', basis: 'combined', rate: 0.0825, sourceRow: 8, validFrom: '2026-01-01', validTo: '2026-04-01', code: '2057', zip: '75201', zip4Low: '0000', zip4High: '9999', edition: '2026Q1' }),
  ];
  const combined = usLocalRatePack(rows).rules.at(-1)!;
  assert.deepEqual(combined, {
    id: 'us-local-tx-dallas-2026-01-01',
    name: 'Dallas combined local sales tax 8.25%',
    scope: 'line',
    when: [where('country', ['US']), where('state', ['TX']), where('city', ['dallas'])],
    combine: 'override',
    // the state's own rule, the component that ends on the combined row's first day and the one that starts on its last
    targets: ['us-sales-tx-2000-01-01', 'us-local-tx-dallas-2025-06-01', 'us-local-tx-dallas-2026-04-01'],
    effect: {
      kind: 'rate', level: 'city', name: 'Dallas local sales tax', rate: 0.0825, basis: 'combined', jurisdictionLabel: 'Dallas', sourceRow: 8,
      locationCode: '2057', zipRange: { zip: '75201', zip4Low: '0000', zip4High: '9999' }, edition: '2026Q1',
    },
    validFrom: '2026-01-01',
    validTo: '2026-04-01',
    source: { authority: 'TX local rate publication', url: 'https://comptroller.texas.gov/taxes/sales/', retrieved: '2026-01-01' },
    status: 'calculation',
  });
  // open-ended, it also replaces every later component of the place
  const open = usLocalRatePack([...rows.slice(0, 6), { ...rows[6], validTo: null }]).rules.at(-1)!;
  assert.deepEqual(open.targets, ['us-sales-tx-2000-01-01', 'us-local-tx-dallas-2025-06-01', 'us-local-tx-dallas-2026-04-01', 'us-local-tx-dallas-2026-04-02']);
  assert.equal(open.validTo, undefined);
  // a ZIP range needs the ZIP and both ends
  const zipRange = (over: Partial<StateLocalRateRow>) => (usLocalRatePack([row(over)]).rules[0].effect as { zipRange?: unknown }).zipRange;
  assert.equal(zipRange({ zip: '75201', zip4Low: '0000' }), undefined);
  assert.equal(zipRange({ zip: '75201', zip4High: '9999' }), undefined);
  assert.equal(zipRange({ zip4Low: '0000', zip4High: '9999' }), undefined);
  assert.deepEqual(zipRange({ zip: '75201', zip4Low: '', zip4High: '' }), { zip: '75201', zip4Low: '', zip4High: '' });
  // a combined row that ends the day before the state's rule starts replaces no state rule; ending on its first day does
  const ca = (validTo: string) => usLocalRatePack([row({ state: 'CA', jurisdiction: 'Fresno', code: 'City', basis: 'combined', validFrom: '2003-01-01', validTo })]).rules[0].targets;
  assert.deepEqual(ca('2004-06-30'), []);
  assert.deepEqual(ca('2004-07-01'), ['us-sales-ca-2004-07-01']);
});

test('D-36 rules-packs: a marketplace row that ends, or has no note, is written as it says; the rule id is found only inside its dates', () => {
  const rows = [
    { state: 'NM', stateName: 'New Mexico', validFrom: '2026-01-01', validTo: '2026-06-30', source: 'https://www.tax.newmexico.gov/', checked: '2026-10-12' },
    { state: 'NM', stateName: 'New Mexico', validFrom: '2026-07-01', source: 'https://www.tax.newmexico.gov/', checked: '2026-10-12', note: 'Local tax included' },
  ];
  const result = marketplaceChannelPack(rows, [{ state: 'OR', stateName: 'Oregon', reason: 'no state sales tax' }]);
  assert.deepEqual(result.rules[0], {
    id: 'us-marketplace-nm-2026-01-01',
    name: 'New Mexico: the marketplace collects, not the seller',
    scope: 'line',
    when: [where('country', ['US']), where('state', ['NM']), where('channel', ['marketplace'])],
    combine: 'exclude',
    // every New Mexico state rule, all dates
    targets: ['us-sales-nm-2020-01-01', 'us-sales-nm-2022-07-01', 'us-sales-nm-2023-07-01'],
    effect: { kind: 'marketplace', state: 'NM', stateName: 'New Mexico', assertedFrom: '2026-01-01', note: '' },
    validFrom: '2026-01-01',
    validTo: '2026-06-30',
    source: { authority: 'New Mexico Department of Revenue', url: 'https://www.tax.newmexico.gov/', retrieved: '2026-10-12' },
    status: 'calculation',
  });
  assert.equal(result.rules[1].validTo, undefined);
  assert.equal((result.rules[1].effect as { note: string }).note, 'Local tax included');
  assert.deepEqual(result.unmapped, [{ row: 'OR (Oregon)', reason: 'no state sales tax' }]);
  assert.equal(marketplaceRuleId('nm', '2025-12-31', rows), undefined);
  assert.equal(marketplaceRuleId('nm', '2026-01-01', rows), 'us-marketplace-nm-2026-01-01');
  assert.equal(marketplaceRuleId('NM', '2026-06-30', rows), 'us-marketplace-nm-2026-01-01');
  assert.equal(marketplaceRuleId('NM', '2026-07-01', rows), 'us-marketplace-nm-2026-07-01');
  assert.equal(marketplaceRuleId('NM', '2099-01-01', rows), 'us-marketplace-nm-2026-07-01');
  assert.equal(marketplaceRuleId('TX', '2026-07-01', rows), undefined);
});

test('D-36 rules-packs: the state rule an exemption switches off is the one in force that day, first and last days included', () => {
  // New Mexico: 2020-01-01 to 2022-06-30, 2022-07-01 to 2023-06-30, from 2023-07-01
  assert.deepEqual(stateSalesRuleIds('NM', '2019-12-31'), []);
  assert.deepEqual(stateSalesRuleIds('NM', '2020-01-01'), ['us-sales-nm-2020-01-01']);
  assert.deepEqual(stateSalesRuleIds('NM', '2022-06-30'), ['us-sales-nm-2020-01-01']);
  assert.deepEqual(stateSalesRuleIds('NM', '2022-07-01'), ['us-sales-nm-2022-07-01']);
  assert.deepEqual(stateSalesRuleIds('NM', '2030-01-01'), ['us-sales-nm-2023-07-01']);
  assert.deepEqual(stateSalesRuleIds('SD', '2023-06-30'), ['us-sales-sd-2017-01-01']);
  // a category row's whole validity: every state rule it touches, sharing a first or last day counts
  assert.deepEqual(overlappingStateSalesRuleIds('NM', '2022-06-30', '2022-07-01'), ['us-sales-nm-2020-01-01', 'us-sales-nm-2022-07-01']);
  assert.deepEqual(overlappingStateSalesRuleIds('NM', '2022-07-01', '2023-06-30'), ['us-sales-nm-2022-07-01']);
  assert.deepEqual(overlappingStateSalesRuleIds('NM', '2023-06-30'), ['us-sales-nm-2022-07-01', 'us-sales-nm-2023-07-01']);
  assert.deepEqual(overlappingStateSalesRuleIds('NM', '2019-01-01', '2020-01-01'), ['us-sales-nm-2020-01-01']);
  assert.deepEqual(overlappingStateSalesRuleIds('NM', '2019-01-01', '2019-12-31'), []);
});

test('D-36 rules-packs: a rate in a rule name has at most three decimals and no trailing zeros', () => {
  assert.deepEqual([0.05, 0.09975, 0.13, 0.1, 0.2, 0.095, 0.0625, 0.01, 0, 1].map(percentInWords), ['5%', '9.975%', '13%', '10%', '20%', '9.5%', '6.25%', '1%', '0%', '100%']);
  // the Canadian accumulating rules say so: a combine left empty would be no combine at all
  const qst = canadaVatPack().rules.find(r => r.id === 'ca-qc-qst-2013-01-01');
  assert.deepEqual([qst?.name, qst?.combine], ['Quebec QST 9.975%', 'accumulate']);
});

test('D-36 rules-packs: an exempt category row is 0% whatever rate it carries; a reduced row without a rate is 0%', () => {
  const row = { state: 'TX', category: 'groceries' as const, source: 'https://example.gov/tx', validFrom: '2026-01-01', checked: '2026-10-11' };
  const pack = productTaxabilityPack([
    { ...row, treatment: 'exempt', rate: 0.05 },
    { ...row, state: 'IL', treatment: 'reduced', rate: 0.01 },
    { ...row, state: 'UT', treatment: 'reduced' },
    { ...row, state: 'CA', treatment: 'taxable', rate: 0.05 },
    { ...row, state: 'NY', treatment: 'unclear' },
  ]);
  assert.deepEqual(pack.rules.map(r => [r.id, r.name, r.combine, r.effect.kind === 'rate' ? r.effect.rate : null]), [
    ['us-cat-tx-groceries-2026-01-01', 'TX groceries: exempt', 'exclude', 0],
    ['us-cat-il-groceries-2026-01-01', 'IL groceries: reduced 1%', 'override', 0.01],
    ['us-cat-ut-groceries-2026-01-01', 'UT groceries: reduced 0%', 'override', 0],
  ]);
  assert.deepEqual(pack.unmapped, [{ row: 'NY groceries', reason: 'the state’s answer is not established in this table; confirm before relying on it' }]);
});
