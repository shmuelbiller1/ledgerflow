import { installSmallSample } from './helpers/sampleFixture';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
  test(`dashboard first screen and searchable settings ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.clock.setFixedTime(new Date('2026-09-30T12:00:00Z'));
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted'); localStorage.setItem('lf_theme', selectedTheme);
    }, theme);
    await installSmallSample(page);
    await page.goto('/#dashboard');
    const overview = page.getByRole('region', { name: 'Dashboard at a glance', exact: true });
    await expect(overview.getByRole('link', { name: /^Cash .* report$/ })).toContainText('$3,000.00');
    await expect(overview.getByRole('link', { name: /^Profit this month .* report$/ })).toContainText('$3,000.00');
    // A guest looks at sample books: nothing here asks them to set anything up (EASY-4).
    await expect(page.getByRole('heading', { name: 'Finish setting up your books', exact: true })).toHaveCount(0);
    const controls = overview.getByRole('link');
    await expect(controls).toHaveCount(5);
    for (const control of await controls.all()) {
      const box = (await control.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(850); expect(Number(box.height.toFixed(3))).toBeGreaterThanOrEqual(44);
    }
    const scan = await new AxeBuilder({ page }).analyze();
    expect(scan.violations.filter(violation => ['serious', 'critical'].includes(violation.impact || ''))).toEqual([]);
    await page.evaluate(async () => {
      const authPath = '/src/stores/useAuthStore.ts';
      const { useAuthStore } = await import(/* @vite-ignore */ authPath) as typeof import('../src/stores/useAuthStore');
      const workspaceId = useAuthStore.getState().currentWorkspaceId || '';
      const storePath = '/src/stores/useLedgerStore.ts', fixturesPath = '/src/tests/fixtures.ts';
      const { useLedgerStore } = await import(/* @vite-ignore */ storePath) as typeof import('../src/stores/useLedgerStore');
      const { makeInvoice, makeBill } = await import(/* @vite-ignore */ fixturesPath) as typeof import('../src/tests/fixtures');
      useLedgerStore.setState({ invoices: [
        makeInvoice({ workspaceId, date: '2026-09-01', amountCents: 50000, amountPaidCents: 15000 }),
        makeInvoice({ workspaceId, id: 'future', date: '2026-10-01', amountCents: 90000 }),
        makeInvoice({ workspaceId, id: 'draft', date: '2026-09-01', status: 'draft', amountCents: 90000 }),
      ], bills: [makeBill({ workspaceId, date: '2026-09-01', amountCents: 24000, amountPaidCents: 4000 })] });
    });
    await expect(overview.getByRole('link', { name: /^Owed to you .* report$/ })).toContainText('$350.00');
    await expect(overview.getByRole('link', { name: /^Owed to you .* report$/ })).toHaveAccessibleName('Owed to you $350.00 report');
    await expect(overview.getByRole('link', { name: /^You owe .* report$/ })).toContainText('$200.00');
    await page.evaluate(async () => {
      const modulePath = '/src/stores/useLedgerStore.ts';
      const { useLedgerStore } = await import(/* @vite-ignore */ modulePath) as typeof import('../src/stores/useLedgerStore');
      useLedgerStore.setState({ truncatedCollections: { invoices: true } });
    });
    await expect(overview.getByText('Unavailable', { exact: true })).toHaveCount(4);
    await expect(page.getByRole('alert').filter({ hasText: 'Incomplete data:' })).toContainText('invoices');
    const range = page.getByLabel(/dashboard date range/i);
    await range.selectOption('custom');
    await page.getByLabel('Dashboard from').fill('2026-10-01');
    await expect(overview.getByText('Choose dates', { exact: true })).toHaveCount(4);
    await expect(overview.locator('[data-summary-report="balance-sheet"]')).toHaveAttribute('aria-disabled', 'true');
    const invalidScan = await new AxeBuilder({ page }).analyze();
    expect(invalidScan.violations.filter(violation => ['serious', 'critical'].includes(violation.impact || ''))).toEqual([]);
    await overview.getByRole('link', { name: 'Open tasks', exact: true }).click();
    await expect(page).toHaveURL(/#tasks$/); await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();
    await page.goto('/#settings');
    const nav = page.getByRole('navigation', { name: 'Settings sections', exact: true });
    const groups = nav.locator('details[data-testid^="settings-group-"]');
    await expect(groups).toHaveCount(5);
    await expect(nav.locator('[data-setting-id]:visible')).toHaveCount(0);
    for (const group of await groups.all()) {
      await expect(group).not.toHaveAttribute('open', '');
      const summary = group.locator(':scope > summary');
      await expect(summary.locator('.lucide-chevron-right')).toBeVisible();
      expect(Number((await summary.boundingBox())!.height.toFixed(3))).toBeGreaterThanOrEqual(44);
    }
    const workspace = nav.locator('details[data-testid="settings-group-workspace"]');
    const workspaceSummary = workspace.locator(':scope > summary');
    await workspaceSummary.focus(); await workspaceSummary.press('Enter');
    await expect(workspace).toHaveAttribute('open', '');
    await expect(workspaceSummary.locator('.lucide-chevron-down')).toBeVisible();
    const appearance = workspace.locator('[data-setting-id="appearance"]');
    await expect(appearance).toBeVisible();
    await appearance.focus(); await appearance.press('Enter');
    await expect(page).toHaveURL(/#settings\/appearance$/);
    const heading = page.getByRole('heading', { name: 'Text Sizing & Font Scale', exact: true });
    await expect(heading).toBeVisible();
    await heading.evaluate(element => { element.setAttribute('data-preserved-draft', 'same-mounted-page'); });
    if (width >= 1024) {
      for (const group of await groups.all()) {
        const open = await group.getAttribute('data-testid') === 'settings-group-workspace';
        if (open) await expect(group).toHaveAttribute('open', '');
        else await expect(group).not.toHaveAttribute('open', '');
      }
      await expect(nav.locator('[data-setting-id]:visible')).toHaveCount(8, 'only the page\'s own group is open');
    } else {
      await expect(nav).toHaveCount(0, 'a phone shows the one page, not the group list');
    }
    const search = page.getByLabel('Search settings', { exact: true });
    await search.fill('tax');
    const results = page.getByRole('navigation', { name: 'Settings sections', exact: true });
    await expect(results.locator('[data-setting-id="tax-profiles"]')).toBeVisible();
    await expect(results.locator('[data-setting-id="appearance"]')).toHaveCount(0);
    await expect(heading).toHaveAttribute('data-preserved-draft', 'same-mounted-page');
    await search.fill('אין התאמה xyz'); await expect(results.getByRole('status')).toContainText('No settings match');
    await expect(heading).toHaveAttribute('data-preserved-draft', 'same-mounted-page');
    await results.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(heading).toHaveAttribute('data-preserved-draft', 'same-mounted-page');
    if (width >= 1024) await expect(groups).toHaveCount(5);
    else await expect(page.getByRole('navigation', { name: 'Settings sections', exact: true })).toHaveCount(0);
    const back = page.getByTestId('settings-back');
    await back.focus(); await back.press('Enter');
    await expect(page).toHaveURL(/#settings$/);
    await expect(page.getByRole('region', { name: /settings$/i })).toHaveCount(0);
    await expect(groups).toHaveCount(5);
    for (const group of await groups.all()) await expect(group).not.toHaveAttribute('open', '');
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeFocused();
    await search.fill('price list import');
    await expect(nav.locator('[data-setting-id="price-list-import"]')).toBeVisible();
    await expect(nav.locator('[data-setting-id="appearance"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
