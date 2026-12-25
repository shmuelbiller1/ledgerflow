import { expect, test } from '@playwright/test';
import { reportTabCoverageData, reportTabsForShard, runReportTabMatrix } from './helpers/p41ReportMatrix';

/** P4.1 (OPEN-460): report tab contrast matrix, part 1 of 5. */
test.describe('P4.1 report tabs (OPEN-460) 1/5', () => {
  test('registry coverage data lists every report tab once', () => {
    const counts = reportTabCoverageData();
    expect(counts.total).toBeGreaterThan(0);
    expect(counts.covered + counts.notCovered).toBe(counts.total);
  });

  for (const report of reportTabsForShard(1, 5)) {
    test(`${report.id}: 390/1280, light/dark, EN/HE contrast`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await runReportTabMatrix(page, testInfo, report);
    });
  }
});
