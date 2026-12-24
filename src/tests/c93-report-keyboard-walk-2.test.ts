/** The other half of the reports: see `c93-report-keyboard-walk.test.tsx`. */
import './helpers/dom';
import { describe } from 'node:test';
import { walkReportScreens } from './helpers/reportKeyboardWalk';

describe('C-93: the report surface, walked screen by screen (second half)', () => {
  walkReportScreens(1);
});
