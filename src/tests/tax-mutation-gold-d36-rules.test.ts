/**
 * D-36 step 3: the rules engine's facts and rules (src/lib/rules/facts.ts, rules.ts), case by case for the
 * mutants Stryker left alive: when a fact is in force, which evidence makes it verified, the nearest label
 * winning within one dimension, the books never counting as a conflict, the exact "because" trail, and which
 * rule is named when several override one. Every expected answer is written out by hand. Tests only.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { composeFacts, isVerified, SET_ATTRIBUTES, type Fact, type FactSources } from '../lib/rules/facts';
import { evaluateRules, type Condition, type Rule } from '../lib/rules/rules';

const checked = { kind: 'registration' as const, ref: 'REG-1', verifiedBy: 'ana', verifiedAt: '2026-01-05' };
const ids = (list: Array<{ rule: Rule }>) => list.map(entry => entry.rule.id);

describe('D-36 facts', () => {
  test('activity, registration and product category are the set attributes; nothing else is', () => {
    assert.deepEqual([...SET_ATTRIBUTES].sort(), ['activity', 'productCategory', 'registration']);
    const sources: FactSources = { labels: {
      'entity:a': [{ attribute: 'registration', value: 'us-tx' }, { attribute: 'productCategory', value: 'groceries' }],
      'location:b': [{ attribute: 'registration', value: 'us-ny' }, { attribute: 'productCategory', value: 'clothing' }],
    } };
    const { facts, conflicts } = composeFacts(sources, { entity: 'a', location: 'b' }, ['entity', 'location'], '2026-03-01');
    assert.deepEqual(facts.registration, { attribute: 'registration', values: ['us-tx', 'us-ny'], from: ['entity:a', 'location:b'], verified: false });
    assert.deepEqual(facts.productCategory, { attribute: 'productCategory', values: ['groceries', 'clothing'], from: ['entity:a', 'location:b'], verified: false });
    assert.deepEqual(conflicts, []);
  });

  test('declared evidence is never verified, even with a name and a date on it', () => {
    assert.equal(isVerified({ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared', verifiedBy: 'ana', verifiedAt: '2026-01-05' } }), false);
    assert.equal(isVerified({ attribute: 'legalForm', value: 'llc', evidence: checked }), true);
    assert.equal(isVerified({ attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', verifiedBy: 'ana' } }), false);
  });

  test('a fact is in force from its first day through its last day, and not a day outside', () => {
    const fact: Fact = { attribute: 'legalForm', value: 'llc', validFrom: '2026-01-01', validTo: '2026-06-30' };
    const on = (date: string) => composeFacts({ books: [fact] }, {}, [], date).facts.legalForm?.values;
    assert.equal(on('2025-12-31'), undefined);
    assert.deepEqual(on('2026-01-01'), ['llc']);
    assert.deepEqual(on('2026-06-30'), ['llc']);
    assert.equal(on('2026-07-01'), undefined);
    // a label's fact obeys the same dates as the books'
    const label = (date: string) => composeFacts({ labels: { 'entity:a': [fact] } }, { entity: 'a' }, ['entity'], date).facts.legalForm?.values;
    assert.deepEqual(label('2026-06-30'), ['llc']);
    assert.equal(label('2026-07-01'), undefined);
    // open-ended on either side
    assert.deepEqual(composeFacts({ books: [{ attribute: 'country', value: 'US', validTo: '2026-06-30' }] }, {}, [], '1990-01-01').facts.country?.values, ['US']);
    assert.deepEqual(composeFacts({ books: [{ attribute: 'country', value: 'US', validFrom: '2026-01-01' }] }, {}, [], '2099-01-01').facts.country?.values, ['US']);
  });

  test('no sources, no labels and no dimensions give no facts, never a crash', () => {
    assert.deepEqual(composeFacts(null, null, ['entity'], '2026-03-01'), { facts: {}, conflicts: [] });
    assert.deepEqual(composeFacts(undefined, { entity: 'a' }, ['entity'], '2026-03-01'), { facts: {}, conflicts: [] });
    assert.deepEqual(composeFacts({ labels: {} }, null, ['entity'], '2026-03-01'), { facts: {}, conflicts: [] });
    // the books alone, with no labels at all
    assert.deepEqual(composeFacts({ books: [{ attribute: 'country', value: 'IL' }] }, null, [], '2026-03-01'), {
      facts: { country: { attribute: 'country', values: ['IL'], from: ['books'], verified: false } },
      conflicts: [],
    });
    // labels only, no books: exactly the label's fact
    assert.deepEqual(composeFacts({ labels: { 'entity:a': [{ attribute: 'country', value: 'IL' }] } }, { entity: 'a' }, ['entity'], '2026-03-01'), {
      facts: { country: { attribute: 'country', values: ['IL'], from: ['entity:a'], verified: false } },
      conflicts: [],
    });
  });

  test('within one dimension the nearest value wins, and its parent is not a second opinion', () => {
    const sources: FactSources = { labels: {
      'location:us/texas/austin': [{ attribute: 'city', value: 'austin' }],
      'location:us/texas': [{ attribute: 'state', value: 'TX' }, { attribute: 'city', value: 'houston' }],
    } };
    const { facts, conflicts } = composeFacts(sources, { location: 'us/texas/austin' }, ['location'], '2026-03-01');
    assert.deepEqual(facts.city, { attribute: 'city', values: ['austin'], from: ['location:us/texas/austin'], verified: false });
    assert.deepEqual(facts.state, { attribute: 'state', values: ['TX'], from: ['location:us/texas'], verified: false });
    assert.deepEqual(conflicts, []);
  });

  test('what the books say never conflicts with a label: the label is used and nothing is reported', () => {
    const sources: FactSources = { books: [{ attribute: 'legalForm', value: 'corporation' }], labels: { 'entity:a': [{ attribute: 'legalForm', value: 'llc' }] } };
    const { facts, conflicts } = composeFacts(sources, { entity: 'a' }, ['entity'], '2026-03-01');
    assert.deepEqual(facts.legalForm?.values, ['llc']);
    assert.deepEqual(facts.legalForm?.from, ['entity:a']);
    assert.deepEqual(conflicts, []);
  });

  test('two dimensions saying the same thing is agreement, not a conflict; saying different things is one', () => {
    const same: FactSources = { labels: { 'entity:a': [{ attribute: 'legalForm', value: 'llc' }], 'location:b': [{ attribute: 'legalForm', value: 'llc' }] } };
    assert.deepEqual(composeFacts(same, { entity: 'a', location: 'b' }, ['entity', 'location'], '2026-03-01').conflicts, []);
    const differ: FactSources = { labels: { 'entity:a': [{ attribute: 'legalForm', value: 'llc' }], 'location:b': [{ attribute: 'legalForm', value: 'corporation' }] } };
    const out = composeFacts(differ, { entity: 'a', location: 'b' }, ['entity', 'location'], '2026-03-01');
    assert.deepEqual(out.conflicts, [{ attribute: 'legalForm', candidates: [{ value: 'llc', from: 'entity:a' }, { value: 'corporation', from: 'location:b' }] }]);
    assert.deepEqual(out.facts.legalForm?.values, ['llc']);
  });

  test('a set is verified only when every value has checked evidence somewhere', () => {
    const half: FactSources = { books: [{ attribute: 'registration', value: 'us-tx', evidence: checked }, { attribute: 'registration', value: 'us-ny' }] };
    assert.equal(composeFacts(half, {}, [], '2026-03-01').facts.registration?.verified, false);
    // the same value declared on a label and checked on the books: verified
    const both: FactSources = { books: [{ attribute: 'registration', value: 'us-tx', evidence: checked }], labels: { 'entity:a': [{ attribute: 'registration', value: 'us-tx' }] } };
    assert.deepEqual(composeFacts(both, { entity: 'a' }, ['entity'], '2026-03-01').facts.registration, {
      attribute: 'registration', values: ['us-tx'], from: ['entity:a'], verified: true,
    });
  });
});

const rule = (id: string, extra: Partial<Rule<string>> = {}): Rule<string> => ({
  id, name: id, scope: 'line', when: [], combine: 'accumulate', effect: id, validFrom: '2020-01-01',
  source: { authority: 'test', url: 'https://example.test' }, status: 'calculation', ...extra,
});
const facts = (values: Partial<Record<string, string[]>>, verified: string[] = []) => ({
  facts: Object.fromEntries(Object.entries(values).map(([attribute, list]) => [attribute, { attribute, values: list, from: ['books'], verified: verified.includes(attribute) }])),
  conflicts: [],
}) as Parameters<typeof evaluateRules>[1];
const run = (rules: Rule<string>[], composed = facts({})) => evaluateRules(rules, composed, { date: '2026-03-01', scope: 'line' });
const holdsFor = (when: Condition, composed: Parameters<typeof evaluateRules>[1]) => run([rule('r', { when: [when] })], composed).applied.length === 1;

describe('D-36 rules', () => {
  test('exists, missing, in and notIn read a fact that is not stated as no values', () => {
    const none = facts({});
    assert.equal(holdsFor({ attribute: 'state', op: 'exists' }, none), false);
    assert.equal(holdsFor({ attribute: 'state', op: 'missing' }, none), true);
    assert.equal(holdsFor({ attribute: 'state', op: 'notIn', values: ['TX'] }, none), false);
    assert.equal(holdsFor({ attribute: 'state', op: 'in', values: ['TX'] }, none), false);
    const tx = facts({ state: ['TX'] });
    assert.equal(holdsFor({ attribute: 'state', op: 'exists' }, tx), true);
    assert.equal(holdsFor({ attribute: 'state', op: 'missing' }, tx), false);
    // stated with an empty list is the same as not stated
    const empty = facts({ state: [] });
    assert.equal(holdsFor({ attribute: 'state', op: 'exists' }, empty), false);
    assert.equal(holdsFor({ attribute: 'state', op: 'missing' }, empty), true);
  });

  test('notIn fails when any one of several values is listed', () => {
    const two = facts({ registration: ['us-tx', 'us-ny'] });
    assert.equal(holdsFor({ attribute: 'registration', op: 'notIn', values: ['us-tx'] }, two), false);
    assert.equal(holdsFor({ attribute: 'registration', op: 'notIn', values: ['us-ca'] }, two), true);
    assert.equal(holdsFor({ attribute: 'registration', op: 'in', values: ['us-ny'] }, two), true);
  });

  test('the because trail spells out each condition', () => {
    const out = run([rule('r', { when: [
      { attribute: 'legalForm', op: 'in', values: ['llc', 'corporation'] },
      { attribute: 'country', op: 'exists' },
    ] })], facts({ legalForm: ['llc'], country: ['US'] }));
    assert.deepEqual(out.applied[0].because, ['legalForm in llc|corporation', 'country exists']);
  });

  test('a rule needing a verified fact that is not stated at all is blocked, naming it', () => {
    const out = run([rule('r', { requiresVerified: ['exemptStatus'] })], facts({ country: ['US'] }));
    assert.deepEqual(out.blocked.map(b => [b.rule.id, b.unverified]), [['r', ['exemptStatus']]]);
    assert.deepEqual(out.applied, []);
  });

  test('two exclusions of the same rule: the first one listed is named', () => {
    const out = run([rule('x-b', { combine: 'exclude', targets: ['base'] }), rule('x-a', { combine: 'exclude', targets: ['base'] }), rule('base')]);
    assert.deepEqual(out.displaced.map(d => [d.rule.id, d.by]), [['base', 'x-b']]);
  });

  test('an accumulating rule with targets replaces nothing', () => {
    const out = run([rule('city', { combine: 'accumulate', targets: ['state'] }), rule('state')]);
    assert.deepEqual(ids(out.applied), ['city', 'state']);
    assert.deepEqual(out.displaced, []);
  });

  test('of two standing overrides the first by id is named, whatever the listing order', () => {
    const out = run([rule('b-over', { combine: 'override', targets: ['base'] }), rule('a-over', { combine: 'override', targets: ['base'] }), rule('base')]);
    assert.deepEqual(out.displaced.map(d => [d.rule.id, d.by]), [['base', 'a-over']]);
    assert.deepEqual(ids(out.applied), ['b-over', 'a-over']);
  });

  test('a rule whose only override is itself replaced stands, and the one that replaced it is named', () => {
    // top replaces mid, so mid cannot replace base: base stands
    const chain = run([rule('base'), rule('mid', { combine: 'override', targets: ['base'] }), rule('top', { combine: 'override', targets: ['mid'] })]);
    assert.deepEqual(ids(chain.applied), ['base', 'top']);
    assert.deepEqual(chain.displaced.map(d => [d.rule.id, d.by]), [['mid', 'top']]);
    // base has two overrides: a-over is replaced by a-top, z-over stands, so z-over is named although a-over sorts first
    const named = run([
      rule('base'),
      rule('a-over', { combine: 'override', targets: ['base'] }),
      rule('z-over', { combine: 'override', targets: ['base'] }),
      rule('a-top', { combine: 'override', targets: ['a-over'] }),
    ]);
    assert.deepEqual(named.displaced.map(d => [d.rule.id, d.by]), [['base', 'z-over'], ['a-over', 'a-top']]);
    assert.deepEqual(ids(named.applied), ['z-over', 'a-top']);
  });

  test('a loop of overrides names the other rules in it by id, leaving out any that were replaced', () => {
    // base, z-loop and b-loop override each other; d-over also overrides base but e-top replaces it
    const out = run([
      rule('base', { combine: 'override', targets: ['z-loop', 'b-loop'] }),
      rule('z-loop', { combine: 'override', targets: ['base'] }),
      rule('b-loop', { combine: 'override', targets: ['base'] }),
      rule('d-over', { combine: 'override', targets: ['base'] }),
      rule('e-top', { combine: 'override', targets: ['d-over'] }),
    ]);
    const base = out.undecided.find(u => u.rule.id === 'base');
    assert.deepEqual(base?.cycle, ['b-loop', 'z-loop']);
    assert.deepEqual(out.displaced.map(d => [d.rule.id, d.by]), [['d-over', 'e-top']]);
    assert.deepEqual(ids(out.applied), ['e-top']);
  });
});
