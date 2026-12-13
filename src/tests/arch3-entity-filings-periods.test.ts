/**
 * ARCH-3: period-aware, multi-dimension entity filings. Facts are evaluated on every date in the year when one
 * starts or ends (and the year end), so a status held for part of the year still owes its filing; and an entity
 * can be a combination of labels, whose facts are composed across those dimensions.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FactSources } from '../lib/rules/facts';
import { entityFilings, entitySelection, factChangeDates } from '../lib/tax/entityFilings';

describe('ARCH-3: entity filings per period and across dimensions', () => {
  test('a partnership that became a C corporation on 1 July owes both returns for the year, each with its dates', () => {
    const sources: FactSources = { labels: { 'world:co': [
      { attribute: 'country', value: 'US' },
      { attribute: 'taxTreatment', value: 'partnership', validTo: '2026-06-30' },
      { attribute: 'taxTreatment', value: 'c_corporation', validFrom: '2026-07-01' },
    ] } };
    const [, co] = entityFilings(sources, ['world:co'], 2026);
    const byForm = Object.fromEntries(co.due.map(d => [d.form, d.dates]));
    assert.deepEqual(Object.keys(byForm).sort(), ['Form 1065', 'Form 1120']);
    assert.deepEqual(byForm['Form 1065'], ['2026-01-01', '2026-06-30']);
    assert.deepEqual(byForm['Form 1120'], ['2026-07-01', '2026-12-31']);
  });

  test('a filing before a mid-year change is not hidden by the year-end facts', () => {
    const sources: FactSources = { books: [
      { attribute: 'country', value: 'US' },
      { attribute: 'taxTreatment', value: 'c_corporation' },
      { attribute: 'taxTreatment', value: 'partnership', validFrom: '2026-06-01' },
    ] };
    const [books] = entityFilings(sources, [], 2026);
    assert.ok(books.due.some(d => d.form === 'Form 1120' && d.dates.includes('2026-01-01')));
    assert.deepEqual(factChangeDates({ books: [{ attribute: 'country', value: 'IL', validTo: '2026-05-31' }] }, 2026),
      ['2026-01-01', '2026-05-31', '2026-06-01', '2026-12-31']);
  });

  test('a status that ended before the year starts owes nothing that year', () => {
    const sources: FactSources = { labels: { 'world:co': [
      { attribute: 'country', value: 'US' },
      { attribute: 'taxTreatment', value: 'partnership', validTo: '2025-12-31' },
    ] } };
    const [, co] = entityFilings(sources, ['world:co'], 2026);
    assert.deepEqual(co.due, []);
  });

  test('an entity made of two labels takes its facts from both dimensions', () => {
    const sources: FactSources = { labels: {
      'world:us': [{ attribute: 'country', value: 'US' }],
      'entity:llc': [{ attribute: 'taxTreatment', value: 'partnership' }],
    } };
    const [, single, combined] = entityFilings(sources, ['entity:llc', 'world:us+entity:llc'], 2026);
    assert.deepEqual(single.due, [], 'the LLC alone has no country, so no US return applies');
    assert.deepEqual(combined.due.map(d => d.form), ['Form 1065']);
    assert.equal(combined.entity, 'world:us+entity:llc');
  });

  test('entitySelection and factChangeDates', () => {
    assert.deepEqual(entitySelection('books'), { dimensions: {}, order: [] });
    assert.deepEqual(entitySelection('world:us+entity:llc/east'), { dimensions: { world: 'us', entity: 'llc/east' }, order: ['world', 'entity'] });
    assert.deepEqual(factChangeDates({ books: [{ attribute: 'country', value: 'IL', validFrom: '2026-03-05', validTo: '2027-01-01' }] }, 2026), ['2026-01-01', '2026-03-05', '2026-12-31']);
  });
});
