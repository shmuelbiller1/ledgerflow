import { test, expect } from '@playwright/test';
import { mountScreen, type FixtureUser } from './helpers/browserMount';
import { seedDemoWorkspace } from './helpers/demoWorkspaceSeeder';

// EU-C2: fifty guesses in To review, accepted with the keyboard only — J/K move, A accepts and moves on,
// C and L are there to change the account and set a label (the unit test covers what those choices file).
// Signed-in books with the request boundary stubbed: the sample company sends nothing to a server, and
// accepting a guess is a server write (POST /api/v1/transactions/batch), so the sample cannot accept it.
const WORKSPACE = 'eu-c2-books';
const USER: FixtureUser = { uid: 'eu-c2-owner', email: 'owner@example.test', displayName: 'EU-C2 Owner' };

test('EU-C2: fifty guesses are reviewed from the keyboard only', async ({ page }) => {
  test.setTimeout(90_000);
  const books = seedDemoWorkspace(WORKSPACE);
  // fifty different merchants: the merchant is the payee's first word, and an accepted guess becomes history
  // for the same merchant, so shared words would move the other guesses out of this list as they are accepted
  const merchants = 'Acorn Birch Cobalt Dahlia Ember Falcon Garnet Harbor Indigo Juniper Kestrel Lantern Meadow Nectar Orchid Pebble Quartz Raven Saffron Thistle Umber Velvet Willow Yarrow Zephyr Amber Bramble Cedar Drift Fennel Glacier Hazel Iris Jasper Kelp Lotus Maple Nimbus Opal Prism Quill Russet Sable Tundra Ursa Vesper Wren Xenon Yonder Zinnia'.split(' ');
  const guesses = merchants.map((merchant, i) => ({
    id: `tx_guess_${i}`,
    uid: USER.uid,
    workspaceId: WORKSPACE,
    date: '2026-10-01',
    description: merchant,
    payee: merchant,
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
  const batches: unknown[] = [];
  await mountScreen(page, {
    fixture: 'eu-c2-inbox-fixture',
    title: 'EU-C2 inbox',
    heading: 'To review',
    user: USER,
    screen: '/src/components/ledger/InboxView.tsx',
    workspace: { id: WORKSPACE, name: 'EU-C2 Books', currency: 'USD' },
    collections: { accounts: books.accounts, transactions: [...books.transactions, ...guesses] },
    loaded: { accounts: true, transactions: true },
    // the batch save answers as the server does: applied, nothing to add
    api: ({ url, method, body }) => {
      if (method === 'POST' && url.includes('/api/v1/transactions/batch')) batches.push(body);
      return {};
    },
  });

  const rows = page.locator('[data-review-row]');
  await expect(rows).toHaveCount(50, { timeout: 20_000 });

  // keyboard only: focus the first row once, then every accept and every move is a key press
  await rows.first().focus();
  for (let remaining = 50; remaining >= 1; remaining -= 1) {
    await page.keyboard.press('a');
    await expect(rows).toHaveCount(remaining - 1);
  }
  await expect(page.getByRole('heading', { name: 'Inbox Zero' })).toBeVisible();
  expect(batches).toHaveLength(50);
});
