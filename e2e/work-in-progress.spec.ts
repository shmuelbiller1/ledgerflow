import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * V-08, BI-05: report 'work-in-progress' (view 'WorkInProgressView'). By hand: price 10,000.00, expected cost 6,000.00,
 * cost 1,500.00 → 25% done, worth 2,500.00; 4,000.00 billed → 1,500.00 billed ahead.
 */
const workspaceId = 'work-in-progress';
const mine = { uid: 'journey-user', workspaceId };
const accounts = [
  { ...mine, id: 'bank', code: '1000', name: 'Operating Bank', type: 'asset', subtype: 'bank', category: 'Cash' }, { ...mine, id: 'income', code: '4000', name: 'Sales', type: 'income', category: 'Income' },
  { ...mine, id: 'timber', code: '5100', name: 'Timber', type: 'expense', category: 'Expense' },
];
const projects = [
  { ...mine, id: 'ramp', name: 'Boat ramp', status: 'active', type: 'general', budgetCents: 600_000, dimensions: [], createdAt: '2026-01-02', metadata: { agreedPriceCents: 1_000_000 } },
  { ...mine, id: 'fence', name: 'Garden fence', status: 'active', type: 'general', budgetCents: 0, dimensions: [], createdAt: '2026-01-02' },
];
const entry = (id: string, lines: Array<[string, number]>) => ({ ...mine, id, date: '2026-02-10', description: id, currency: 'USD', status: 'posted', totalAmountCents: 1, createdAt: '2026-02-10T00:00:00Z',
  lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents, dimensions: { project: 'ramp' } })) });
const transactions = [entry('Deposit', [['bank', 400_000], ['income', -400_000]]), entry('Boards', [['timber', 150_000], ['bank', -150_000]])];

for (const width of [1280, 390]) {
  test(`the work in progress of a project at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: { accounts, transactions, projects },
      mounts: [{ module: '/src/areas/work/ui/WorkInProgressView.tsx', props: { endDate: '2026-03-31' } }],
    });
    const row = page.getByRole('table', { name: 'Work in progress by project' }).getByRole('row', { name: /^Boat ramp/ });
    await expect(row).toContainText('25.0%');
    await expect(row).toContainText('$2,500.00');
    await expect(row).toContainText('$1,500.00 Billed ahead of the work');
    await page.getByRole('button', { name: /what Boat ramp was spent on/ }).click();
    await expect(page.getByRole('listitem').filter({ hasText: '5100 Timber' })).toContainText('$1,500.00');
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/wip-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}
