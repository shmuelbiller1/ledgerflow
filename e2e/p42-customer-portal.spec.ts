import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * #1333 P4.2 — customer portal and public customer pages, seen as a signed-out visitor.
 *
 * Every API answer is local and fictional. No live site, live database or real customer data is used.
 */

const BUSINESS = 'Harbor & Olive Supply Co.';
const CUSTOMER = 'Beacon Market Group';

const portal = {
  business: BUSINESS,
  customer: CUSTOMER,
  currency: 'USD',
  owedCents: 56036,
  poweredBy: true,
  invoices: [
    { number: 'INV-2026-0001', date: '2026-01-02', dueDate: '2026-02-01', totalCents: 19593, dueCents: 0, currency: 'USD', status: 'paid', payPath: '/i/pay-paid' },
    { number: 'INV-2026-0271', date: '2026-10-02', dueDate: '2026-11-01', totalCents: 70636, dueCents: 56036, currency: 'USD', status: 'overdue', payPath: '/i/pay-open' },
  ],
  quotes: [
    { estimateId: 'q1', number: 'Q-2026-0003', title: 'Warehouse shelving', expiryDate: '2026-11-30', amountCents: 16200, currency: 'USD', state: 'open', canAccept: true, signToken: 'sign-token' },
  ],
};

const invoice = {
  id: 'inv-2026-0271',
  business: BUSINESS,
  number: 'INV-2026-0271',
  date: '2026-10-02',
  dueDate: '2026-11-01',
  customerName: CUSTOMER,
  amountCents: 70636,
  remainingBalanceCents: 56036,
  currency: 'USD',
  status: 'sent',
  paymentToken: 'pay-open',
  payOnline: true,
  bankPayOnline: true,
  howToPay: { text: 'Kite Bank\nAccount 12-345', link: 'https://pay.example/kite' },
  metadata: { memo: 'Owner memo: Café & Co — phase 2' },
};

const estimate = {
  company: BUSINESS,
  number: 'EST-2026-0014',
  date: '2026-10-01',
  expiryDate: '2026-11-01',
  customerName: CUSTOMER,
  currency: 'USD',
  taxCents: 1200,
  amountCents: 16200,
  coverLetter: 'Owner cover letter: Café & Co — exact wording.',
  notes: 'Owner note: Net 30, thank you.',
  state: 'open',
  lines: [{ key: 'line-1', description: 'Warehouse shelving', quantity: 2, amountCents: 15000 }],
};

async function prepareSignedOut(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('lf_language', 'en');
    localStorage.setItem('lf_theme', 'light');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
}

async function expectClearPage(page: Page) {
  const main = page.locator('main');
  await expect(main).toBeVisible({ timeout: 30_000 });
  const text = (await main.innerText()).trim();
  expect(text.length).toBeGreaterThan(20);
  expect(text).not.toMatch(/TypeError|ReferenceError|Cannot read propert|at .*\.(tsx|ts):\d+/);
  expect(text).not.toContain('Something went wrong');
}

/** Move with real Tab presses until the given control has focus, then use Enter. */
async function tabTo(page: Page, target: Locator, { from }: { from?: Locator } = {}) {
  await target.evaluate(el => el.setAttribute('data-p42-kbd-target', '1'));
  if (from) await from.focus();
  for (let presses = 0; presses < 40; presses += 1) {
    await page.keyboard.press('Tab');
    const reached = await page.evaluate(() => document.activeElement?.getAttribute('data-p42-kbd-target') === '1');
    if (reached) return;
  }
  throw new Error('The target control was not reached with Tab');
}

