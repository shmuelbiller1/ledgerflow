/**
 * D-36 (il-tax): the Israeli VAT report frequency (₪1,500,000 a year or less → bimonthly, above it → monthly) and the
 * table's own checks, fed copies broken on purpose.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assignedFrequency, frequencyCheck, IL_VAT_REPORT_FREQUENCY, ilVatFrequencyProblems, ilVatReportPeriod } from '../areas/tax/domain/tax/ilVatFilingFrequency';

test('D-36 il-tax: the band edge, the first day of the table, and a figure that is not a turnover', () => {
  assert.equal(assignedFrequency(150_000_000, '2000-01-01'), 'bimonthly');
  assert.equal(assignedFrequency(150_000_001, '2000-01-01'), 'monthly');
  for (const [cents, date] of [[0, '1999-12-31'], [-1, '2026-01-01'], [Number.NaN, '2026-01-01']] as const) assert.equal(assignedFrequency(cents, date), undefined);
  assert.deepEqual(frequencyCheck({ date: '2026-01-01', annualTurnoverCents: 200_000_000, recordedFrequency: 'monthly' }),
    { assigned: 'monthly', recorded: 'monthly', matches: true, note: 'the recorded monthly frequency matches what the turnover assigns' });
  assert.deepEqual(ilVatReportPeriod(' 2026-03 ', 'bimonthly'),
    { frequency: 'bimonthly', startMonth: '2026-03', endMonth: '2026-04', startDate: '2026-03-01', endDate: '2026-04-30', dueDate: '2026-05-15' });
  for (const month of ['x2026-03', '2026-03x', null]) assert.equal(ilVatReportPeriod(month as string, 'monthly'), undefined);
});

test('D-36 il-tax: the frequency table names a bad source, date or empty band, and each figure no band answers', () => {
  assert.deepEqual(ilVatFrequencyProblems(), []);
  const [bi, mo] = IL_VAT_REPORT_FREQUENCY.map(r => ({ ...r }));
  const BI_GONE = ['₪0 matches no band', '₪1,500,000 matches no band'];
  const MO_GONE = ['₪1,500,000.01 matches no band', '₪9,000,000 matches no band'];
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, source: 'see https://x' }, mo]), ['bimonthly: the source must be an https URL']);
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, validFrom: '2000-01-01x' }, mo]), ['bimonthly: validFrom is not a date']);
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, validFrom: 'x2000-01-01' }, mo]), ['bimonthly: validFrom is not a date', ...BI_GONE]);
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, minAnnualTurnoverCents: 150_000_000 }, mo]), ['bimonthly: the band is empty', ...BI_GONE]);
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, minAnnualTurnoverCents: 149_999_999 }, mo]), ['₪0 matches no band']);
  assert.deepEqual(ilVatFrequencyProblems([bi, { ...mo, maxAnnualTurnoverCents: 100 }]), ['monthly: the band is empty', ...MO_GONE]);
  assert.deepEqual(ilVatFrequencyProblems([mo]), BI_GONE);
  assert.deepEqual(ilVatFrequencyProblems([bi]), MO_GONE);
  assert.deepEqual(ilVatFrequencyProblems([]), [...BI_GONE, ...MO_GONE]);
  assert.deepEqual(ilVatFrequencyProblems([{ ...bi, validFrom: '2026-10-14' }, mo]), BI_GONE);
});
