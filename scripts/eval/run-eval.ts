/**
 * D-31: run the model evaluation and write the dated report.
 *
 *   npm run eval:models                    # docs/eval/model-eval-<today>.md and .json
 *   npm run eval:models -- --date=2026-12-04 --cutoff=2026-04-01 --out=/tmp/eval
 *   npm run eval:models -- --print         # print the report, write nothing
 *
 * The work is in src/lib/modelEval.ts (tested by src/tests/d31-model-eval.test.ts); this file only reads the fixtures
 * and writes the files.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { modelEvalMarkdown, runModelEval, type CategoryFixtureRow, type TaxFixtureRow } from '../../src/lib/modelEval';

const CATEGORIES = 'scripts/eval/fixtures/categorisation.json';
const TAX = 'scripts/eval/fixtures/tax-codes.json';

function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function main(argv: string[]) {
  const option = (name: string) => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const date = option('date') || localDate();
  const cutoff = option('cutoff') || '2026-04-01';
  const out = option('out') || 'docs/eval';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) throw new Error('--date and --cutoff are YYYY-MM-DD');
  const read = (file: string) => fs.readFileSync(file, 'utf8');
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const categoriesText = read(CATEGORIES);
  const taxText = read(TAX);
  const result = runModelEval(JSON.parse(categoriesText) as CategoryFixtureRow[], JSON.parse(taxText) as TaxFixtureRow[], cutoff);
  const markdown = modelEvalMarkdown(result, { date, categoriesFile: CATEGORIES, categoriesSha256: sha(categoriesText), taxFile: TAX, taxSha256: sha(taxText) });
  if (argv.includes('--print')) { console.log(markdown); return; }
  fs.mkdirSync(out, { recursive: true });
  const base = path.join(out, `model-eval-${date}`);
  fs.writeFileSync(`${base}.md`, markdown);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ date, ...result }, null, 2) + '\n');
  console.log(`${base}.md, ${base}.json — classifier P@100% ${result.classifier.overall.atCoverage.at(-1)?.precision ?? 'not reached'}, tax codes accuracy ${result.taxCodes.overall.accuracy.toFixed(3)}`);
}

if (process.argv[1]?.endsWith('run-eval.ts')) main(process.argv.slice(2));
