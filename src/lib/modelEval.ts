/**
 * D-31: the evaluation harness. Runs the Bayesian classifier (categories from bank and card lines) and `suggestTaxCode`
 * (the tax code a document most likely needs) on a labelled, dated fixture set, time-split, and writes what it found as
 * a dated report (`scripts/eval/run-eval.ts` → `docs/eval/model-eval-<date>.md`). No product metric about these models
 * may be shown without one of these reports (docs/eval/README.md).
 *
 * Strict time split for both: everything dated before the cutoff is what the model knows; every line from the cutoff on
 * is asked once, with only that knowledge. In the product a correction counts from the next document on, so these
 * figures are a floor for the later months of the test period, not a ceiling.
 */
import { BayesianClassifier } from './algorithmInternals/classification';
import { suggestTaxCode, type TaxHistoryRow } from '../areas/tax/domain/tax/taxSuggestions';
import { scorePredictions, timeSplit, type EvalPrediction, type EvalScores } from './evalMetrics';

export interface CategoryFixtureRow { date: string; lang: 'en' | 'he' | 'mixed'; text: string; category: string }
export interface TaxFixtureRow extends TaxHistoryRow { taxCodeId: string; case: string }

export interface ScoredGroup { name: string; scores: EvalScores }
export interface WrongAnswer { date: string; input: string; expected: string; predicted: string | null; confidence: number }

export interface ModelEvalResult {
  cutoff: string;
  classifier: { trained: number; overall: EvalScores; byLanguage: ScoredGroup[]; wrong: WrongAnswer[] };
  taxCodes: { history: number; overall: EvalScores; byCase: ScoredGroup[]; wrong: WrongAnswer[] };
}

function groupScores<T>(rows: T[], predictions: EvalPrediction[], key: (row: T) => string): ScoredGroup[] {
  const names = [...new Set(rows.map(key))].sort((a, b) => a.localeCompare(b));
  return names.map(name => ({ name, scores: scorePredictions(predictions.filter((_, i) => key(rows[i]) === name)) }));
}

const wrongOf = <T extends { date: string }>(rows: T[], predictions: EvalPrediction[], input: (row: T) => string): WrongAnswer[] =>
  rows.flatMap((row, i) => (predictions[i].predicted === predictions[i].expected ? [] : [{
    date: row.date, input: input(row), expected: predictions[i].expected, predicted: predictions[i].predicted, confidence: predictions[i].confidence,
  }]));

export function runModelEval(categories: CategoryFixtureRow[], taxRows: TaxFixtureRow[], cutoff: string): ModelEvalResult {
  const cat = timeSplit(categories, cutoff);
  const classifier = new BayesianClassifier();
  for (const row of cat.train) classifier.train(row.text, row.category);
  const catPredictions: EvalPrediction[] = cat.test.map(row => {
    const detailed = classifier.classifyDetailed(row.text);
    const answered = detailed && !detailed.isAbstained && detailed.category ? detailed.category : null;
    return { predicted: answered, expected: row.category, confidence: answered && detailed ? detailed.confidence : 0 };
  });

  const tax = timeSplit(taxRows, cutoff);
  const taxPredictions: EvalPrediction[] = tax.test.map(row => {
    const suggestion = suggestTaxCode(tax.train, { contactId: row.contactId, itemId: row.itemId, entity: row.entity }, row.date);
    return { predicted: suggestion?.taxCodeId ?? null, expected: row.taxCodeId, confidence: suggestion?.share ?? 0 };
  });

  return {
    cutoff,
    classifier: {
      trained: cat.train.length,
      overall: scorePredictions(catPredictions),
      byLanguage: groupScores(cat.test, catPredictions, row => row.lang),
      wrong: wrongOf(cat.test, catPredictions, row => row.text),
    },
    taxCodes: {
      history: tax.train.length,
      overall: scorePredictions(taxPredictions),
      byCase: groupScores(tax.test, taxPredictions, row => row.case),
      wrong: wrongOf(tax.test, taxPredictions, row => `${row.contactId} · ${row.itemId} · ${row.entity}`),
    },
  };
}

const percent = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
const pct = (value: number | null) => (value === null ? 'not reached' : percent.format(value));
const ece = (value: number | null) => (value === null ? '—' : value.toFixed(3));
// a markdown table cell: backslashes first, so an input's own backslash cannot undo the escape of a | after it
const cell = (text: string) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

function scoreTable(groups: ScoredGroup[]): string {
  const coverages = groups[0]?.scores.atCoverage.map(point => `P@${Math.round(point.coverage * 100)}%`) || [];
  const head = `| | Lines | Answered | Accuracy | ${coverages.join(' | ')} | Calibration error |`;
  const rule = `| --- | ---: | ---: | ---: | ${coverages.map(() => '---:').join(' | ')} | ---: |`;
  const rows = groups.map(({ name, scores }) =>
    `| ${cell(name)} | ${scores.lines} | ${scores.answered} (${pct(scores.answerRate)}) | ${pct(scores.accuracy)} | ${scores.atCoverage.map(point => pct(point.precision)).join(' | ')} | ${ece(scores.calibrationError)} |`);
  return [head, rule, ...rows].join('\n');
}

function wrongTable(wrong: WrongAnswer[]): string {
  if (!wrong.length) return 'None.';
  return ['| Date | Input | Expected | Answered | Confidence |', '| --- | --- | --- | --- | ---: |',
    ...wrong.map(w => `| ${w.date} | ${cell(w.input)} | ${cell(w.expected)} | ${w.predicted === null ? '(no answer)' : cell(w.predicted)} | ${w.predicted === null ? '—' : w.confidence.toFixed(2)} |`)].join('\n');
}

export interface ReportSource { date: string; categoriesFile: string; categoriesSha256: string; taxFile: string; taxSha256: string }

export function modelEvalMarkdown(result: ModelEvalResult, source: ReportSource): string {
  const { classifier, taxCodes } = result;
  return `# Model evaluation — ${source.date} (D-31)

Produced by \`npm run eval:models\` (\`scripts/eval/run-eval.ts\`, scores in \`src/lib/evalMetrics.ts\`). Strict time split:
what is dated before **${result.cutoff}** is what the model knows; every later line is asked once.

| Fixture | SHA-256 |
| --- | --- |
| \`${source.categoriesFile}\` | \`${source.categoriesSha256}\` |
| \`${source.taxFile}\` | \`${source.taxSha256}\` |

How to read it: **Accuracy** counts a line with no answer as not right. **P@N%** is the share right among the model's
most confident answers when it answers N% of all the lines ("not reached": it gave fewer answers than that). The
**calibration error** (10 bins) is how far the stated confidence is from how often it is right: 0 is exact.

These figures describe this fixture set only: small, made by hand, and not a measure of any customer's books.

## Bayesian classifier (categories from bank and card lines)

Trained on ${classifier.trained} lines; asked ${classifier.overall.lines}.

${scoreTable([{ name: 'All', scores: classifier.overall }, ...classifier.byLanguage])}

### Wrong or unanswered

${wrongTable(classifier.wrong)}

## \`suggestTaxCode\` (the tax code a document most likely needs)

History of ${taxCodes.history} documents; asked ${taxCodes.overall.lines}. Confidence is the suggestion's weighted share.

${scoreTable([{ name: 'All', scores: taxCodes.overall }, ...taxCodes.byCase])}

### Wrong or unanswered

${wrongTable(taxCodes.wrong)}
`;
}
