import { installSmallSample } from './helpers/sampleFixture';
import { openTool } from './support/openTool';
import { mountJourney, remountJourney } from './support/journeyFixture';
import { test, expect, type Page } from '@playwright/test';

/**
 * The transaction list on a normal desktop screen: rows are drawn (the list was 0 px high), the
 * header fits on one line (the layout was one column short), the footer's balance check is right,
 * and a column switched off in the Columns menu stays off after a reload (I-13).
 */
async function openAllTransactions(page: Page) {
  await openTool(page, 'Transactions');
  await page.locator('[data-testid="filtered-totals-bar"]').waitFor({ timeout: 15000 });
  // no saved view is switched on at the start (one used to be, hiding most entries)
  await expect(page.locator('button[aria-pressed="true"]')).toHaveCount(0);
  const clear = page.getByRole('button', { name: 'Clear All' });
  if (await clear.isVisible()) await clear.click({ force: true });
}

test.describe('Transaction list', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
    });
    await installSmallSample(page);
    await page.goto('/');
    await page.waitForSelector('text="Overview"', { timeout: 15000 });
    const cookies = page.getByRole('button', { name: 'Essential Only' });
    if (await cookies.isVisible()) await cookies.click();
  });

  test('rows are drawn, the header is one line, balanced books say so', async ({ page }) => {
    await openAllTransactions(page);
    await expect(page.locator('[data-testid="tx-amount"]')).toHaveCount(2);
    expect((await page.getByTestId('tx-header').boundingBox())!.height).toBeLessThan(70);
    await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
  });

  test('the search is in the address and a shared link opens it (I-17)', async ({ page }) => {
    await page.goto('/?search=Acme#transactions');
    await page.locator('[data-testid="filtered-totals-bar"]').waitFor({ timeout: 15000 });
    await expect(page.getByRole('textbox', { name: /^(Search within view|Search entries)/ })).toHaveValue('Acme');
    await page.getByRole('textbox', { name: /^(Search within view|Search entries)/ }).fill('AWS');
    await expect.poll(() => new URL(page.url()).searchParams.get('search')).toBe('AWS');
  });

  // #104 in a real browser: the grid is one keyboard region, the highlight starts from the
  // keyboard alone, the live region names the column (not the stored field id), the cell editor
  // hands focus back when it closes, and Tab still leaves the grid.
  test('the keyboard walks the grid, the cell editor gives focus back, and Tab leaves', async ({ page }) => {
    await openAllTransactions(page);
    const region = page.getByRole('region', { name: 'Transaction list' });
    const live = region.getByRole('status');
    await region.focus();
    await page.keyboard.press('ArrowDown');
    await expect(live).toHaveText(/^Row 1 of 2, Date column: /);
    // the date cell has no inline editor: Enter must not leave the grid stuck in edit mode
    await page.keyboard.press('Enter');
    await expect(region).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(live).toHaveText(/^Row 1 of 2, Description column: /);
    await page.keyboard.press('Enter');
    const editor = page.getByLabel('Transaction description');
    await expect(editor).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(region).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(region).not.toBeFocused();
  });

  test('a column switched off stays off after a reload', async ({ page }) => {
    await openAllTransactions(page);
    await expect(page.getByRole('button', { name: 'Filter by project' })).toBeAttached();
    await page.getByRole('button', { name: /^Columns$/ }).click();
    await page.getByLabel('Project', { exact: true }).uncheck();
    await expect(page.getByRole('button', { name: 'Filter by project' })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main navigation', exact: true })).toBeVisible();
    await openAllTransactions(page);
    await expect(page.getByRole('button', { name: 'Filter by project' })).toHaveCount(0);
    await expect(page.locator('[data-testid="tx-amount"]')).toHaveCount(2);
  });
});

const JOURNAL_WORKSPACE = 'appwalk-journal-totals';
const JOURNAL_ACCOUNTS = [
  { id: 'journal-bank', uid: 'journey-user', workspaceId: JOURNAL_WORKSPACE, code: '1000', name: 'Checking', type: 'asset', category: 'Cash', balanceCents: 0 },
  { id: 'journal-sales', uid: 'journey-user', workspaceId: JOURNAL_WORKSPACE, code: '4000', name: 'Sales', type: 'income', category: 'Revenue', balanceCents: 0 },
  { id: 'journal-expense', uid: 'journey-user', workspaceId: JOURNAL_WORKSPACE, code: '6000', name: 'Operating Expense', type: 'expense', category: 'Expense', balanceCents: 0 },
];
const journalEntry = (id: string, description: string, date: string, lines: Array<{ accountId: string; amountCents: number }>, extra: Record<string, unknown> = {}) => ({
  id, uid: 'journey-user', workspaceId: JOURNAL_WORKSPACE, description, date, status: 'completed', type: 'actual', totalAmountCents: Math.abs(lines[0].amountCents), currency: 'USD', lines, ...extra,
});
const JOURNAL_TRANSACTIONS = [
  journalEntry('normal-sale', 'Fictional normal sale', '2026-04-10', [{ accountId: 'journal-bank', amountCents: 12000 }, { accountId: 'journal-sales', amountCents: -12000 }]),
  journalEntry('normal-expense', 'Fictional normal expense', '2026-04-11', [{ accountId: 'journal-expense', amountCents: 3000 }, { accountId: 'journal-bank', amountCents: -3000 }]),
  journalEntry('big-sale', 'Fictional big sale to reverse', '2026-04-12', [{ accountId: 'journal-bank', amountCents: 500000 }, { accountId: 'journal-sales', amountCents: -500000 }]),
  journalEntry('big-reversal', 'Reversal of fictional big sale', '2026-04-13', [{ accountId: 'journal-bank', amountCents: -500000 }, { accountId: 'journal-sales', amountCents: 500000 }], { type: 'reversal', metadata: { isReversal: true, reversesTxId: 'big-sale' } }),
];

test('Journal Entries In/Out totals follow Effective activity and All activity when a big entry is reversed', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
  const { errors } = await mountJourney(page, {
    workspaceId: JOURNAL_WORKSPACE,
    ledger: { accounts: JOURNAL_ACCOUNTS, transactions: JOURNAL_TRANSACTIONS },
    mounts: [],
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setSidebarOpen(true);
    useUIStore.setState({ activeTab: 'transactions' });
    document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
  });
  await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);
  await openTool(page, 'Transactions');
  await expect(page.getByRole('heading', { name: 'Journal Entries' })).toBeVisible({ timeout: 15_000 });

  const totals = page.locator('[data-testid="filtered-totals-bar"]');
  await expect(totals).toBeVisible();
  const inflow = totals.locator('[data-testid="filtered-inflow"]');
  const outflow = totals.locator('[data-testid="filtered-outflow"]');
  const effective = totals.getByRole('radio', { name: 'Effective activity' });
  const all = totals.getByRole('radio', { name: 'All activity' });

  await expect(effective).toHaveAttribute('aria-checked', 'true');
  await expect(inflow).toContainText('+$120.00');
  await expect(outflow).toContainText('-$30.00');

  await all.click();
  await expect(all).toHaveAttribute('aria-checked', 'true');
  await expect(inflow).toContainText('+$5,120.00');
  await expect(outflow).toContainText('-$5,030.00');
  expect(errors).toEqual([]);
});
