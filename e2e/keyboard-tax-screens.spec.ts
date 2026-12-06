import { test, expect, type Page, type Locator } from '@playwright/test';
import { openComparison } from './support/comparisonReportFixture';
import { captured, type JourneyMount } from './support/journeyFixture';
import { tabTo } from './support/tabTo';

/**
 * C-52 in Chromium (src/tests/AGENTS.md sends keyboard navigation to the browser, not jsdom):
 * the three tax screens take focus through the browser's real Tab order — not a programmatic
 * .focus() — and answer keyboard activation. The jsdom helper in
 * src/tests/helpers/accessibility.ts proves every control is focusable (and now rejects a
 * tabindex="-1" trap); this proves the tab order itself visits every stop, in DOM order,
 * without skipping, and that Enter/arrow keys drive the controls.
 */

function focusableIn(page: Page, scope: string): Locator {
  return page.locator([
    `${scope} button:not([disabled]):visible`,
    `${scope} input:not([disabled]):visible`,
    `${scope} select:not([disabled]):visible`,
    `${scope} textarea:not([disabled]):visible`,
    `${scope} a[href]:visible`,
    `${scope} summary:visible`,
    `${scope} [tabindex]:not([tabindex="-1"]):visible`,
  ].join(', '));
}

/** Walk the browser's actual tab order over `scope`: every collected stop once, then the end —
 * an in-page wrap back to the start, or focus leaving the page's controls for the browser chrome
 * after the last stop. Repeats and gaps fail; both legitimate endings pass. */
async function walkTabOrder(page: Page, scope: string, minStops: number): Promise<void> {
  const focusable = focusableIn(page, scope);
  const count = await focusable.count();
  expect(count, `${scope} exposes at least ${minStops} keyboard stops`).toBeGreaterThanOrEqual(minStops);
  const indexOfActive = () =>
    focusable.evaluateAll(elements => elements.findIndex(element => element === document.activeElement));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Tab');
  const startIndex = await indexOfActive();
  expect(startIndex, 'the first Tab lands on a collected control').toBeGreaterThanOrEqual(0);

  const visited = new Set<number>([startIndex]);
  await expect(focusable.nth(startIndex), 'tab stop 1').toBeFocused();
  let currentIndex = startIndex;
  let ended: 'wrap' | 'left' | null = null;
  while (ended === null) {
    let nextIndex = currentIndex;
    // Native date inputs may swallow a Tab for an internal sub-control without moving activeElement.
    for (let attempt = 0; attempt < 4 && nextIndex === currentIndex; attempt += 1) {
      await page.keyboard.press('Tab');
      nextIndex = await indexOfActive();
    }
    if (nextIndex === -1) {
      ended = 'left';
      break;
    }
    if (nextIndex === startIndex) {
      // A genuine wrap leaves a different stop to come back to the first. Same-control means
      // focus never moved — a trapped control failing the walk, not the end of the order.
      expect(currentIndex, 'focus must leave the stop before the order can wrap').not.toBe(startIndex);
      ended = 'wrap';
      break;
    }
    expect(nextIndex, 'Tab stays on collected controls').toBeGreaterThanOrEqual(0);
    expect(visited.has(nextIndex), 'the tab order repeats before the end').toBe(false);
    visited.add(nextIndex);
    await expect(focusable.nth(nextIndex), `tab stop ${visited.size}/${count}`).toBeFocused();
    currentIndex = nextIndex;
  }
  expect(visited.size, 'every collected stop is visited exactly once').toBe(count);
  expect(ended, 'the walk ends by wrapping in-page or by leaving the page controls').not.toBeNull();
}

const seedGuestBook = async (page: Page, ledger: Record<string, unknown>, extra?: Record<string, unknown>): Promise<void> => {
  await page.evaluate(async ({ ledger, extra }) => {
    const { useAuthStore } = await import('/src/stores/useAuthStore.ts');
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
    const wsId = useAuthStore.getState().currentWorkspaceId!;
    const ws = useAuthStore.getState().workspaces.find(w => w.id === wsId)!;
    useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, ...(extra ?? {}) } as typeof ws] });
    const state: Record<string, unknown[]> = {};
    for (const [key, rows] of Object.entries(ledger)) {
      // Every document record carries its workspace, the way the stores receive them from a load.
      state[key] = (rows as Array<Record<string, unknown>>).map(row => (row.workspaceId ? row : { workspaceId: wsId, ...row }));
    }
    useLedgerStore.setState(state as never);
  }, { ledger, extra });
};

