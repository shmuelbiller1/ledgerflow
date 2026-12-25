/**
 * HARD-10: the one calculation of what a settlement takes (src/lib/openParts.ts). Whatever is taken, in any order and any
 * number of steps, the last one leaves nothing: no cent of the document, no cent in the books, under no label.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { baseOf, centsOf, takeParts, takeRecorded, partsToKeep, withBase, type OpenPart } from '../lib/openParts';
import { allServerFiles } from '../../scripts/source-sets.mjs';

const N = { location: 'North' }, S = { location: 'South' };
const at = (rate: number) => (cents: number) => Math.round(cents * rate);
const show = (parts: OpenPart[]) => parts.map(p => [p.dimensions?.location ?? '-', p.cents, p.base, ...(p.kept ? ['kept'] : [])]);

describe('what a settlement takes', () => {
  test('part of it is shared by what each label has open; the last of a label takes all the books hold for it', () => {
    // 100.00 and 50.00 at 0.9137: 91.37 and 45.69 (45.685)
    const open: OpenPart[] = [{ cents: 100_00, base: 91_37, dimensions: N }, { cents: 50_00, base: 45_69, dimensions: S }];
    const first = takeParts(open, 30_00, at(0.9137)(30_00));
    assert.deepEqual(show(first.taken), [['North', 20_00, 18_27], ['South', 10_00, 9_14]]);
    const last = takeParts(first.left, 120_00, at(0.9137)(120_00));
    assert.deepEqual(show(last.taken), [['North', 80_00, 73_10], ['South', 40_00, 36_55]]);
    assert.equal(baseOf(last.taken) - at(0.9137)(120_00), 1, 'the cent that converting in parts leaves is this settlement\'s rounding difference');
    assert.deepEqual(last.left, []);
  });

  test('a credit clears its own label first, and only then the others', () => {
    const open: OpenPart[] = [{ cents: 60, base: 60, dimensions: N }, { cents: 40, base: 40, dimensions: S }];
    assert.deepEqual(show(takeParts(open, 30, 30, [{ cents: 30, dimensions: N }]).taken), [['North', 30, 30]]);
    assert.deepEqual(show(takeParts(open, 70, 70, [{ cents: 70, dimensions: N }]).taken), [['North', 60, 60], ['South', 10, 10]]);
    // a label the document does not have: from what is open
    assert.deepEqual(show(takeParts(open, 50, 50, [{ cents: 50, dimensions: { location: 'West' } }]).taken), [['North', 30, 30], ['South', 20, 20]]);
  });

  test('what is kept back is settled last', () => {
    const open: OpenPart[] = [{ cents: 10, base: 10, kept: true, accountId: 'kept' }, { cents: 90, base: 90, accountId: 'ar' }];
    assert.deepEqual(show(takeParts(open, 80, 80).taken), [['-', 80, 80]]);
    assert.deepEqual(show(takeParts(open, 95, 95).taken), [['-', 5, 5, 'kept'], ['-', 90, 90]]);
  });

  test('tiny parts of a yen amount never take more than the books hold', () => {
    // ¥100 at 0.0061 is 0.61; each yen alone rounds up to a whole cent
    let open: OpenPart[] = [{ cents: 100, base: 61 }];
    const bases: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const step = takeParts(open, 1, 1);
      bases.push(baseOf(step.taken));
      open = step.left;
    }
    assert.equal(bases.reduce((a, b) => a + b, 0), 61);
    assert.ok(bases.every(b => b === 0 || b === 1));
    assert.deepEqual(open, []);
  });

  test('taking what a row recorded gives back the same rest, also when the labels were changed since', () => {
    const open: OpenPart[] = [{ cents: 100, base: 130, dimensions: N, accountId: 'ar' }, { cents: 50, base: 65, dimensions: S, accountId: 'ar' }];
    const { taken, left } = takeParts(open, 70, 91);
    assert.deepEqual(takeRecorded(open, taken), left);
    const moved: OpenPart[] = [{ cents: 150, base: 195, dimensions: { location: 'West' }, accountId: 'ar' }];
    assert.deepEqual(show(takeRecorded(moved, taken)), [['West', 80, 104]]);
  });

  test('a row keeps its parts only when its totals do not say it all', () => {
    assert.equal(partsToKeep([{ cents: 5, base: 5, accountId: 'ar' }]), undefined);
    assert.equal(partsToKeep([{ cents: 5, base: 5, dimensions: N }])?.length, 1);
    assert.deepEqual(show(withBase([{ cents: 2, base: 0, dimensions: N }, { cents: 1, base: 0, dimensions: S }], 10)), [['North', 7, 7], ['South', 3, 3]].map(([l, , b], i) => [l, [2, 1][i], b]));
  });

  test('any amounts in any order: the last one leaves nothing under any label', () => {
    let state = 11;
    const upTo = (most: number) => { state = (state * 48271) % 2147483647; return 1 + (state % most); };
    for (let play = 0; play < 400; play += 1) {
      const inBooks = at([1, 1.3, 0.9137, 0.0061, 3.7, 12.345][play % 6]);
      const start = [N, S, undefined].slice(0, 1 + (play % 3)).map((dimensions): OpenPart => { const cents = upTo(20_000); return { cents, base: inBooks(cents), ...(dimensions ? { dimensions } : {}) }; });
      let open = start;
      const taken: OpenPart[][] = [];
      while (centsOf(open) > 0) {
        const cents = upTo(3) === 1 ? centsOf(open) : upTo(centsOf(open));
        const step = takeParts(open, cents, inBooks(cents), upTo(2) === 1 ? [{ cents: 1, dimensions: S }] : []);
        assert.equal(centsOf(step.taken), cents);
        assert.equal(baseOf(step.taken) + baseOf(step.left), baseOf(open));
        assert.ok([...step.taken, ...step.left].every(p => p.cents > 0 && p.base >= 0), JSON.stringify(step));
        taken.push(step.taken);
        open = step.left;
      }
      assert.deepEqual(open, [], `play ${play}`);
      // and in another order: one settlement is undone, what it took is open again
      const without = taken.filter((_, i) => i !== 0).reduce((left, parts) => takeRecorded(left, parts), start);
      assert.deepEqual([centsOf(without), baseOf(without)], [centsOf(taken[0]), baseOf(taken[0])], `play ${play}`);
    }
  });
});

test('whatever settles a document takes it from the one calculation', () => {
  const settling = allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false })
    .filter(f => f.endsWith('.ts') && !f.endsWith('allocationLedger.ts'))
    .map(f => ({ f, code: readFileSync(join(process.cwd(), f), 'utf8') })).filter(({ code }) => /\brecordAllocation\(/.test(code));
  assert.ok(settling.length >= 4);
  for (const { f, code } of settling) {
    assert.match(code, /\btakeFrom\(/, `${f} keeps a settlement row (recordAllocation) but does not take its amounts with documentOpen/takeFrom (src/server/services/openAmounts.ts): amounts worked out another way leave a cent open`);
    assert.match(code, /clearedLabels:/, `${f}: keep partsToKeep(…) on the row as clearedLabels, or the next settlement cannot know what is left`);
  }
});
