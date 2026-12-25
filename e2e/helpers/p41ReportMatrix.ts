import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { REPORT_TABS_REGISTRY } from '../../src/config/registry';
import { initGuest, runMatrix } from './phase9Matrix';
import { settleAnimations } from '../support/a11yGate';

/**
 * P4.1 (OPEN-460): every report tab in the app registry gets the same check as the covered screens:
 * 390/1280 px, light/dark, English LTR and Hebrew RTL, plus axe color-contrast.
 *
 * The list comes from REPORT_TABS_REGISTRY. Tabs that cannot return report data from the seeded
 * local guest sample are listed below with their reason and kept out of the pass count; no data is
 * faked for them.
 */
export const P41_REPORT_WIDTHS = [390, 1280] as const;

export interface ReportTabEntry {
  id: string;
  title: string;
}

export const REPORT_TABS: readonly ReportTabEntry[] = REPORT_TABS_REGISTRY.map(entry => ({
  id: entry.id,
  title: typeof entry.label === 'string' ? entry.label : (entry.label?.en || entry.id),
}));

/** Tabs that cannot be checked with the seeded local guest sample because their server action is unavailable. */
export const REPORT_TABS_NOT_COVERED: ReadonlyArray<{ id: string; reason: string }> = [
  { id: 'group-summary', reason: 'Group summary asks the server for a signed-in workspace; the guest sample returns only "This action needs a signed-in workspace".' },
  { id: 'stock-aging', reason: 'Stock aging reads the server stock history; the guest sample returns "The stock history could not be read: This action needs a signed-in workspace".' },
  { id: 'inventory-details', reason: 'Inventory item details reads the server stock history; the guest sample returns "The stock history could not be read: This action needs a signed-in workspace".' },
  { id: 'stock-sources-uses', reason: 'Stock sources and uses asks the server for a signed-in workspace; the guest sample returns only "This action needs a signed-in workspace".' },
  { id: 'by-label', reason: 'Profit by label asks the server for a signed-in workspace; the guest sample returns only "This action needs a signed-in workspace".' },
  { id: 'label-value', reason: 'Label value asks the server for the label figures; the guest sample returns "This action needs a signed-in workspace" for the report action (only the local invoice list remains).' },
  { id: 'balance-sheet-by-label', reason: 'Balance sheet by label asks the server for a signed-in workspace; the guest sample returns only "This action needs a signed-in workspace".' },
];

const notCoveredIds = new Set(REPORT_TABS_NOT_COVERED.map(item => item.id));

export const REPORT_TABS_COVERED: readonly ReportTabEntry[] = REPORT_TABS.filter(report => !notCoveredIds.has(report.id));

export function reportTabCoverageData(): { total: number; covered: number; notCovered: number } {
  expect(REPORT_TABS.map(report => report.id)).toEqual(REPORT_TABS_REGISTRY.map(entry => entry.id));
  const registryIds = new Set(REPORT_TABS.map(report => report.id));
  for (const item of REPORT_TABS_NOT_COVERED) {
    expect(registryIds.has(item.id), `${item.id}: not-covered entry is in REPORT_TABS_REGISTRY`).toBe(true);
    expect(item.reason.trim().length, `${item.id}: not-covered reason is present`).toBeGreaterThan(0);
  }
  expect(new Set(REPORT_TABS_NOT_COVERED.map(item => item.id)).size, 'not-covered entries are unique').toBe(REPORT_TABS_NOT_COVERED.length);
  expect(REPORT_TABS_COVERED.length + REPORT_TABS_NOT_COVERED.length, 'every registry report tab is either covered or listed not covered').toBe(REPORT_TABS.length);
  return { total: REPORT_TABS.length, covered: REPORT_TABS_COVERED.length, notCovered: REPORT_TABS_NOT_COVERED.length };
}

/** One deterministic slice of the covered report tabs for each of the five existing browser shards. */
export function reportTabsForShard(part: number, of: number): readonly ReportTabEntry[] {
  const size = Math.ceil(REPORT_TABS_COVERED.length / of);
  return REPORT_TABS_COVERED.slice((part - 1) * size, part * size);
}

const reportUrl = (id: string) => `/?report=${id}&start=2026-01-01&end=2026-12-31&cmp=none#reports`;

async function waitForReportReady(page: Page, id: string): Promise<void> {
  await expect
    .poll(() => page.locator(`[data-report-view="${id}"] [data-report-skeleton], #main-content [aria-busy="true"]`).count(), { timeout: 15_000 })
    .toBe(0).catch(() => {});
  await settleAnimations(page, 150);
}

export async function runReportTabMatrix(page: Page, testInfo: TestInfo, report: ReportTabEntry): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await initGuest(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(reportUrl(report.id), { waitUntil: 'domcontentloaded' });
  const view = page.locator(`[data-report-view="${report.id}"]`);
  await expect(view, `${report.id}: report view opens`).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => view.innerText().then(text => text.trim().length), `${report.id}: report has content`, { timeout: 20_000 }).toBeGreaterThan(10);
  await waitForReportReady(page, report.id);

  await runMatrix(page, testInfo, `report-${report.id}`, {
    surface: page.locator('#main-content'),
    widths: P41_REPORT_WIDTHS,
    afterCell: async (cellPage, cell) => {
      await waitForReportReady(cellPage, report.id);
      const results = await new AxeBuilder({ page: cellPage }).include('#main-content').withRules(['color-contrast']).analyze();
      const failures = results.violations.flatMap(violation => violation.nodes.map(node => ({
        rule: violation.id,
        target: node.target.join(' '),
        summary: node.failureSummary?.replace(/\s+/g, ' ').slice(0, 260),
      })));
      expect(failures, `${report.id} ${cell.width} ${cell.theme} ${cell.language}: report text contrast`).toEqual([]);
    },
  }, 'p41-report');
  expect(errors, `${report.id}: page errors`).toEqual([]);
}