test('P4.2 customer pages: plain links open signed out and show the right company, number and amount; dead links explain themselves', async ({ page }) => {
  test.setTimeout(90_000);
  await prepareSignedOut(page);
  await page.route('**/api/v1/invoices/public/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith('/portal/portal-token')) return route.fulfill({ json: portal });
    if (path.endsWith('/portal/expired-token')) return route.fulfill({ status: 404, json: { status: 'error', message: 'This link is not valid any more. Ask for a new one.' } });
    if (path.endsWith('/pay-open')) return route.fulfill({ json: { invoice } });
    if (path.endsWith('/pay-default')) return route.fulfill({ json: { invoice: { ...invoice, paymentToken: 'pay-default', payOnline: false, metadata: {}, howToPay: undefined } } });
    if (path === '/api/v1/invoices/public/missing-token') return route.fulfill({ status: 404, json: { error: 'Invoice not found' } });
    if (path.endsWith('/estimate/sign-token')) return route.fulfill({ json: { status: 'success', estimate } });
    if (path.endsWith('/estimate/expired-token')) return route.fulfill({ json: { status: 'success', estimate: { ...estimate, state: 'expired' } } });
    if (path.endsWith('/estimate/missing-token')) return route.fulfill({ status: 404, json: { status: 'error', message: 'This link is not valid any more. Ask for a new one.' } });
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  // Customer portal: a plain link, no sign-in, the company, invoice number and amount.
  await page.goto('/c/portal-token', { waitUntil: 'domcontentloaded' });
  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: `Invoices for ${CUSTOMER}`, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText(BUSINESS, { exact: true })).toBeVisible();
  const openRow = main.getByRole('row').filter({ hasText: 'INV-2026-0271' });
  await expect(openRow).toContainText('$706.36');
  await expect(openRow).toContainText('$560.36');
  await expect(page.locator('#auth-email-input')).toHaveCount(0);

  // Public invoice pay page: company, number, owner's memo word for word, and the empty memo default.
  await page.goto('/i/pay-open', { waitUntil: 'domcontentloaded' });
  await expect(main.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText(BUSINESS, { exact: true })).toBeVisible();
  await expect(main.getByText('Beacon Market Group', { exact: true })).toBeVisible();
  await expect(main.getByText('$706.36', { exact: true })).toBeVisible();
  await expect(main.getByText('Owner memo: Café & Co — phase 2', { exact: true })).toBeVisible();
  await expect(main.locator('section[aria-labelledby="how-to-pay"] p').first()).toHaveText('Kite Bank\nAccount 12-345');
  await expect(page.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible();
  await expect(page.locator('#auth-email-input')).toHaveCount(0);

  await page.goto('/i/pay-default', { waitUntil: 'domcontentloaded' });
  await expect(main.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText('Services rendered', { exact: true })).toBeVisible();

  // Public estimate view: company, estimate number, amount, and the owner's own words unchanged.
  await page.goto('/e/sign-token', { waitUntil: 'domcontentloaded' });
  await expect(main.getByRole('heading', { name: 'Estimate EST-2026-0014', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.locator('header').getByText(BUSINESS, { exact: true })).toBeVisible();
  await expect(main.getByText('$162.00', { exact: true })).toBeVisible();
  await expect(main.getByText('Owner cover letter: Café & Co — exact wording.', { exact: true })).toBeVisible();
  await expect(main.getByText('Owner note: Net 30, thank you.', { exact: true })).toBeVisible();
  await expect(page.locator('#auth-email-input')).toHaveCount(0);

  // Dead portal link: clear message in the page.
  await page.goto('/c/expired-token', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('alert')).toContainText('This link is not valid any more. Ask for a new one.');
  await expect(page.getByRole('heading', { name: 'Your invoices', exact: true })).toBeVisible();
  await expectClearPage(page);

  // Dead or cancelled invoice link: clear message, not a stack trace or a blank screen.
  await page.goto('/i/missing-token', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Unable to Load Invoice', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Invoice not found', { exact: true })).toBeVisible();
  await expectClearPage(page);

  // Expired estimate: says it expired and names the company, with no signing form.
  await page.goto('/e/expired-token', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('alert')).toContainText(`This estimate has expired. Ask ${BUSINESS} for a new one.`);
  await expect(page.getByRole('button', { name: 'Sign and accept', exact: true })).toHaveCount(0);
  await expectClearPage(page);

  // Dead estimate link: clear message.
  await page.goto('/e/missing-token', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('alert')).toContainText('This link is not valid any more. Ask for a new one.');
  await expectClearPage(page);
});

test('P4.2 customer portal: selected tabs and action links work by click and by keyboard', async ({ page }) => {
  test.setTimeout(90_000);
  await prepareSignedOut(page);
  await page.route('**/api/v1/invoices/public/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith('/portal/portal-token')) return route.fulfill({ json: portal });
    if (path.endsWith('/pay-open')) return route.fulfill({ json: { invoice } });
    if (path.endsWith('/pay-paid')) return route.fulfill({ json: { invoice: { ...invoice, id: 'inv-2026-0001', number: 'INV-2026-0001', paymentToken: 'pay-paid', status: 'paid', remainingBalanceCents: 0, metadata: { memo: 'Paid in full' } } } });
    if (path.endsWith('/estimate/sign-token')) return route.fulfill({ json: { status: 'success', estimate } });
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  await page.goto('/c/portal-token', { waitUntil: 'domcontentloaded' });
  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: `Invoices for ${CUSTOMER}`, exact: true })).toBeVisible({ timeout: 30_000 });

  const allTab = main.getByRole('button', { name: 'All (2)', exact: true });
  const toPayTab = main.getByRole('button', { name: 'To pay (1)', exact: true });
  const paidTab = main.getByRole('button', { name: 'Paid (1)', exact: true });
  const openRow = main.getByRole('row').filter({ hasText: 'INV-2026-0271' });
  const paidRow = main.getByRole('row').filter({ hasText: 'INV-2026-0001' });

  await expect(allTab).toHaveAttribute('aria-pressed', 'true');
  await expect(toPayTab).toHaveAttribute('aria-pressed', 'false');
  await expect(paidTab).toHaveAttribute('aria-pressed', 'false');
  await expect(openRow).toBeVisible();
  await expect(paidRow).toBeVisible();

  // Click a selected-state tab: the pressed state and the rows follow.
  await toPayTab.click();
  await expect(toPayTab).toHaveAttribute('aria-pressed', 'true');
  await expect(allTab).toHaveAttribute('aria-pressed', 'false');
  await expect(openRow).toBeVisible();
  await expect(paidRow).toHaveCount(0);

  await paidTab.click();
  await expect(paidTab).toHaveAttribute('aria-pressed', 'true');
  await expect(toPayTab).toHaveAttribute('aria-pressed', 'false');
  await expect(paidRow).toBeVisible();
  await expect(openRow).toHaveCount(0);

  // Keyboard on a tab: Tab to it, Enter to use it.
  await allTab.focus();
  await page.keyboard.press('Tab');
  await expect(toPayTab).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toPayTab).toHaveAttribute('aria-pressed', 'true');
  await expect(openRow).toBeVisible();
  await expect(paidRow).toHaveCount(0);

  // Action link by click: opens that invoice's pay page.
  await main.getByRole('link', { name: 'View and pay invoice INV-2026-0271', exact: true }).click();
  await expect(page).toHaveURL(/\/i\/pay-open$/);
  await expect(main.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await expect(main.getByRole('heading', { name: `Invoices for ${CUSTOMER}`, exact: true })).toBeVisible({ timeout: 30_000 });

  // Action link by keyboard: Tab to the estimate link, Enter to open the signing page.
  const reviewLink = main.getByRole('link', { name: 'Review and accept quote Q-2026-0003', exact: true });
  await tabTo(page, reviewLink, { from: main.getByRole('button', { name: 'All (2)', exact: true }) });
  await expect(reviewLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/e\/sign-token$/);
  await expect(main.getByRole('heading', { name: 'Estimate EST-2026-0014', exact: true })).toBeVisible({ timeout: 30_000 });
});

