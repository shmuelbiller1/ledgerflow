import { test, expect } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';
import { seedDemoWorkspace } from './helpers/demoWorkspaceSeeder';

// EU-C2: fifty guesses in To review, accepted with the keyboard only — J/K move, A accepts and moves on,
// C and L are there to change the account and set a label (the unit test covers what those choices file).
test('EU-C2: fifty guesses are reviewed from the keyboard only', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
  const books = seedDemoWorkspace('guest');
  const guesses = Array.from({ length: 50 }, (_, i) => ({
    id: `tx_guess_${i}_guest`,
    uid: 'usr_demo',
    workspaceId: 'guest',
    date: '2026-10-01',
    description: `Corner ${i} lunch`,
    payee: `Corner ${i}`,
    totalAmountCents: 1500,
    currency: 'USD',
    status: 'draft',
    type: 'expense',
    createdAt: '2026-10-01T00:00:00Z',
    lines: [
      { accountId: books.accounts[4].id, accountName: books.accounts[4].name, amountCents: 1500 },
      { accountId: books.accounts[0].id, accountName: books.accounts[0].name, amountCents: -1500 },
    ],
  }));
  await installSmallSample(page, false, {
    transactions: Object.fromEntries([...books.transactions, ...guesses].map(row => [row.id, row])),
  });
  // The sample company has no live server: the batch save answers 200 and the inbox patches its own
  // rows, the same shape the unit test drives through a mocked fetch.
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));

  await page.goto('/#inbox');
  const rows = page.locator('[data-review-row]');
  await expect(rows).toHaveCount(50, { timeout: 20_000 });

  // keyboard only: focus the first row once, then every accept and every move is a key press
  await rows.first().focus();
  for (let remaining = 50; remaining >= 1; remaining -= 1) {
    await page.keyboard.press('a');
    await expect(rows).toHaveCount(remaining - 1);
  }
  await expect(page.getByRole('heading', { name: 'Inbox Zero' })).toBeVisible();
});
