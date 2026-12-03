/**
 * A-231: the last five UTC-getter date sites (`utcDateCount` 5 → 0) now use calendar maths or the ISO form, and give the
 * same day in every device zone. Each is checked here in-process and again in child processes running in
 * Pacific/Auckland (UTC+13 in December) and America/Los_Angeles (UTC−8), where a local-time slip moves the day.
 * Worked by hand:
 *  - fiscalYearStart('2026-12-31') = 2026-01-01; ('2025-02-28') = 2024-03-01 (Feb 2024 had 29 days, so the year before
 *    ended on 2024-02-29); ('2024-02-29') = 2023-03-01; ('2026-06-30') = 2025-07-01.
 *  - computeMonthStart(2026-12-31T23:30Z) = 2026-12-01T00:00:00.000Z (UTC metering month, on purpose);
 *    computeMonthStart(2027-01-01T00:00Z) = 2027-01-01T00:00:00.000Z.
 *  - server formatTzDate(2026-12-31T23:30Z, 'Not/AZone') = 2026-12-31 (UTC day); ('Pacific/Auckland') = 2027-01-01.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fiscalYearStart } from '../server/commands/periods';
import { computeMonthStart } from '../server/commands/billingCompute';
import { formatTzDate } from '../server/utils/formatTzDate';
import { computeQualityMetrics } from '../../scripts/quality-metrics';

const LATE = new Date('2026-12-31T23:30:00.000Z');

const EXPECTED = {
  fy: ['2026-01-01', '2024-03-01', '2023-03-01', '2025-07-01'],
  month: ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
  day: ['2026-12-31', '2027-01-01', '2026-12-31', ''],
};

function results() {
  return {
    fy: ['2026-12-31', '2025-02-28', '2024-02-29', '2026-06-30'].map(fiscalYearStart),
    month: [computeMonthStart(LATE), computeMonthStart(new Date('2027-01-01T00:00:00.000Z'))],
    day: [formatTzDate(LATE, 'Not/AZone'), formatTzDate(LATE, 'Pacific/Auckland'), formatTzDate(LATE, 'UTC'), formatTzDate(new Date('nope'), 'Not/AZone')],
  };
}

test('A-231: fiscal-year start, metering month and the server day are right in this process', () => {
  assert.deepEqual(results(), EXPECTED);
});

for (const zone of ['Pacific/Auckland', 'America/Los_Angeles']) {
  test(`A-231: the same answers when the server runs in ${zone}`, () => {
    const script = `
      import { fiscalYearStart } from './src/server/commands/periods.ts';
      import { computeMonthStart } from './src/server/commands/billingCompute.ts';
      import { formatTzDate } from './src/server/utils/formatTzDate.ts';
      const LATE = new Date('2026-12-31T23:30:00.000Z');
      console.log('A231=' + JSON.stringify({
        fy: ['2026-12-31', '2025-02-28', '2024-02-29', '2026-06-30'].map(fiscalYearStart),
        month: [computeMonthStart(LATE), computeMonthStart(new Date('2027-01-01T00:00:00.000Z'))],
        day: [formatTzDate(LATE, 'Not/AZone'), formatTzDate(LATE, 'Pacific/Auckland'), formatTzDate(LATE, 'UTC'), formatTzDate(new Date('nope'), 'Not/AZone')],
      }));`;
    const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      env: { ...process.env, TZ: zone }, encoding: 'utf8', cwd: process.cwd(),
    });
    const line = out.split('\n').find(l => l.startsWith('A231='));
    assert.ok(line, `child printed its answers: ${out}`);
    assert.deepEqual(JSON.parse(line.slice(5)), EXPECTED);
  });
}

test('A-231: no UTC getters are left outside tests (utcDateCount 0)', () => {
  assert.equal(computeQualityMetrics().utcDateCount, 0);
});
