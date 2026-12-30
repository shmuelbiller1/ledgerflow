import { test, expect, type Locator } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney, remountJourney } from './support/journeyFixture';
import { stockJourneyServer } from './support/stockJourneyServer';
import { tabTo } from './support/tabTo';

/**
 * #1333 P0.3 — a fresh account's own journey through the estimate flow: ordinary Sales
 * navigation (no direct hash, no screen mounted by itself), then
 *
 *   create an estimate → convert it to a draft invoice → open that invoice and check it, and
 *   a second estimate → order → invoiced in two parts (25% then the rest).
 *
 * What each step pins:
 *  - create: the Estimates sub-tab's form writes the estimate the server keeps — number,
 *    customer, lines as quantity × rate, total, workspace currency.
 *  - convert: one `estimate.convert` request makes the draft invoice — same customer, the
 *    same lines (2 × $150.00 = $300.00), same currency — the server links it back through
 *    `metadata.convertedFromEstimateId/Number`, and the estimate flips to `converted`.
 *  - open: the row's "Open invoice" reaches `#sales/invoice/<id>`, and the record page shows
 *    the customer, the line, "Qty 2 × $150.00", the line amount and the invoice total in USD.
 *  - order: the second estimate becomes an order keeping the customer's PO reference, is
 *    invoiced at 25% and then for the rest — two draft invoices that add up to the order,
 *    the flip to `converted` only when nothing is left, and the row's own invoice link
 *    opening the last part's record.
 *
 * The journey signs in as the workspace owner. The role gate itself (an owner/accountant/
 * bookkeeper may convert, a viewer may not) is pinned by src/tests/estimate-convert-command.test.ts
 * and the roles test on estimate.convert — this journey preserves those permissions by
 * running through the same commands and routes a real user does.
 *
 * Runs only with the isolated test Postgres (LF_TEST_DATABASE_URL + db:test-setup), which the
 * CI browser jobs provide; locally it skips instead of touching any shared database.
 */
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

