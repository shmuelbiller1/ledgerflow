import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedCalibrationError, precisionAtCoverage, scorePredictions, timeSplit, type EvalPrediction } from '../lib/evalMetrics';

const p = (predicted: string | null, expected: string, confidence: number): EvalPrediction => ({ predicted, expected, confidence });

/**
 * Ten lines, worked by hand. Ranked by confidence (answered only):
 *   0.95 right, 0.90 right, 0.85 wrong, 0.80 right, 0.70 right, 0.60 wrong, 0.55 wrong, 0.30 right; two abstentions.
 *   25% of 10 → 3 shown: right, right, wrong → 2/3
 *   50% → 5 shown: 4 right → 0.8
 *   80% → 8 shown: 5 right → 0.625
 *   100% → 10 shown, but only 8 answered → not reached (null)
 */
const ten = [
  p('Fuel', 'Fuel', 0.95), p('Rent', 'Rent', 0.9), p('Fuel', 'Groceries', 0.85), p('Telecom', 'Telecom', 0.8),
  p(null, 'Rent', 0.99), p('Rent', 'Rent', 0.7), p('Fuel', 'Travel', 0.6), p('Telecom', 'Utilities', 0.55),
  p('Groceries', 'Groceries', 0.3), p(null, 'Fuel', 0),
];

describe('D-31 precision at coverage', () => {
  test('the most confident share of all the lines; abstentions never fill a coverage', () => {
    assert.deepEqual(precisionAtCoverage(ten, [0.25, 0.5, 0.8, 1]), [
      { coverage: 0.25, shown: 3, precision: 2 / 3 },
      { coverage: 0.5, shown: 5, precision: 0.8 },
      { coverage: 0.8, shown: 8, precision: 0.625 },
      { coverage: 1, shown: 10, precision: null },
    ]);
  });

  test('equal confidence keeps the input order (repeatable); an empty set reaches nothing', () => {
    const tie = [p('A', 'B', 0.5), p('A', 'A', 0.5)];
    assert.deepEqual(precisionAtCoverage(tie, [0.5]), [{ coverage: 0.5, shown: 1, precision: 0 }]);
    assert.deepEqual(precisionAtCoverage([], [0.5]), [{ coverage: 0.5, shown: 0, precision: null }]);
  });
});

describe('D-31 calibration error', () => {
  /**
   * The eight answered lines in ten bins:
   *   [0.9,1.0): 0.95 ✓, 0.90 ✓ → acc 1, conf 0.925 → gap 0.075, weight 2/8
   *   [0.8,0.9): 0.85 ✗, 0.80 ✓ → acc 0.5, conf 0.825 → gap 0.325, weight 2/8
   *   [0.7,0.8): 0.70 ✓ → gap 0.3, weight 1/8
   *   [0.6,0.7): 0.60 ✗ → gap 0.6, weight 1/8
   *   [0.5,0.6): 0.55 ✗ → gap 0.55, weight 1/8
   *   [0.3,0.4): 0.30 ✓ → gap 0.7, weight 1/8
   *   ECE = (2·0.075 + 2·0.325 + 0.3 + 0.6 + 0.55 + 0.7) / 8 = 2.95 / 8 = 0.36875
   */
  test('ten bins, weighted by how many answered lines are in each', () => {
    assert.ok(Math.abs(expectedCalibrationError(ten)! - 0.36875) < 1e-12, String(expectedCalibrationError(ten)));
  });

  test('perfectly calibrated → 0; confidence 1 goes in the top bin; nothing answered → null', () => {
    // four lines at 0.75, three right → acc 0.75 = conf 0.75
    assert.equal(expectedCalibrationError([p('A', 'A', 0.75), p('A', 'A', 0.75), p('A', 'A', 0.75), p('A', 'B', 0.75)]), 0);
    assert.equal(expectedCalibrationError([p('A', 'B', 1)]), 1);
    assert.equal(expectedCalibrationError([p(null, 'A', 0.9)]), null);
  });
});

describe('D-31 the time split and the summary', () => {
  test('before the cutoff trains; the cutoff day itself is already the test', () => {
    const rows = [{ date: '2026-03-31', id: 1 }, { date: '2026-04-01', id: 2 }, { date: '2025-12-01', id: 3 }, { date: '2026-10-05', id: 4 }];
    const { train, test: held } = timeSplit(rows, '2026-04-01');
    assert.deepEqual(train.map(r => r.id), [1, 3]);
    assert.deepEqual(held.map(r => r.id), [2, 4]);
  });

  test('answer rate, accuracy over all the lines (an abstention is not right)', () => {
    const s = scorePredictions(ten);
    assert.equal(s.lines, 10);
    assert.equal(s.answered, 8);
    assert.equal(s.correct, 5);
    assert.equal(s.answerRate, 0.8);
    assert.equal(s.accuracy, 0.5);
  });
});
