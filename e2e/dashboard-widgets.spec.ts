import { test, expect } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';

for (const width of [1280, 390]) {
  test(`hovering the Cash chart does not move the next row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.clock.setFixedTime(new Date('2026-09-30T12:00:00Z'));
    await page.route('**/api/**', route => route.fulfill({ status: route.request().url().includes('/reports/') ? 401 : 200, json: {} }));
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'essential');
    });
    await installSmallSample(page);
    await page.goto('/#dashboard');
    const dashboard = page.getByRole('region', { name: 'Dashboard widgets' });
    await expect(dashboard).toBeVisible({ timeout: 20_000 });
    const cash = dashboard.getByRole('article', { name: 'Cash', exact: true });
    const chart = cash.getByRole('img', { name: /Cash, last 12 months/ });
    await expect(chart).toBeVisible();
    const nextRowTop = () => page.evaluate(() => {
      const articles = [...document.querySelectorAll('article[aria-label]')];
      const cashArticle = articles.find(article => article.getAttribute('aria-label') === 'Cash');
      if (!cashArticle) return null;
      const cashTop = cashArticle.getBoundingClientRect().top;
      const next = articles
        .filter(article => article.getBoundingClientRect().top > cashTop + 1)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      return next ? next.getBoundingClientRect().top : null;
    });
    await chart.scrollIntoViewIfNeeded();
    const before = await nextRowTop();
    expect(before).not.toBeNull();
    await chart.hover();
    await expect(cash.getByRole('tooltip')).toBeVisible();
    await expect(cash.locator('svg circle, svg rect[fill-opacity="0.12"]')).toHaveCount(1);
    expect(await nextRowTop()).toBe(before);
  });
}

for (const width of [1280, 390]) {
  test(`dashboard dates, keyboard layout controls and report drill-through at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route('**/api/**', route => route.fulfill({ status: route.request().url().includes('/reports/') ? 401 : 200, json: {} }));
    await page.addInitScript(() => { localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true'); });
    await page.goto('/');
    const dashboard = page.getByRole('region', { name: 'Dashboard widgets' });
    await expect(dashboard).toBeVisible();
    await dashboard.getByLabel(/dashboard date range/i).selectOption('custom');
    await dashboard.getByLabel('Dashboard from').fill('2024-02-10'); await dashboard.getByLabel('Dashboard to').fill('2024-02-29');
    const revenue = dashboard.getByRole('article', { name: 'Revenue', exact: true });
    await expect(revenue.getByRole('img')).toHaveCount(1);
    await revenue.getByText('Monthly values', { exact: true }).click(); await expect(revenue.getByRole('table').locator('tbody tr')).toHaveCount(12);
    await dashboard.getByText('Customize widgets', { exact: true }).click();
    const toggle = dashboard.getByRole('checkbox', { name: 'Revenue', exact: true });
    await toggle.focus(); await toggle.press('Space'); await expect(revenue).toHaveCount(0);
    await page.reload(); await dashboard.getByText('Customize widgets', { exact: true }).click(); await expect(toggle).not.toBeChecked();
    const move = dashboard.getByRole('button', { name: 'Move You owe up', exact: true });
    await move.focus(); await move.press('Enter');
    await dashboard.getByRole('button', { name: 'Reset layout', exact: true }).click(); await expect(revenue).toBeVisible();
    await dashboard.getByLabel(/dashboard date range/i).selectOption('custom');
    await dashboard.getByLabel('Dashboard from').fill('2024-02-10'); await dashboard.getByLabel('Dashboard to').fill('2024-02-29');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const target = dashboard.getByLabel(/dashboard date range/i); expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await revenue.getByRole('link').click();
    await expect(page).toHaveURL(/start=2024-02-10.*end=2024-02-29.*#reports/);
    // A-220: the label names the custom range and the same dates print in the workspace's own date
    // style; the ISO values stay in the date fields asserted just below (that is the data, not a label)
    await expect(page.getByText('Custom range · Feb 10, 2024 – Feb 29, 2024', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Select Year')).toHaveValue('2024');
    await expect(page.getByLabel('Reporting period start date')).toHaveValue('2024-02-10');
    await expect(page.getByLabel('Reporting period end date')).toHaveValue('2024-02-29');
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page).not.toHaveURL(/start=/);
  });
}