test('P4.2 invoice pay page: action link and pay controls work by click and keyboard; a refused payment says why and stays usable', async ({ page }) => {
  test.setTimeout(90_000);
  await prepareSignedOut(page);
  await page.context().route('https://pay.example/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body><main><h1>Fictional pay page</h1></main></body></html>',
  }));

  const payments: Array<Record<string, unknown>> = [];
  let payCalls = 0;
  await page.route('**/api/v1/invoices/public/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/pay-open/pay')) {
      payCalls += 1;
      const body = request.postDataJSON() as Record<string, unknown>;
      payments.push(body);
      if (payCalls === 1) {
        return route.fulfill({ status: 409, json: { error: 'This business has not set up online payments yet. Contact them to pay this invoice.', code: 'ONLINE_PAYMENTS_NOT_SET_UP' } });
      }
      return route.fulfill({ status: 409, json: { error: 'Bank transfer is not available for this invoice.' } });
    }
    if (path.endsWith('/pay-open')) return route.fulfill({ json: { invoice } });
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  await page.goto('/i/pay-open', { waitUntil: 'domcontentloaded' });
  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText(BUSINESS, { exact: true })).toBeVisible();
  await expect(main.getByText('Owner memo: Café & Co — phase 2', { exact: true })).toBeVisible();

  const payLink = main.getByRole('link', { name: 'Pay at pay.example', exact: true });
  await expect(payLink).toHaveAttribute('href', 'https://pay.example/kite');

  // Action link by click opens the business's payment page in a new tab.
  const clickedPopup = page.waitForEvent('popup');
  await payLink.click();
  const payTab = await clickedPopup;
  await expect(payTab.getByRole('heading', { name: 'Fictional pay page', exact: true })).toBeVisible();
  await payTab.close();

  // Action link by keyboard: Tab from the pay button to the link, Enter to open it.
  const cardButton = main.getByRole('button', { name: 'Pay $560.36 by card', exact: true });
  await cardButton.focus();
  await tabTo(page, payLink);
  await expect(payLink).toBeFocused();
  const enteredPopup = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  const keyTab = await enteredPopup;
  await expect(keyTab.getByRole('heading', { name: 'Fictional pay page', exact: true })).toBeVisible();
  await keyTab.close();

  // Click Pay: the server refusal is shown in plain words and the button works again.
  await cardButton.click();
  await expect.poll(() => payCalls).toBe(1);
  expect(payments[0]).toEqual({ paymentMethod: 'card' });
  await expect(page.getByRole('alert')).toHaveText('This business has not set up online payments yet. Contact them to pay this invoice.');
  await expect(cardButton).toBeEnabled();

  // Keyboard on the pay page: fresh page, Tab to the bank-transfer button, Enter to use it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(main.getByRole('heading', { name: 'Invoice INV-2026-0271', exact: true })).toBeVisible({ timeout: 30_000 });
  const bankButton = main.getByRole('button', { name: 'Bank transfer (ACH)', exact: true });
  await page.keyboard.press('Tab');
  await expect(bankButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => payCalls).toBe(2);
  expect(payments[1]).toEqual({ paymentMethod: 'us_bank_account' });
  await expect(page.getByRole('alert')).toHaveText('Bank transfer is not available for this invoice.');
});

