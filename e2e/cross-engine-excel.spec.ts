import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { test, expect } from '@playwright/test';

/**
 * PR #1265 (owner review): the browser loads ExcelJS's polyfill-free build (`exceljs.bare.min.js`, a Vite alias).
 * The CI cross-engine job runs this against the production build in Chromium, Firefox and WebKit:
 *
 * - export: a report's "Export to Excel" gives a real .xlsx that ExcelJS in Node reads back;
 * - import: an .xlsx made in Node is read by the browser on the Import data screen (Hebrew included).
 */
test.setTimeout(120_000);
// requests answered from the plain-HTTP server below must not be taken over by the app's service worker
test.use({ serviceWorkers: 'block' });

test.afterEach(async ({ page }) => {
  // WebKit can still have an upgraded asset request in flight when a test ends; ignore its late error.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.beforeEach(async ({ page, baseURL }) => {
  // CI serves the production build over plain HTTP on 127.0.0.1. Its CSP has `upgrade-insecure-requests`, and WebKit
  // applies that to 127.0.0.1 too (Chromium and Firefox treat it as trustworthy), so WebKit asks for every file over
  // HTTPS and the page stays blank. Answer those upgraded requests from the HTTP server, as production's HTTPS would.
  const base = new URL(baseURL || 'http://127.0.0.1:3000');
  if (base.protocol === 'http:') {
    await page.route(url => url.protocol === 'https:' && url.host === base.host, async route => {
      const response = await route.fetch({ url: route.request().url().replace(/^https:/, 'http:') });
      await route.fulfill({ response });
    });
  }
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
});

test('a report exports a real .xlsx file from the browser', async ({ page }) => {
  await page.goto('/?report=pnl&start=2026-09-01&end=2026-09-30&cmp=none#reports');
  const header = page.getByRole('region', { name: 'Report filters', exact: true });
  await expect(header).toBeVisible({ timeout: 60_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    header.getByRole('button', { name: 'Export to Excel', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
  const file = await download.path();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fs.readFileSync(String(file)));
  const sheet = wb.worksheets[0];
  expect(sheet, 'the file has a sheet').toBeTruthy();
  const text: string[] = [];
  sheet.eachRow(row => row.eachCell(cell => text.push(String(cell.value ?? ''))));
  expect(text.length).toBeGreaterThan(2);
  expect(text.join(' ')).toMatch(/profit|loss|income|revenue/i);
});

test('an .xlsx file is read by the browser on the Import data screen', async ({ page }) => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Customers');
  sheet.addRow(['Name', 'Email']);
  sheet.addRow(['בית Excel Customer', 'excel@example.test']);
  sheet.addRow(['Second Row Ltd', 'second@example.test']);
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());

  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 60_000 });
  const dataGroup = page.locator('details[data-testid="settings-group-data"]');
  await dataGroup.locator(':scope > summary').click();
  await expect(dataGroup).toHaveAttribute('open', '');
  await page.getByRole('tab', { name: /^Import Data/ }).or(page.getByRole('button', { name: /^Import Data/ })).first().click();
  const panel = page.getByRole('region', { name: 'Import data', exact: true });
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await panel.getByLabel(/choose the file/i).setInputFiles({
    name: 'customers.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
  const table = panel.getByRole('table', { name: 'First rows to import' });
  await expect(table).toContainText('בית Excel Customer');
  await expect(table).toContainText('second@example.test');
});
