import { test, expect, type Page } from '@playwright/test';
import { TransactionTemplates } from '../src/kernel/templates/TransactionTemplates';
import { computeProfitAndLoss } from '../src/server/reports/computeReports';
import { makeChartAccount, makeTransaction } from '../src/tests/fixtures';
import type { ChartAccount, Customer, Invoice, Payment, Transaction } from '../src/types';

async function runInvoiceRowActionWithKeyboard(page: Page, triggerLabel: string | RegExp, actionLabel: string | RegExp) {
  const trigger = page.getByRole('button', { name: triggerLabel }).first();
  await expect(trigger).toBeVisible();
  await page.getByPlaceholder('Search invoices by customer or number...').focus();
  for (let step = 0; step < 100 && !(await trigger.evaluate(el => el === document.activeElement)); step++) {
    await page.keyboard.press('Tab');
  }
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  const menuName = (await trigger.getAttribute('aria-label')) || '';
  const menu = page.getByRole('menu', { name: menuName });
  await expect(menu).toBeVisible();
  const action = menu.getByRole('menuitem', { name: actionLabel }).first();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(action).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(action).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
}

async function openPageByKeyboard(page: Page, name: string) {
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  const input = nav.getByLabel('Find a tool');
  await input.focus();
  await page.keyboard.type(name);
  const target = nav.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name, exact: true });
  await target.focus();
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await input.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
}

/**
 * Keyboard basics (E-22, E-29): the first Tab reaches "Skip to content", which moves focus to the
 * screen without changing it, and focused controls show a ring.
 */
