import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * D-61: a long list draws only the rows near the screen. After "Show all" on a 600-line general ledger
 * account, the table holds about a screenful of rows (not 600), scrolling brings each row in with the
 * right figures, the scroll height still stands for every line, and printing draws all 600.
 * Hand-worked: 600 receipts of USD 1.00 → the running balance of the last line is USD 600.00.
 */

const workspaceId = 'd61-long-lists';
const LINES = 600;
const today = new Date().toISOString().slice(0, 10);
const bank = { id: 'bank', uid: 'journey-user', workspaceId, code: '1000', name: 'Operating Bank', type: 'asset', subtype: 'bank', category: 'Cash' };
const income = { id: 'income', uid: 'journey-user', workspaceId, code: '4000', name: 'Sales', type: 'revenue', category: 'Income' };
const transactions = Array.from({ length: LINES }, (_, i) => {
  const n = String(i + 1).padStart(4, '0');
  return {
    id: `tx-${n}`, uid: 'journey-user', workspaceId, date: today, description: `Receipt ${n}`, reference: `R-${n}`,
    totalAmountCents: 100, currency: 'USD', status: 'posted', // entered one after another: lines of one day stand in that order
    createdAt: `${today}T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
    lines: [{ accountId: bank.id, amountCents: 100 }, { accountId: income.id, amountCents: -100 }],
  };
});

// 'page': the window scrolls; 'panel': a scrolling parent does, as in the app shell
for (const [theme, scroller] of [['light', 'page'], ['dark', 'page'], ['light', 'panel']] as const) test(`D-61: a 600-line ledger draws a screenful, scrolls true and prints whole in ${theme} (${scroller} scrolls)`, async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('ledgerflow-cookie-consent', 'essential'));
  await page.setViewportSize({ width: 1280, height: 900 });
  const { errors } = await mountJourney(page, {
    workspaceId, ledger: { accounts: [bank, income], transactions },
    mounts: [{ module: '/src/components/ledger/GeneralLedgerView.tsx' }],
  });
  if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
  if (scroller === 'panel') await page.addStyleTag({ content: 'html, body { overflow: hidden; height: 100%; } #root { height: 100vh; overflow-y: auto; }' });
  const scrollTo = (y: string) => page.evaluate(([how, panel]) => {
    const body = document.querySelector('[aria-label="General Ledger: Operating Bank"] tbody')!;
    const box = panel ? document.getElementById('root')! : document.documentElement;
    const viewTop = panel ? box.getBoundingClientRect().top : 0;
    const height = panel ? box.clientHeight : window.innerHeight;
    const rect = body.getBoundingClientRect();
    const target = how === 'end' ? rect.bottom - viewTop - height : rect.top - viewTop + rect.height / 2 - 300;
    if (panel) box.scrollTop += target; else window.scrollTo(0, window.scrollY + target);
  }, [y, scroller === 'panel'] as const);

  const region = page.getByRole('region', { name: 'General Ledger: Operating Bank' });
  await expect(region).toBeVisible();
  const rows = region.locator('tbody > tr[data-window-row]');
  const allRows = region.locator('tbody > tr:not([data-window-spacer])');
  // the first page (50) draws as before, without windowing
  await expect(allRows).toHaveCount(50);
  await region.getByRole('button', { name: `Show all ${LINES}` }).click();

  // windowed: a screenful plus overscan, not 600
  await expect.poll(() => rows.count()).toBeGreaterThan(10);
  expect(await rows.count()).toBeLessThan(120);
  expect(await region.locator('table').getAttribute('aria-rowcount')).toBe(String(LINES + 1));

  // the spacers stand for the rows not drawn: the table is about as tall as all 600 rows
  const sizes = await region.evaluate(el => {
    const drawn = el.querySelectorAll('tbody > tr[data-window-row]');
    const first = drawn[0].getBoundingClientRect();
    const last = drawn[drawn.length - 1].getBoundingClientRect();
    return { table: el.querySelector('tbody')!.getBoundingClientRect().height, row: (last.bottom - first.top) / drawn.length };
  });
  expect(sizes.table).toBeGreaterThan(sizes.row * LINES * 0.9);
  expect(sizes.table).toBeLessThan(sizes.row * LINES * 1.1);

  // scroll to the end: the last line comes in, with its running balance worked by hand (600 × 1.00)
  // (the Sales account's card follows, so this is the end of the bank list, not of the page)
  await scrollTo('end');
  const last = region.getByRole('row', { name: /Receipt 0600/ });
  await expect(last).toBeInViewport();
  await expect(last).toContainText('$600.00');
  expect(await rows.count()).toBeLessThan(120);

  // the middle: line 300 with balance 300.00
  await scrollTo('middle');
  const middle = region.getByRole('row', { name: /Receipt 0300/ });
  await expect(middle).toBeInViewport();
  await expect(middle).toContainText('$300.00');

  // printing draws every line; after printing the window comes back
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(allRows).toHaveCount(LINES);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect.poll(() => rows.count()).toBeLessThan(120);
  expect(errors).toEqual([]);
});
