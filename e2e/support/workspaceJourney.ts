import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { mountJourney, remountJourney, setLedgerField } from './journeyFixture';
import { stockJourneyServer } from './stockJourneyServer';
import { openTool } from './openTool';

/** Shared helpers for UI-only journeys that sign into a fresh isolated test workspace. */
export type WorkspaceServer = Awaited<ReturnType<typeof stockJourneyServer>>;

export interface OpenFreshAppOptions {
  emptyBooks?: boolean;
  /** Extra setup before the workspace is seeded (for example a fixed clock in older journeys). */
  beforeMount?: (page: Page) => Promise<void>;
  onPageError?: (message: string) => void;
}

const exactButton = (root: Page | Locator, name: string | RegExp) => root.getByRole('button', { name, exact: true });

/** Signs in as owner of a new isolated workspace in the local test Postgres and opens the real app shell. */
export async function openFreshApp(page: Page, workspaceId: string, options: OpenFreshAppOptions = {}) {
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  page.setDefaultTimeout(10_000);
  await options.beforeMount?.(page);
  const server = await stockJourneyServer(workspaceId, { emptyBooks: options.emptyBooks ?? true });
  await mountJourney(page, { workspaceId, ledger: await server.ledger(), mounts: [] });
  if (options.onPageError) page.on('pageerror', error => options.onPageError!(error.message));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, {
      method: req.method(),
      headers: req.headers(),
      data: req.postDataBuffer() ?? undefined,
    });
    await route.fulfill({ response });
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setSidebarOpen(innerWidth >= 1024);
    document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
  });
  // The full app mounts the feedback widget beside the shell (App.tsx), so the same background mount is kept.
  await remountJourney(page, [
    { module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' },
    { module: '/src/components/support/FeedbackWidget.tsx' },
    { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster', props: { position: 'top-right', richColors: true, closeButton: true } },
  ]);
  return server;
}

/** Runs a fresh-workspace journey at desktop size and always closes the disposable server. */
export async function withFreshWorkspace(
  page: Page,
  workspaceId: string,
  body: (context: { server: WorkspaceServer; main: Locator }) => Promise<void>,
  options: OpenFreshAppOptions & { viewport?: { width: number; height: number } } = {},
): Promise<void> {
  await page.setViewportSize(options.viewport ?? { width: 1280, height: 900 });
  const server = await openFreshApp(page, workspaceId, options);
  try {
    await body({ server, main: page.locator('#main-content') });
  } finally {
    await server.close();
  }
}

/** The store update a live subscription would deliver after the server took the change. */
export async function refresh(page: Page, server: WorkspaceServer) {
  await server.refresh(page);
  await setLedgerField(page, 'payments', await server.all('payments' as never));
  await setLedgerField(page, 'bankLines', await server.all('bankLines'));
}

/** Runs a UI action and waits until the server answers it, then refreshes the local store. */
export async function waitResponse(page: Page, server: WorkspaceServer, method: string, path: string, action: () => Promise<void>) {
  const [reply] = await Promise.all([
    page.waitForResponse(res => res.request().method() === method && new URL(res.url()).pathname.endsWith(path)),
    action(),
  ]);
  if (reply.status() !== 200) throw new Error(`${method} ${path} answered ${reply.status()}: ${await reply.text()}`);
  await refresh(page, server);
  return reply;
}

export const setDesktopViewport = (page: Page) => page.setViewportSize({ width: 1280, height: 900 });
export const todayISO = () => new Date().toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Opens a tool the way a person would, and waits until the screen's data is ready. */
export async function openScreenAndWaitForData(page: Page, tool: string, data: Locator): Promise<Locator> {
  const main = page.locator('#main-content');
  await openTool(page, tool);
  await data.waitFor({ state: 'visible', timeout: 15_000 });
  return main;
}

/** Creates an invoice through the visible Sales screen and waits for its server command. */
export async function createInvoiceAndWait(
  page: Page,
  server: WorkspaceServer,
  { action, description, rate }: { action: 'send' | 'draft'; description: string; rate: string },
) {
  const main = await openScreenAndWaitForData(page, 'Sales', exactButton(page.locator('#main-content'), 'Invoices'));
  await expect(exactButton(main, 'Invoices')).toBeVisible({ timeout: 15_000 });
  await exactButton(main, 'Invoices').click();
  await exactButton(main, 'Add Invoice').click();
  const dialog = page.getByRole('dialog', { name: 'New invoice', exact: true });
  await expect(dialog).toBeVisible();
  const date = todayISO();
  await dialog.locator('#inv-customer').fill('Acme');
  await dialog.locator('#inv-date').fill(date);
  await dialog.locator('#inv-due-date').fill(addDays(date, 30));
  await dialog.locator('#inv-item-desc-0').fill(description);
  await dialog.locator('#inv-item-qty-0').fill('1');
  await dialog.locator('#inv-item-rate-0').fill(rate);
  await dialog.locator('#inv-item-acc-0').fill('Sales');
  await expect(dialog.getByText(`$${Number(rate).toFixed(2)}`).first()).toBeVisible();
  const reply = await waitResponse(page, server, 'POST', '/commands/invoice.create', () =>
    exactButton(dialog, action === 'send' ? 'Send Invoice' : 'Save Draft').click());
  await expect(dialog).toHaveCount(0);
  const answer = await reply.json() as { data?: { documentId?: string; documentNumber?: string } };
  const createdId = answer.data?.documentId;
  const createdNumber = answer.data?.documentNumber;
  const created = (await server.all('invoices')).find(invoice =>
    (createdId ? invoice.id === createdId : false) || (createdNumber ? invoice.number === createdNumber : false));
  if (!created) {
    throw new Error(`invoice.create returned no invoice matching id ${createdId || '(none)'} or number ${createdNumber || '(none)'}`);
  }
  return created;
}

/** Pays part of an invoice through the visible payment dialog and waits for the saving response. */
export async function recordPartialPayment(page: Page, server: WorkspaceServer, invoiceId: string, amount = '100') {
  const main = page.locator('#main-content');
  const paymentLabel = 'Record a payment';
  await exactButton(main, paymentLabel).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: paymentLabel })).toBeVisible();
  await dialog.locator('#pay-amount').fill(amount);
  await dialog.locator('#pay-deposit-acc').selectOption({ index: 0 });
  await exactButton(dialog, 'Apply to oldest first').click();
  await expect(dialog.locator(`#alloc-${invoiceId}`)).toHaveValue(Number(amount).toFixed(2));
  await waitResponse(page, server, 'POST', '/api/v1/payments', () => exactButton(dialog, 'Record & Post Payment').click());
  await expect(dialog).toHaveCount(0);
}

/** Adds one quick journal entry through the entries screen. */
export async function addQuickEntry(page: Page, server: WorkspaceServer, input: { date: string; description: string; amount: string; category?: string }) {
  const main = page.locator('#main-content');
  const group = main.getByRole('group', { name: 'Add an entry' });
  await expect(group).toBeVisible();
  await group.getByLabel('Entry date').fill(input.date);
  await group.getByLabel('What was it').fill(input.description);
  await group.getByLabel('Amount').fill(input.amount);
  await group.getByLabel('Category').selectOption({ label: input.category || '6000 · Operating Expense' });
  await waitResponse(page, server, 'POST', '/api/v1/transactions', () => exactButton(group, 'Add the entry').click());
}

/** Starts a download from a visible button and waits for the browser to receive it. */
export async function startDownload(page: Page, trigger: Locator): Promise<Download> {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  return download;
}