test.describe('Keyboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
    });
    // (a URL hash would make the browser start Tab navigation at the element with that id)
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached();
  });

  test('skip to content moves focus to the screen and keeps the screen', async ({ page }) => {
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
    expect(['', '#dashboard']).toContain(new URL(page.url()).hash);
  });

  test('a focused button shows a visible ring', async ({ page }) => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? getComputedStyle(el).outlineStyle : 'none';
    });
    expect(outline).not.toBe('none');
  });

  test('an invoice can be opened, filled in and saved with the keyboard only (E-23)', async ({ page }) => {
    const press = async (name: string) => {
      const target = page.getByRole('button', { name, exact: true }).first();
      await target.focus();
      await page.keyboard.press('Enter');
    };
    await openPageByKeyboard(page, 'Sales');
    await press('Invoices');
    await page.getByRole('button', { name: /Add Invoice/ }).first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();

    // every field and the save button are reachable with Tab, in order
    await page.getByLabel('Customer', { exact: true }).focus();
    await page.keyboard.type('Keyboard Customer');
    const reached = new Set<string>();
    for (let i = 0; i < 60 && !reached.has('Save Draft'); i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        const id = el.getAttribute('id');
        const byFor = id ? document.querySelector(`label[for="${id}"]`)?.textContent : '';
        return (byFor || el.getAttribute('aria-label') || el.textContent || '').trim();
      });
      reached.add(label);
      if (label === 'More options') await page.keyboard.press('Enter');
      if (label === 'Item / Description') await page.keyboard.type('Consulting');
      if (/^Rate/.test(label)) await page.keyboard.type('120');
    }
    for (const field of ['Invoice Number', 'Invoice Date', 'Due Date', 'Tax', 'Item / Description', 'Qty', 'Save Draft']) {
      expect([...reached].some(r => r === field || r.startsWith(field)), `${field} reachable by Tab`).toBe(true);
    }
    await expect(page.getByLabel('Invoice totals')).toContainText('120.00');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeHidden({ timeout: 8000 });
  });

  test('a typed field with choices: typing highlights the first match, Tab takes it, arrows move (owner, 8 Dec)', async ({ page }) => {
    await openPageByKeyboard(page, 'Sales');
    await page.getByRole('button', { name: 'Invoices', exact: true }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /Add Invoice/ }).first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();
    const customer = page.getByLabel('Customer', { exact: true });
    const names = await page.locator('#invoice-customer-list option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    expect(names.length, 'the sample books have customers').toBeGreaterThan(1);
    const target = names[0];
    const typed = target.slice(0, 3);
    await customer.focus();
    await page.keyboard.type(typed);
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(customer).toHaveAttribute('aria-expanded', 'true');
    const expected = await listbox.getByRole('option').first().textContent();
    expect(expected?.toLocaleLowerCase().startsWith(typed.toLocaleLowerCase())).toBe(true);
    await page.keyboard.press('Tab');
    await expect(customer).toHaveValue(expected!.split(' · ')[0]);
    await expect(customer).not.toBeFocused();
    await expect(listbox).toBeHidden();

    // arrows from an empty field; Escape closes the list but not the dialog
    await customer.focus();
    await customer.fill('');
    await page.keyboard.press('ArrowDown');
    await expect(listbox.getByRole('option')).toHaveCount(Math.min(names.length, 50));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(customer).toHaveValue(names[1]);
    await page.keyboard.press('ArrowDown');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();
    await expect(customer).toHaveValue(names[1]);
  });

  test('a budget target can be opened, filled in and saved with the keyboard only (A-226)', async ({ page }) => {
    await page.goto('/#budgets');
    await expect(page.getByRole('heading', { name: 'Budgets', exact: true })).toBeVisible();

    const openBtn = page.getByRole('button', { name: 'New budget', exact: true });
    await openBtn.focus();
    await expect(openBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Set a budget' })).toBeVisible();

    await page.getByLabel('Account', { exact: true }).focus();
    await page.keyboard.type('Cloud Hosting');
    const reached = new Set<string>();
    for (let i = 0; i < 20 && !reached.has('Save budget'); i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        const id = el.getAttribute('id');
        const byFor = id ? document.querySelector(`label[for="${id}"]`)?.textContent : '';
        return (byFor || el.getAttribute('aria-label') || el.textContent || '').trim();
      });
      reached.add(label);
      if (label === 'Amount') {
        await page.keyboard.press('Backspace');
        await page.keyboard.type('2500');
      }
    }
    for (const field of ['Amount', 'Period', 'Cancel', 'Save budget']) {
      expect([...reached].some(r => r === field || r.startsWith(field)), `${field} reachable by Tab`).toBe(true);
    }
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Set a budget' })).toBeHidden({ timeout: 8000 });
    await expect(page.locator('#main-content')).toContainText('$2,500.00');
    await expect(page.getByRole('button', { name: 'Edit budget for Cloud Hosting' })).toBeVisible();
  });

  test('a project can be opened, filled in and saved with the keyboard only (A-226)', async ({ page }) => {
    await page.goto('/#projects');
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();

    const openBtn = page.getByRole('button', { name: 'New project', exact: true });
    await openBtn.focus();
    await expect(openBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'New project' })).toBeVisible();

    await page.getByLabel('Project name', { exact: true }).focus();
    await page.keyboard.type('Keyboard Initiative');
    const reached = new Set<string>();
    for (let i = 0; i < 20 && !reached.has('Create project'); i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        const id = el.getAttribute('id');
        const byFor = id ? document.querySelector(`label[for="${id}"]`)?.textContent : '';
        return (byFor || el.getAttribute('aria-label') || el.textContent || '').trim();
      });
      reached.add(label);
      if (label === 'Strategic Description') {
        await page.keyboard.type('Keyboard-only project flow');
      }
    }
    for (const field of ['General', 'Publication', 'Event', 'Campaign', 'Strategic Description', 'Cancel', 'Create project']) {
      expect([...reached].some(r => r === field || r.startsWith(field)), `${field} reachable by Tab`).toBe(true);
    }
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 8000 });
    await expect(page.locator('#main-content')).toContainText('Keyboard Initiative');
  });

  async function pressVisibleFocusButton(page: Page, name: string | RegExp) {
    const target = page.getByRole('button', { name }).first();
    await target.focus();
    await expect(target).toBeFocused();
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? getComputedStyle(el).outlineStyle : 'none';
    });
    expect(outline).not.toBe('none');
    await page.keyboard.press('Enter');
  }

  async function setupJourney(page: Page, seed: { customer?: boolean; invoice?: boolean } = {}) {
    const workspaceId = 'h3-kbd-books';
    const uid = 'h3-kbd-owner';
    const accounts: ChartAccount[] = [
      makeChartAccount({ id: 'cash', code: '1000', name: 'Operating Cash', type: 'asset', subtype: 'bank', category: 'Cash' }),
      makeChartAccount({ id: 'ar', code: '1100', name: 'Accounts receivable', type: 'asset', category: 'Receivables' }),
      makeChartAccount({ id: 'revenue', code: '4000', name: 'Consulting revenue', type: 'income', category: 'Revenue' }),
    ];
    const customers: Customer[] = seed.customer ? [{
      id: 'cust-h3-1', uid, workspaceId, name: 'H3 Keyboard Customer', status: 'active', balanceCents: 0,
    } as Customer] : [];
    const invoices: Invoice[] = [];
    const payments: Payment[] = [];
    const transactions: Transaction[] = [];
    const paymentRequests: Array<Record<string, unknown>> = [];

    if (seed.invoice) {
      const today = new Date().toISOString().slice(0, 10);
      const invoiceRecord: Invoice = {
        id: 'inv-h3-1', uid, workspaceId, number: 'INV-1001',
        customerId: 'cust-h3-1', customerName: 'H3 Keyboard Customer',
        date: today, dueDate: today, status: 'pending',
        amountCents: 25000, amountPaidCents: 0, currency: 'USD', items: [],
      };
      invoices.push(invoiceRecord);
      transactions.push(makeTransaction({
        id: 'tx-inv-h3-1',
        date: invoiceRecord.date,
        description: `Invoice ${invoiceRecord.number}`,
        totalAmountCents: 25000,
        lines: TransactionTemplates.buildInvoiceLines({
          invoiceNumber: invoiceRecord.number,
          customerName: invoiceRecord.customerName,
          totalCents: 25000,
          taxCents: 0,
          arAccount: { id: 'ar', name: 'Accounts receivable' },
          revenueAccount: { id: 'revenue', name: 'Consulting revenue' },
        }),
      }));
    }

    const workspace = {
      id: workspaceId,
      uid,
      name: 'H3 Keyboard Books',
      currency: 'USD',
      fiscalYearStartMonth: 1,
      roles: { [uid]: 'owner' },
    };

    const syncPageStores = async () => {
      await page.evaluate(async ({ customers, invoices, payments, transactions }) => {
        const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
        useLedgerStore.setState({ customers, invoices, payments, transactions });
      }, { customers, invoices, payments, transactions });
    };

    await page.route('**/rest/v1/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'POST' && url.pathname.includes('/rpc/lf_set')) {
        const body = req.postDataJSON() as { p_table?: string; p_id?: string; p_data?: Record<string, unknown> };
        if (body.p_table === 'customers' && body.p_id && body.p_data) {
          const customer = { id: body.p_id, ...body.p_data } as unknown as Customer;
          const idx = customers.findIndex(c => c.id === customer.id);
          if (idx >= 0) customers[idx] = customer;
          else customers.push(customer);
          await syncPageStores();
        }
        await route.fulfill({ status: 200, json: {} });
        return;
      }
      if (req.method() === 'GET') {
        const table = url.pathname.split('/rest/v1/')[1]?.split('/')[0] || '';
        const tables: Record<string, Array<{ id: string }>> = {
          workspaces: [workspace],
          users: [{ id: uid, uid, email: 'h3@example.test', role: 'client' } as { id: string }],
          chartAccounts: accounts,
          customers,
          invoices,
          payments,
          transactions,
        };
        const rows = (tables[table] || []).map(r => ({
          id: r.id,
          data: r,
          updated_at: new Date().toISOString(),
        }));
        const accept = req.headers()['accept'] || '';
        if (accept.includes('application/vnd.pgrst.object+json')) {
          await route.fulfill({ status: 200, json: rows[0] || null });
        } else {
          await route.fulfill({ status: 200, json: rows });
        }
        return;
      }
      await route.fulfill({ status: 200, json: {} });
    });

    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'POST' && url.pathname.endsWith('/next-number')) {
        await route.fulfill({ status: 200, json: { number: 'INV-1001' } });
        return;
      }
      if (req.method() === 'POST' && url.pathname === '/api/v1/commands/customer.create') {
        const body = req.postDataJSON() as { input?: { customer?: Partial<Customer> } };
        const input = body.input?.customer || {};
        const customer = {
          ...input,
          id: String(input.id || 'cust-h3-1'),
          uid,
          workspaceId,
          status: input.status || 'active',
          balanceCents: 0,
        } as Customer;
        const existingIndex = customers.findIndex(item => item.id === customer.id);
        if (existingIndex >= 0) customers[existingIndex] = customer;
        else customers.push(customer);
        await syncPageStores();
        await route.fulfill({ status: 200, json: {
          status: 'success', command: 'customer.create', data: { customer }, replayed: false,
        } });
        return;
      }
      const invoiceCommand = url.pathname === '/api/v1/commands/invoice.create';
      const legacyInvoicePost = url.pathname.match(/\/api\/v1\/documents\/invoices\/([^/]+)\/post$/);
      if (req.method() === 'POST' && (invoiceCommand || legacyInvoicePost)) {
        const body = req.postDataJSON() as {
          input?: { invoice?: Partial<Invoice>; postingDay?: string };
          data?: Partial<Invoice>;
          postingDay?: string;
        };
        const invData = invoiceCommand ? body.input?.invoice || {} : body.data || {};
        const docId = String(invData.id || (legacyInvoicePost ? decodeURIComponent(legacyInvoicePost[1]) : 'inv-h3-1'));
        const postingDay = invoiceCommand ? body.input?.postingDay : body.postingDay;
        const totalCents = Number(invData.amountCents) || 25000;
        const invoiceRecord: Invoice = {
          id: docId,
          uid,
          workspaceId,
          number: String(invData.number || 'INV-1001'),
          customerId: String(invData.customerId || customers[0]?.id || 'cust-h3-1'),
          customerName: String(invData.customerName || customers[0]?.name || 'H3 Keyboard Customer'),
          date: String(invData.date || postingDay || '2026-10-26'),
          dueDate: String(invData.dueDate || invData.date || '2026-11-25'),
          status: (invData.status as Invoice['status']) || 'pending',
          amountCents: totalCents,
          amountPaidCents: 0,
          currency: 'USD',
          items: invData.items || [],
        };
        invoices.push(invoiceRecord);
        const invTx = makeTransaction({
          id: `tx-${docId}`,
          date: invoiceRecord.date,
          description: `Invoice ${invoiceRecord.number}`,
          totalAmountCents: totalCents,
          lines: TransactionTemplates.buildInvoiceLines({
            invoiceNumber: invoiceRecord.number,
            customerName: invoiceRecord.customerName,
            totalCents,
            taxCents: 0,
            arAccount: { id: 'ar', name: 'Accounts receivable' },
            revenueAccount: { id: 'revenue', name: 'Consulting revenue' },
          }),
        });
        transactions.push(invTx);
        await syncPageStores();
        await route.fulfill(invoiceCommand
          ? { status: 200, json: {
              status: 'success', command: 'invoice.create', replayed: false,
              data: {
                collection: 'invoices', action: 'create', documentId: docId,
                documentNumber: invoiceRecord.number, body: { status: 'success' }, transactions: [invTx],
              },
            } }
          : { status: 200, json: { id: docId, transactions: [invTx] } });
        return;
      }
      if (req.method() === 'POST' && url.pathname.endsWith('/api/v1/payments')) {
        const body = req.postDataJSON() as Record<string, unknown>;
        paymentRequests.push(body);
        const amountCents = Number(body.amountCents) || 0;
        const allocations = Array.isArray(body.allocations) ? body.allocations as Payment['allocations'] : [];
        const allocatedCents = allocations.reduce((sum, a) => sum + (Number(a.amountCents) || 0), 0);
        const payRecord: Payment = {
          id: 'pay-h3-1',
          uid,
          workspaceId,
          direction: 'received',
          status: 'posted',
          contactId: String(body.customerId || customers[0]?.id || ''),
          date: String(body.paymentDate || '2026-10-26'),
          amountCents,
          currency: 'USD',
          method: 'bank_transfer',
          depositAccountId: String(body.cashAccountId || 'cash'),
          allocations,
          unappliedCents: Math.max(0, amountCents - allocatedCents),
          createdAt: new Date().toISOString(),
        };
        payments.push(payRecord);
        if (invoices[0]) {
          invoices[0] = {
            ...invoices[0],
            amountPaidCents: amountCents,
            status: amountCents >= (invoices[0].amountCents || 0) ? 'paid' : invoices[0].status,
          };
        }
        const payTx = makeTransaction({
          id: 'tx-pay-h3-1',
          date: payRecord.date,
          description: `Payment for ${invoices[0]?.number || 'INV-1001'}`,
          totalAmountCents: amountCents,
          lines: TransactionTemplates.buildPaymentLines({
            documentNumber: invoices[0]?.number || 'INV-1001',
            entityName: 'H3 Keyboard Customer',
            amountCents,
            cashAccount: { id: 'cash', name: 'Operating Cash' },
            offsetAccount: { id: 'ar', name: 'Accounts receivable' },
            isReceipt: true,
          }),
        });
        transactions.push(payTx);
        await syncPageStores();
        await route.fulfill({ status: 201, json: { id: payRecord.id, status: 'posted' } });
        return;
      }
      if (req.method() === 'GET' && url.pathname.endsWith('/api/v1/reports/profit-and-loss')) {
        const startDate = url.searchParams.get('startDate') || '2026-01-01';
        const endDate = url.searchParams.get('endDate') || '2026-12-31';
        const report = computeProfitAndLoss(accounts, transactions, startDate, endDate);
        await route.fulfill({ status: 200, json: report });
        return;
      }
      await route.fulfill({ status: 200, json: {} });
    });

    await page.evaluate(async ({ workspaceId, uid, accounts, customers, invoices, payments, transactions }) => {
      const [{ useAuthStore }, { useLedgerStore }, { useDataNeedsStore }] = await Promise.all([
        import('/src/stores/useAuthStore.ts'),
        import('/src/stores/useLedgerStore.ts'),
        import('/src/stores/useDataNeedsStore.ts'),
      ]);
      const signedIn = { uid, email: 'h3@example.test', isAnonymous: false, getIdToken: async () => 'h3-token' };
      const workspace = {
        id: workspaceId,
        uid,
        name: 'H3 Keyboard Books',
        currency: 'USD',
        fiscalYearStartMonth: 1,
        roles: { [uid]: 'owner' },
      };
      useAuthStore.setState({ user: signedIn, isGuest: false, currentWorkspaceId: workspaceId, workspaces: [workspace] } as never);
      useDataNeedsStore.setState({
        loaded: {
          transactions: true, accounts: true, customers: true, vendors: true,
          invoices: true, creditNotes: true, payments: true, estimates: true,
          bills: true, vendorCredits: true, inventory: true, budgets: true, projects: true,
        },
      } as never);
      useLedgerStore.setState({ accounts, customers, invoices, payments, transactions });
    }, { workspaceId, uid, accounts, customers, invoices, payments, transactions });

    return { workspaceId, uid, customers, invoices, paymentRequests };
  }

  // The journey is split into three smaller keyboard tests, each under the default timeout.
  test('customer → invoice → payment → P&L journey: create a customer with the keyboard (A-226 / H-3)', async ({ page }) => {
    await setupJourney(page);

    // 1. Navigate to Sales → Customers & Clients and create a customer via keyboard
    await openPageByKeyboard(page, 'Sales');
    await pressVisibleFocusButton(page, 'Invoices');
    await pressVisibleFocusButton(page, 'Customers');
    const newCustomerInput = page.getByLabel('New customer name');
    await newCustomerInput.focus();
    await expect(newCustomerInput).toBeFocused();
    await page.keyboard.type('H3 Keyboard Customer');
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toContainText('H3 Keyboard Customer');
  });

  test('customer → invoice → payment → P&L journey: issue an invoice with the keyboard (A-226 / H-3)', async ({ page }) => {
    await setupJourney(page, { customer: true });

    // 2. Switch to Invoices & AP and issue an invoice for that customer via keyboard
    await openPageByKeyboard(page, 'Sales');
    await pressVisibleFocusButton(page, 'Invoices');
    await pressVisibleFocusButton(page, /Add Invoice/);
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();
    await page.getByLabel('Customer', { exact: true }).focus();
    await page.keyboard.type('H3 Keyboard Customer');
    for (let i = 0; i < 65; i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        const id = el.getAttribute('id');
        const byFor = id ? document.querySelector(`label[for="${id}"]`)?.textContent : '';
        return (byFor || el.getAttribute('aria-label') || el.textContent || '').trim();
      });
      if (label === 'More options') await page.keyboard.press('Enter');
      if (label === 'Item / Description') await page.keyboard.type('Advisory Retainer');
      if (/^Rate/.test(label)) await page.keyboard.type('250');
      if (label === 'Save & Close') break;
    }
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'New invoice' })).toBeHidden({ timeout: 8000 });
    await expect(page.locator('#main-content')).toContainText('$250.00');
  });

  test('customer → invoice → payment → P&L journey: record payment and check P&L with the keyboard (A-226 / H-3)', async ({ page }) => {
    const { workspaceId, customers, invoices, paymentRequests } = await setupJourney(page, { customer: true, invoice: true });

    // 3. Record payment on the invoice via keyboard and verify the payment write boundary
    await openPageByKeyboard(page, 'Sales');
    await pressVisibleFocusButton(page, 'Invoices');
    await runInvoiceRowActionWithKeyboard(page, /^More actions for invoice /, /^Receive payment for invoice /);
    await expect(page.getByRole('heading', { name: 'Record a payment' })).toBeVisible();
    const recordBtn = page.getByRole('button', { name: 'Record & Post Payment' });
    await recordBtn.focus();
    await expect(recordBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Record a payment' })).toBeHidden({ timeout: 8000 });

    expect(paymentRequests).toHaveLength(1);
    expect(paymentRequests[0]).toMatchObject({
      workspaceId,
      amountCents: 25000,
      customerId: customers[0].id,
      allocations: [{ documentId: invoices[0].id, documentType: 'invoice', amountCents: 25000 }],
    });
    await expect(page.locator('#main-content')).toContainText(/paid/i);

    // 4. Open Profit & Loss through the keyboard navigation and verify the posted figure
    await openPageByKeyboard(page, 'Reports');
    await expect(page.getByRole('heading', { name: /Profit & Loss/i }).first()).toBeVisible();
    await expect(page.locator('#main-content')).toContainText('Consulting revenue');
    await expect(page.locator('#main-content')).toContainText('$250.00');
  });
});