test('C-52: tax returns by registration — the real Tab order walks every stop and Enter opens a drill', async ({ page }) => {
  // TaxProfiles is `{ books, labels }` — the books-level profile the seller resolves to.
  const taxProfiles = {
    books: {
      name: 'Books Entity',
      place: { country: 'IL' },
      registrations: [
        { kind: 'vat', number: '515000999', place: { country: 'IL' }, filing: 'monthly' },
        { kind: 'vat', number: '515001000', place: { country: 'IL' }, filing: 'monthly' },
      ],
    },
  };
  const invoices = [{
    id: 'inv-a11y', invoiceNumber: 'INV-1', customerId: 'c1', customerName: 'Buyer', status: 'sent',
    date: '2026-02-10', dueDate: '2026-03-10', currency: 'USD', subtotalCents: 1000, taxCents: 180,
    amountCents: 1180, taxTreatment: 'standard', items: [],
  }];
  const mount: JourneyMount = {
    module: '/src/components/reporting/TaxReturnsByRegistrationView.tsx',
    props: { startDate: '2026-02-01', endDate: '2026-02-28' },
  };
  const { errors } = await openComparison(page, mount, 1280, 'light', 'accountant', { ledger: {} }, async () => {
    await seedGuestBook(page, { invoices }, { taxProfiles });
  });
  await expect(page.getByRole('table').first()).toContainText('Books Entity');
  await walkTabOrder(page, '#root', 4);

  // Activation: Enter on each registration's drill moves the detail heading to that registration.
  const detail = page.getByRole('heading', { level: 3, name: /Books Entity/ });
  await tabTo(page, page.getByRole('button', { name: 'Books Entity · 515000999' }));
  await page.keyboard.press('Enter');
  await expect(detail).toContainText('515000999');
  await tabTo(page, page.getByRole('button', { name: 'Books Entity · 515001000' }));
  await page.keyboard.press('Enter');
  await expect(detail).toContainText('515001000');
  expect(errors).toEqual([]);
});

test('C-52: sales tax by place — the real Tab order walks every stop and Arrow keys drive the country filter', async ({ page }) => {
  const invoices = [{
    id: 'inv-a11y', invoiceNumber: 'INV-45', customerId: 'c1', customerName: 'Austin Buyer', status: 'sent',
    date: '2026-04-10', dueDate: '2026-05-10', currency: 'USD', taxVersion: 2, taxAmountCents: 1650,
    amountCents: 21650, taxTreatment: 'standard',
    metadata: { taxPlace: { country: 'US', state: 'TX', county: 'Travis', city: 'Austin' } },
    items: [],
  }];
  const mount: JourneyMount = {
    module: '/src/components/reporting/SalesTaxByPlaceReportView.tsx',
    props: { startDate: '2026-04-01', endDate: '2026-04-30' },
  };
  const { errors } = await openComparison(page, mount, 1280, 'light', 'accountant', { ledger: {} }, async () => {
    await seedGuestBook(page, { invoices });
  });
  await expect(page.getByText('Austin')).toBeVisible();
  await walkTabOrder(page, '#root', 3);

  // exact: the breakdown region's accessible name ("Sales tax breakdown by country, …") also
  // contains the word, and only the filter select carries the label outright.
  const country = page.getByLabel('Country', { exact: true });
  await tabTo(page, country);
  await expect(country).toHaveValue('ALL');
  await page.keyboard.press('ArrowDown');
  await expect(country).toHaveValue('US');
  expect(errors).toEqual([]);
});

test('C-52: the tax-code suggestion panel — the real Tab order reaches Accept and Enter hands the code back', async ({ page }) => {
  // The journey clock is fixed at 2026-02-28, and suggestTaxCode drops documents dated after
  // `today` — so the history sits just before that date, three matches for the same code.
  const invoices = [
    { id: 'a', date: '2025-11-01', dueDate: '2025-11-01', taxCodeId: 'vat18', customerId: 'c1',
      items: [{ id: 'line-a', itemId: 'i1', description: 'x', quantity: 1, rateCents: 100, amountCents: 100, accountId: 'acc' }] },
    { id: 'b', date: '2025-11-15', dueDate: '2025-11-15', taxCodeId: 'vat18', customerId: 'c1',
      items: [{ id: 'line-b', itemId: 'i1', description: 'x', quantity: 1, rateCents: 100, amountCents: 100, accountId: 'acc' }] },
    { id: 'c', date: '2025-12-01', dueDate: '2025-12-01', taxCodeId: 'vat18', customerId: 'c1',
      items: [{ id: 'line-c', itemId: 'i1', description: 'x', quantity: 1, rateCents: 100, amountCents: 100, accountId: 'acc' }] },
  ];
  const mount: JourneyMount = {
    module: '/src/components/transactions/TaxCodeSuggestionPanel.tsx',
    props: {
      contactId: 'c1',
      itemId: 'i1',
      codes: [{ id: 'vat18', name: 'VAT 18%' }, { id: 'zero', name: 'Zero rate' }],
      onAccept: '__capture:panelAccept',
    },
  };
  const { errors } = await openComparison(page, mount, 1280, 'light', 'accountant', { ledger: {} }, async () => {
    await seedGuestBook(page, { invoices });
  });
  const accept = page.getByRole('button', { name: 'Accept VAT 18%' });
  await expect(accept).toBeVisible();
  await walkTabOrder(page, '#root', 1);
  await tabTo(page, accept);
  await page.keyboard.press('Enter');
  expect((await captured(page, 'panelAccept'))[0]).toEqual(['vat18']);
  expect(errors).toEqual([]);
});
