/**
 * D-36 (il-tax): the exempt-dealer (עוסק פטור) ceiling table checks itself — fed copies of the table broken on purpose,
 * since the shipped table is clean. Row 0 is 2017, row 2 is 2019.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { IL_OSEK_PATUR_CEILINGS, osekPaturCeilingProblems, type IlOsekPaturCeilingRow } from '../areas/tax/domain/tax/ilOsekPaturThresholds';

test('D-36 il-tax: the exempt-dealer ceiling table names each broken promise', () => {
  assert.deepEqual(osekPaturCeilingProblems(), []);
  const problems = (change: (rows: IlOsekPaturCeilingRow[]) => IlOsekPaturCeilingRow[]) =>
    osekPaturCeilingProblems(change(IL_OSEK_PATUR_CEILINGS.map(r => ({ ...r, source: { ...r.source } })))).map(p => [p.row, p.problem]);
  assert.deepEqual(problems(r => [...r.slice(0, 2), r[1], ...r.slice(2)]), [['2018', 'two rows for the same tax year'], ['2018', 'the year after 2018 is missing — a gap answers "unknown", so it must be a choice, not a typo'], ['2018', 'the rows are not in date order']], 'dup');
  assert.deepEqual(problems(r => r.filter(x => x.year !== 2020)), [['2021', 'the year after 2019 is missing — a gap answers "unknown", so it must be a choice, not a typo']], 'gap');
  assert.deepEqual(problems(r => { r[1] = { ...r[1], validFrom: r[0].validFrom }; return r; }), [['2018', 'the rows are not in date order'], ['2018', 'validFrom must be 1 January of the year']], 'order');
  assert.deepEqual(problems(r => { r[2].validFrom = '2019-01-02'; return r; }), [['2019', 'validFrom must be 1 January of the year']], 'from');
  assert.deepEqual(problems(r => { r[2].validTo = '2019-12-30'; return r; }), [['2019', 'validTo must be 31 December of the year']], 'to');
  assert.deepEqual(problems(r => { r[2].ceilingCents = 0; return r; }), [['2019', 'ceilingCents must be a positive whole number of agorot']], 'zero');
  assert.deepEqual(problems(r => { r[2].ceilingCents = 1.5; return r; }), [['2019', 'ceilingCents must be a positive whole number of agorot']], 'frac');
  assert.deepEqual(problems(r => { r[2].source.url = 'http://x'; return r; }), [['2019', 'the source must be one https address']], 'http');
  assert.deepEqual(problems(r => { r[2].source.url = 'https://x y'; return r; }), [['2019', 'the source must be one https address']], 'space');
  assert.deepEqual(problems(r => { r[2].source.authority = '  '; return r; }), [['2019', 'the source needs the authority that published it']], 'auth');
  assert.deepEqual(problems(r => { r[2].source.retrieved = 'x2026-01-01'; return r; }), [['2019', 'the source needs the day it was read']], 'ret1');
  assert.deepEqual(problems(r => { r[2].source.retrieved = '2026-01-01x'; return r; }), [['2019', 'the source needs the day it was read']], 'ret2');
  assert.deepEqual(problems(r => { r[2].note = ' '; return r; }), [['2019', 'the row must say what the figure covers']], 'note');
  assert.deepEqual(problems(r => { r[r.length - 1].validTo = `${r[r.length - 1].year}-12-31`; return r; }), [['2026', 'the newest year must stay open — the Authority sets each year']], 'closed');
});
