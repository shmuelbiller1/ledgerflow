import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { modelEvalMarkdown, runModelEval, type CategoryFixtureRow, type TaxFixtureRow } from '../lib/modelEval';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const CATEGORIES = 'scripts/eval/fixtures/categorisation.json';
const TAX = 'scripts/eval/fixtures/tax-codes.json';

describe('D-31 the harness, on a set small enough to work by hand', () => {
  const tax: TaxFixtureRow[] = [
    { date: '2026-01-10', contactId: 'c1', itemId: 'i1', entity: 'IL', taxCodeId: 'IL-VAT-18', case: 'known' },
    { date: '2026-04-02', contactId: 'c1', itemId: 'i1', entity: 'IL', taxCodeId: 'IL-VAT-18', case: 'known' },
    // c2 only appears after the cutoff: its first document must not teach the second one (a strict split)
    { date: '2026-04-03', contactId: 'c2', itemId: 'i2', entity: 'US', taxCodeId: 'US-NY-8875', case: 'new' },
    { date: '2026-05-03', contactId: 'c2', itemId: 'i2', entity: 'US', taxCodeId: 'US-NY-8875', case: 'new' },
  ];
  const categories: CategoryFixtureRow[] = [
    { date: '2026-01-01', lang: 'en', text: 'SHELL OIL 5744', category: 'Fuel' },
    { date: '2026-01-02', lang: 'he', text: 'פז תחנת דלק', category: 'Fuel' },
    { date: '2026-01-03', lang: 'en', text: 'VERIZON WIRELESS', category: 'Telecom' },
    { date: '2026-01-04', lang: 'he', text: 'בזק תשלום חודשי', category: 'Telecom' },
    { date: '2026-04-05', lang: 'en', text: 'VERIZON WIRELESS', category: 'Telecom' },
    { date: '2026-04-06', lang: 'he', text: 'פז תחנת דלק', category: 'Fuel' },
  ];
  const result = runModelEval(categories, tax, '2026-04-01');

  test('tax codes: the known pair is right at full confidence; the new pair gets no answer, twice', () => {
    // c1·i1·IL: one document before the cutoff, VAT 18 → answer VAT 18, share 1. c2·i2·US: nothing before → no answer.
    // 1 right of 3 → accuracy 1/3. P@25% shows ⌈0.75⌉ = 1 line → 1.0; P@50% needs ⌈1.5⌉ = 2 answers, has 1 → not
    // reached (and so P@80%, P@100%); calibration: one answer at confidence 1, right → |1 − 1| = 0
    const s = result.taxCodes.overall;
    assert.equal(result.taxCodes.history, 1);
    assert.deepEqual([s.lines, s.answered, s.correct, s.accuracy], [3, 1, 1, 1 / 3]);
    assert.deepEqual(s.atCoverage.map(point => point.precision), [1, null, null, null]);
    assert.equal(s.calibrationError, 0);
    assert.deepEqual(result.taxCodes.byCase.map(g => [g.name, g.scores.lines, g.scores.answered]), [['known', 1, 1], ['new', 2, 0]]);
    assert.deepEqual(result.taxCodes.wrong.map(w => [w.date, w.predicted]), [['2026-04-03', null], ['2026-05-03', null]]);
  });

  test('classifier: lines it was trained on come back right, by language', () => {
    assert.equal(result.classifier.trained, 4);
    assert.deepEqual(result.classifier.byLanguage.map(g => [g.name, g.scores.lines, g.scores.correct]), [['en', 1, 1], ['he', 1, 1]]);
    assert.deepEqual(result.classifier.wrong, []);
  });

  test('the report: the cutoff, the fixture fingerprints, "not reached", and a | in an input cannot break a table', () => {
    const md = modelEvalMarkdown({ ...result, taxCodes: { ...result.taxCodes, wrong: [{ date: '2026-04-03', input: 'a | b', expected: 'X', predicted: null, confidence: 0 }] } },
      { date: '2026-12-04', categoriesFile: CATEGORIES, categoriesSha256: 'abc', taxFile: TAX, taxSha256: 'def' });
    assert.match(md, /^# Model evaluation — 2026-12-04 \(D-31\)/);
    assert.match(md, /before \*\*2026-04-01\*\*/);
    assert.match(md, /`abc`/);
    assert.match(md, /`def`/);
    assert.match(md, /not reached/);
    assert.match(md, /\| 2026-04-03 \| a \\\| b \| X \| \(no answer\) \| — \|/);
    // CodeQL: the input a\| b (a backslash, then a pipe) → a\\\| b: the backslash is escaped, then the pipe, so the pipe stays text
    const tricky = modelEvalMarkdown({ ...result, taxCodes: { ...result.taxCodes, wrong: [{ date: '2026-04-03', input: 'a\\| b', expected: 'X', predicted: null, confidence: 0 }] } },
      { date: '2026-12-04', categoriesFile: CATEGORIES, categoriesSha256: 'abc', taxFile: TAX, taxSha256: 'def' });
    assert.ok(tricky.includes('| 2026-04-03 | a\\\\\\| b | X |'), tricky.split('\n').find(line => line.startsWith('| 2026-04-03')));
  });
});

describe('D-31 the shipped fixture set', () => {
  const categories = JSON.parse(read(CATEGORIES)) as CategoryFixtureRow[];
  const taxRows = JSON.parse(read(TAX)) as TaxFixtureRow[];

  test('categories: dated, labelled, in English, Hebrew and mixed, on both sides of the cutoff', () => {
    for (const row of categories) {
      assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/, JSON.stringify(row));
      assert.ok(['en', 'he', 'mixed'].includes(row.lang), JSON.stringify(row));
      assert.ok(row.text.trim() && row.category.trim(), JSON.stringify(row));
    }
    for (const lang of ['en', 'he', 'mixed']) {
      assert.ok(categories.filter(r => r.lang === lang && r.date < '2026-04-01').length >= 10, `${lang} train`);
      assert.ok(categories.filter(r => r.lang === lang && r.date >= '2026-04-01').length >= 5, `${lang} test`);
    }
    const hebrew = /[\u0590-\u05FF]/;
    assert.ok(categories.filter(r => r.lang === 'he').every(r => hebrew.test(r.text)));
    assert.ok(categories.filter(r => r.lang === 'mixed').every(r => hebrew.test(r.text) && /[A-Za-z]/.test(r.text)));
  });

  test('tax codes: each document has a code and a named case; the VAT rise is in the history', () => {
    for (const row of taxRows) assert.ok(row.taxCodeId && row.case && row.contactId && row.entity, JSON.stringify(row));
    const acme = taxRows.filter(r => r.contactId === 'c-acme');
    assert.ok(acme.filter(r => r.date < '2025-01-01').every(r => r.taxCodeId === 'IL-VAT-17'));
    assert.ok(acme.filter(r => r.date >= '2025-01-01').every(r => r.taxCodeId === 'IL-VAT-18'));
  });

  test('the newest dated report was run on these exact fixtures (rerun npm run eval:models after changing them)', () => {
    const reports = fs.readdirSync(path.join(root, 'docs/eval')).filter(name => /^model-eval-\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort();
    assert.ok(reports.length > 0, 'docs/eval/model-eval-<date>.md');
    const newest = read(`docs/eval/${reports.at(-1)}`);
    const sha = (file: string) => createHash('sha256').update(read(file)).digest('hex');
    assert.ok(newest.includes(sha(CATEGORIES)), `${reports.at(-1)} lists the categories fixture's current SHA-256`);
    assert.ok(newest.includes(sha(TAX)), `${reports.at(-1)} lists the tax fixture's current SHA-256`);
  });
});
