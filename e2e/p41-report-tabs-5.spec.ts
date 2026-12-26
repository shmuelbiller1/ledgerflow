import { test } from '@playwright/test';
import { reportTabsForShard, runReportTabMatrix } from './helpers/p41ReportMatrix';

/** P4.1 (OPEN-460): report tab contrast matrix, part 5 of 5. */
test.describe('P4.1 report tabs (OPEN-460) 5/5', () => {
  for (const report of reportTabsForShard(5, 5)) {
    test(`${report.id}: 390/1280, light/dark, EN/HE contrast`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await runReportTabMatrix(page, testInfo, report);
    });
  }
});
