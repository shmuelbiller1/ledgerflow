/**
 * D-31: the scores of the evaluation harness (`scripts/eval/run-eval.ts`). Pure, no model inside: each function takes
 * what a model answered on a held-out set and says how good the answers were.
 *
 * - `timeSplit`: everything dated before the cutoff trains, the rest is asked. Never a random split: a random split lets
 *   the model see next month's lines while it is graded on this month's, which flatters it.
 * - `precisionAtCoverage`: if the screen only shows the model's most confident answers, and shows them for a given share
 *   of all the lines, how many of those shown are right. 100% coverage means "answer every line"; when the model
 *   abstains on more lines than the coverage allows, that coverage is not reached (null), never padded.
 * - `expectedCalibrationError`: whether "80% sure" is right about 80% of the time. The answered lines are put in equal-
 *   width confidence bins; the error is the gap between each bin's accuracy and its average confidence, weighted by how
 *   many lines are in it. 0 is perfectly calibrated; 0.25 means the confidence is off by 25 points on average.
 */

export interface EvalPrediction {
  /** what the model said, or null when it abstained (gave no answer) */
  predicted: string | null;
  expected: string;
  /** the model's confidence in `predicted`, 0 to 1 (ignored when it abstained) */
  confidence: number;
}

export interface CoveragePoint {
  coverage: number;
  /** how many lines are shown at this coverage (of all the lines, answered or not) */
  shown: number;
  /** share of the shown lines that are right, or null when the model answered fewer lines than this coverage needs */
  precision: number | null;
}

export interface EvalScores {
  lines: number;
  answered: number;
  correct: number;
  /** answered / lines */
  answerRate: number;
  /** correct / lines (an abstention counts as not right) */
  accuracy: number;
  atCoverage: CoveragePoint[];
  calibrationError: number | null;
}

/** Lines dated before `cutoff` (YYYY-MM-DD) train; the cutoff day and later are the test. */
export function timeSplit<T extends { date: string }>(rows: T[], cutoff: string): { train: T[]; test: T[] } {
  const train: T[] = [];
  const test: T[] = [];
  for (const row of rows) (row.date < cutoff ? train : test).push(row);
  return { train, test };
}

const answeredOf = (predictions: EvalPrediction[]) => predictions.filter(p => p.predicted !== null);
const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/**
 * Precision when only the most confident `coverage` share of all the lines is shown. Ties in confidence keep the
 * order of the input, so a run is repeatable.
 */
export function precisionAtCoverage(predictions: EvalPrediction[], coverages: number[]): CoveragePoint[] {
  const ranked = answeredOf(predictions)
    .map((p, index) => ({ p, index }))
    .sort((a, b) => clamp01(b.p.confidence) - clamp01(a.p.confidence) || a.index - b.index)
    .map(({ p }) => p);
  return coverages.map(coverage => {
    const shown = Math.max(0, Math.ceil(coverage * predictions.length - 1e-9));
    if (shown === 0) return { coverage, shown, precision: null };
    if (shown > ranked.length) return { coverage, shown, precision: null };
    const right = ranked.slice(0, shown).filter(p => p.predicted === p.expected).length;
    return { coverage, shown, precision: right / shown };
  });
}

/** Expected calibration error over the answered lines, `bins` equal-width bins; null when nothing was answered. */
export function expectedCalibrationError(predictions: EvalPrediction[], bins = 10): number | null {
  const answered = answeredOf(predictions);
  if (answered.length === 0) return null;
  const groups = Array.from({ length: bins }, () => ({ count: 0, right: 0, confidence: 0 }));
  for (const p of answered) {
    const confidence = clamp01(p.confidence);
    const group = groups[Math.min(bins - 1, Math.floor(confidence * bins))];
    group.count += 1;
    group.confidence += confidence;
    if (p.predicted === p.expected) group.right += 1;
  }
  return groups.reduce((sum, g) => (g.count ? sum + (g.count / answered.length) * Math.abs(g.right / g.count - g.confidence / g.count) : sum), 0);
}

export const DEFAULT_COVERAGES = [0.25, 0.5, 0.8, 1];

export function scorePredictions(predictions: EvalPrediction[], coverages = DEFAULT_COVERAGES, bins = 10): EvalScores {
  const answered = answeredOf(predictions);
  const correct = answered.filter(p => p.predicted === p.expected).length;
  const lines = predictions.length;
  return {
    lines,
    answered: answered.length,
    correct,
    answerRate: lines ? answered.length / lines : 0,
    accuracy: lines ? correct / lines : 0,
    atCoverage: precisionAtCoverage(predictions, coverages),
    calibrationError: expectedCalibrationError(predictions, bins),
  };
}
