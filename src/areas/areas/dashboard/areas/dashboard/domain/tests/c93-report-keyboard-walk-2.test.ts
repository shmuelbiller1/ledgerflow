/** The other half of the reports: see `c93-report-keyboard-walk.test.tsx`. */
import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { walkReportScreens } from './helpers/reportKeyboardWalk';
import { reportScreenPaths } from './helpers/reportScreens';

describe('C-93: the report surface, walked screen by screen (second half)', () => {
  walkReportScreens(1);

  test('the second half has report screens to walk', () => {
    const all = reportScreenPaths();
    const secondHalf = all.filter((_, at) => at % 2 === 1);
    assert.ok(all.length >= 150, `expected the whole report surface, found ${all.length} modules`);
    assert.ok(secondHalf.length >= 75, `expected at least 75 modules in the second half, found ${secondHalf.length}`);
  });
});