test('a fresh account: estimate → draft invoice, and an order invoiced in two parts', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));

  const workspaceId = `estimate-lifecycle-${randomUUID()}`;
  const server = await stockJourneyServer(workspaceId);
  try {
    const { errors } = await mountJourney(page, { workspaceId, ledger: await server.ledger(), mounts: [] });
    await page.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url());
      const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, {
        method: req.method(), headers: req.headers(), data: req.postDataBuffer() ?? undefined,
      });
      await route.fulfill({ response });
    });
    // App normally supplies the full-height shell and initial responsive sidebar state before
    // mounting RootLayout. Set those once; all subsequent navigation happens through its UI.
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/useUIStore.ts');
      useUIStore.getState().setSidebarOpen(innerWidth >= 1024);
      document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
    });
    await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);

    const button = (name: string | RegExp, root: Locator = page.locator('body')) => root.getByRole('button', { name, exact: true });
    const press = async (target: Locator, backwards = false) => {
      await tabTo(page, target, backwards); await page.keyboard.press('Enter');
    };
    const typeIn = async (target: Locator, value: string) => {
      await tabTo(page, target); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.insertText(value);
      await expect(target).toHaveValue(value);
    };
    const submit = async (control: Locator, path: string) => {
      await tabTo(page, control);
      const [reply] = await Promise.all([
        page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith(path)),
        page.keyboard.press('Enter'),
      ]);
      expect(reply.status(), path).toBe(200);
      return reply;
    };
    const main = page.locator('#main-content');
    const dialog = page.getByRole('dialog');
    const row = (text: string | RegExp) => main.getByRole('row').filter({ hasText: text });

    // A new workspace owns nothing yet — the fresh account this journey starts from.
    expect(await server.all('estimates')).toEqual([]);
    expect(await server.all('invoices')).toEqual([]);

    // Ordinary navigation: the menu category → Sales → the tabs inside it.
    const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
    const salesTopic = nav.locator('summary').filter({ hasText: 'Sales' });
    if (await salesTopic.locator('..').getAttribute('open') === null) {
      await tabTo(page, salesTopic); await page.keyboard.press('Enter');
    }
    await press(nav.locator('[data-reorder-item="sales"]'));
    await expect(main).toBeVisible();

    // The customer the estimates are booked against, created through the Customers tab.
    // Sales loads lazily; wait for its sub-tab row before reaching for Customers.
    await expect(button('Customers', main)).toBeVisible({ timeout: 15_000 });
    await press(button('Customers', main));
    await press(button('Add Customer', main));
    await expect(dialog.locator('[name="partyName"]')).toBeFocused();
    await page.keyboard.type('Acme Corp');
    await typeIn(dialog.getByLabel('Email Address'), 'estimate-journey@example.test');
    await submit(button('Save Customer', dialog), '/commands/customer.create');
    await expect(dialog).toHaveCount(0);
    // the journey server seeds its own sample customer ("Acme"); count the one this journey made
    const customers = (await server.all('customers')).filter(c => c.name === 'Acme Corp');
    expect(customers, 'exactly the customer this journey created').toHaveLength(1);
    expect(customers[0].email).toBe('estimate-journey@example.test');
    await server.refresh(page);

    // — Create: the Estimates sub-tab's own form. —
    await press(button('Estimates', main));
    await expect(main.getByText('No estimates yet')).toBeVisible();
    await press(button('New Estimate', main));
    const form = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
    await expect(form).toBeVisible();
    await form.getByLabel('Customer *').selectOption({ label: 'Acme Corp' });
    await typeIn(form.getByLabel('Description / Project Scope'), 'Website redesign');
    await press(button('Add lines (items, quantities, prices)', form));
    await typeIn(form.getByLabel('Item or description, line 1'), 'Design');
    await typeIn(form.getByLabel('Quantity, line 1'), '2');
    await typeIn(form.getByLabel(/^Price, line 1/), '150');
    await expect(form.getByText('$300.00').first()).toBeVisible();
    await submit(button('Save Estimate', form), '/commands/estimate.save');
    await expect(form, 'the form closes once the estimate is written').toHaveCount(0);

    const estimates = await server.all('estimates');
    expect(estimates).toHaveLength(1);
    const est1 = estimates[0];
    expect(est1).toMatchObject({
      number: expect.any(String),
      customerId: customers[0].id,
      customerName: 'Acme Corp',
      amountCents: 30000,
      currency: 'USD',
      status: 'draft',
    });
    expect(est1.number, 'the series allocated a number').toBeTruthy();
    expect(est1.lines).toMatchObject([
      { description: 'Design', quantity: 2, unitPriceCents: 15000, amountCents: 30000 },
    ]);
    await server.refresh(page);
    const est1Row = row(est1.number!);
    await expect(est1Row).toBeVisible();
    await expect(est1Row.getByText('quote', { exact: true })).toBeVisible();

    // — Convert: one estimate.convert request drafts the invoice and links it back. —
    await submit(button('Convert to invoice', est1Row), '/commands/estimate.convert');
    const invoices1 = await server.all('invoices');
    expect(invoices1).toHaveLength(1);
    expect(invoices1[0]).toMatchObject({
      status: 'draft',
      amountCents: 30000,
      currency: 'USD',
      customerId: customers[0].id,
      metadata: { convertedFromEstimateId: est1.id, convertedFromEstimateNumber: est1.number },
    });
    await server.refresh(page);
    await expect((await server.all('estimates'))[0], 'the quote is spent once converted').toMatchObject({ status: 'converted' });

    // — Open: the row's own link lands on the record page, which shows what was billed. —
    const openDraft = button(`Open the draft invoice for estimate ${est1.number}`, main);
    await expect(openDraft).toBeVisible();
    await press(openDraft);
    await expect(page).toHaveURL(new RegExp(`#sales/invoice/${invoices1[0].id}$`));
    await expect(main.getByRole('heading', { name: `Invoice ${invoices1[0].number}` })).toBeVisible();
    await expect(main.getByText('Acme Corp').first()).toBeVisible();
    await expect(main.getByText('Design').first()).toBeVisible();
    await expect(main.getByText('Qty 2 × $150.00')).toBeVisible();
    await expect(main.getByText('Invoice total')).toBeVisible();
    await expect(main.getByText('$300.00').first()).toBeVisible(); // USD, the workspace currency
    await press(button('Back to invoices', main));
    await expect(row(invoices1[0].number!)).toBeVisible();

    // — A second estimate becomes an order and is invoiced in two parts. —
    await press(button('Estimates', main));
    await press(button('New Estimate', main));
    const form2 = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
    await form2.getByLabel('Customer *').selectOption({ label: 'Acme Corp' });
    await typeIn(form2.getByLabel(/^Amount/), '400');
    await typeIn(form2.getByLabel('Description / Project Scope'), 'Monthly retainer');
    await submit(button('Save Estimate', form2), '/commands/estimate.save');
    await expect(form2).toHaveCount(0);
    const est2 = (await server.all('estimates')).find(e => e.id !== est1.id)!;
    expect(est2).toMatchObject({ amountCents: 40000, currency: 'USD', status: 'draft' });
    await server.refresh(page);
    const est2Row = row(est2.number!);
    await expect(est2Row).toBeVisible();

    // The customer said yes: keep their PO reference and flip the quote to an order.
    await press(button(`Make it an order: estimate ${est2.number}`, est2Row));
    await typeIn(main.getByLabel(/Customer's reference/), 'PO-77');
    await submit(button('Make it an order', main), '/commands/estimate.status');
    expect((await server.all('estimates')).find(e => e.id === est2.id)).toMatchObject({
      status: 'accepted',
      // stamped by the server's own clock (a full ISO timestamp), not the frozen browser date
      orderedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      customerReference: 'PO-77',
    });
    await server.refresh(page);
    await expect(est2Row.getByText('Customer ref PO-77')).toBeVisible();

    // First part: 25% of $400.00 = $100.00, as its own draft invoice.
    await press(button(`Invoice order ${est2.number}`, est2Row));
    await expect(dialog.getByRole('heading', { name: `Invoice order ${est2.number}` })).toBeVisible();
    await expect(dialog.getByText(/order of \$400\.00 · invoiced \$0\.00/)).toBeVisible();
    await dialog.getByLabel('A percentage of the order').check();
    // exact: the radio's label "A percentage of the order" also contains this phrase
    await typeIn(dialog.getByLabel('Percentage of the order', { exact: true }), '25');
    const part1Button = button('Create $100.00 invoice', dialog);
    await expect(part1Button).toBeEnabled();
    await submit(part1Button, '/commands/estimate.convert');
    await expect(dialog, 'the dialog closes once the part invoice exists').toHaveCount(0);
    const afterPart1 = await server.all('invoices');
    expect(afterPart1).toHaveLength(2);
    const part1 = afterPart1.find(i => i.amountCents === 10000)!;
    expect(part1).toMatchObject({
      status: 'draft',
      currency: 'USD',
      metadata: { convertedFromEstimateId: est2.id, convertedFromEstimateNumber: est2.number },
    });
    expect((await server.all('estimates')).find(e => e.id === est2.id)!.status, 'a part does not finish the order').toBe('accepted');
    await server.refresh(page);

    // Rest: $300.00 — this part finishes the order, which then flips to converted.
    await press(button(`Invoice order ${est2.number}`, est2Row));
    await expect(dialog.getByText(/invoiced \$100\.00/)).toBeVisible();
    const restButton = button('Create $300.00 invoice', dialog);
    await expect(restButton).toBeEnabled();
    await submit(restButton, '/commands/estimate.convert');
    await expect(dialog).toHaveCount(0);

    const invoices2 = await server.all('invoices');
    expect(invoices2).toHaveLength(3);
    const parts = invoices2
      .filter(i => i.metadata?.convertedFromEstimateId === est2.id)
      .sort((a, b) => a.amountCents - b.amountCents);
    expect(parts.map(i => i.amountCents), 'two parts add up to the whole order').toEqual([10000, 30000]);
    expect(parts.every(i => i.status === 'draft' && i.currency === 'USD')).toBe(true);
    const est2Done = (await server.all('estimates')).find(e => e.id === est2.id)!;
    expect(est2Done.status, 'the order flips only when nothing is left to invoice').toBe('converted');
    await server.refresh(page);

    await expect(est2Row.getByText('invoiced', { exact: true })).toBeVisible();
    await expect(est2Row.getByText(/Invoiced \$400\.00/)).toBeVisible();
    await expect(button(`Invoice order ${est2.number}`, est2Row), 'nothing is left to invoice').toHaveCount(0);
    await expect(est2Row.getByText('left to invoice')).toHaveCount(0);

    // The row's own invoice link opens the record of the part that finished the order.
    await press(button(parts[1].number!, est2Row));
    await expect(page).toHaveURL(new RegExp(`#sales/invoice/${parts[1].id}$`));
    await expect(main.getByRole('heading', { name: `Invoice ${parts[1].number}` })).toBeVisible();

    expect(errors, 'the journey ran without a single page error').toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('estimate-lifecycle-journey.png'), fullPage: true });
  } finally {
    await server.close();
  }
});