test('P4.2 estimate form: missing fields show errors beside them; a refused signature keeps the typed name; signing then succeeds', async ({ page }) => {
  test.setTimeout(90_000);
  await prepareSignedOut(page);

  const signPosts: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/invoices/public/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/estimate/sign-token/sign')) {
      const body = request.postDataJSON() as Record<string, unknown>;
      signPosts.push(body);
      if (signPosts.length === 1) {
        return route.fulfill({ status: 409, json: { status: 'error', message: 'This estimate was changed after you opened it. Open the page again, read it and sign.' } });
      }
      return route.fulfill({ json: { status: 'success', signedBy: 'Dana Levi', signedAt: '2026-10-10T09:00:00.000Z' } });
    }
    if (path.endsWith('/estimate/sign-token')) return route.fulfill({ json: { status: 'success', estimate } });
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  await page.goto('/e/sign-token', { waitUntil: 'domcontentloaded' });
  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: 'Estimate EST-2026-0014', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.locator('header').getByText(BUSINESS, { exact: true })).toBeVisible();
  await expect(main.getByText('Owner cover letter: Café & Co — exact wording.', { exact: true })).toBeVisible();

  const signButton = main.getByRole('button', { name: 'Sign and accept', exact: true });
  const nameInput = main.locator('#estimate-signer-name');
  const nameError = main.locator('#estimate-signer-name-error');
  const acceptBox = main.locator('#estimate-accept');
  const acceptError = main.locator('#estimate-accept-error');

  // Missing full name: the error sits beside that field and no request is sent.
  await signButton.click();
  await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  await expect(nameError).toBeVisible();
  await expect(nameError).toContainText(/full name/i);
  await expect(nameInput).toBeFocused();
  await expect(nameInput).toHaveAttribute('aria-describedby', 'estimate-signer-name-error');
  await expect(acceptError).toHaveCount(0);
  expect(signPosts).toHaveLength(0);

  // Missing "I accept": its own error beside the checkbox.
  await nameInput.fill('Dana Levi');
  await expect(nameError).toHaveCount(0);
  await signButton.click();
  await expect(acceptBox).toHaveAttribute('aria-invalid', 'true');
  await expect(acceptError).toBeVisible();
  await expect(acceptError).toContainText(/Tick "I accept"/);
  await expect(acceptBox).toBeFocused();
  await expect(acceptBox).toHaveAttribute('aria-describedby', 'estimate-accept-error');
  expect(signPosts).toHaveLength(0);

  // Server refusal: shows the reason and keeps the typed name and ticked box.
  await acceptBox.check();
  await expect(acceptError).toHaveCount(0);
  await signButton.click();
  await expect.poll(() => signPosts.length).toBe(1);
  const signError = main.locator('#estimate-sign-error');
  await expect(signError).toBeVisible();
  await expect(signError).toContainText('This estimate was changed after you opened it.');
  await expect(nameInput).toHaveValue('Dana Levi');
  await expect(acceptBox).toBeChecked();
  await expect(signButton).toBeVisible();

  // Sending again succeeds, and the page thanks the customer.
  await signButton.click();
  await expect.poll(() => signPosts.length).toBe(2);
  expect(signPosts[1]).toEqual({ name: 'Dana Levi', agree: true, totalCents: 16200 });
  await expect(main.getByText('Accepted and signed by Dana Levi on Oct 10, 2026. Thank you.', { exact: false })).toBeVisible();
});
