/** Screens open on the year and quarter of today, also after New Year (some had 2026 written in them). */
import './helpers/dom';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cleanup, render, screen } from '@testing-library/react';
import TaxManager from '../components/finance/TaxManager';
import IsraelAdvanceTaxReportView from '../components/reporting/IsraelAdvanceTaxReportView';
import UsFilingCalendarReportView from '../components/reporting/UsFilingCalendarReportView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-05T12:00:00Z') }));
afterEach(() => { cleanup(); mock.timers.reset(); });

const screens = () => {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('accounts', 'transactions');
};

test('the tax reserve offers the year it shows', () => {
  screens();
  render(<TaxManager />);
  const select = screen.getByLabelText(/fiscal year/i) as HTMLSelectElement;
  assert.equal(select.value, '2027');
  assert.deepEqual([...select.options].map(option => option.value), ['2024', '2025', '2026', '2027']);
});

test('the advance tax calendar of Israel opens on the new year', () => {
  screens();
  render(<IsraelAdvanceTaxReportView />);
  assert.equal((screen.getByLabelText('Calendar / Tax Year') as HTMLSelectElement).value, '2027');
});

test('the US filing calendar opens on the quarter that ended last', () => {
  screens();
  const { container } = render(<UsFilingCalendarReportView />);
  assert.ok([...container.querySelectorAll('input')].some(field => field.value === '2026-12-31'));
});

test('no screen starts on a year written in the code', () => {
  const { status, stdout } = spawnSync('git', ['grep', '-nE', String.raw`useState(<number>)?\((\(\) => )?'?20[0-9]{2}(-[0-9]{2}-[0-9]{2})?'?\)|undefined, '20[0-9]{2}-`, '--', 'src/components', ':!src/components/hr/UsW2Review.tsx'], { encoding: 'utf8' });
  assert.equal(stdout.trim(), '');
  assert.equal(status, 1, 'git grep found nothing');
});
