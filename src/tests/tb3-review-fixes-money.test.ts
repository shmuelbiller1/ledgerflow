/**
 * TB-3 review fixes: the money-rule cases from AGENTS.md "Changes that touch money" (owner, 31 Dec).
 *  - older customer/invoice records and the statement currency;
 *  - editing and removing a sent invoice: the statement total, rate choice and posted entries follow;
 *  - the statement through the screen (StatementView) and the API (/api/v1/reports/statement) gives the same currency and note;
 *  - ledger health, reports and stored balances agree after a foreign-currency invoice;
 *  - an old month with recurring-problem and a negative bank balance needs sign-off, not a block, by the API;
 *    an unbalanced entry in an old month still blocks.
 * Not applicable in this file: undo is not a statement operation (editing and removing the invoice is its undo path and is tested).
 */
import { stubFetch } from './helpers/dom';
import assert from 'node:assert/strict';
import { after, before, describe, mock, test } from 'node:test';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import StatementView from '../components/reporting/StatementView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { makeCustomer, makeInvoice } from './fixtures';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { computeStatement } from '../server/reports/computeReports';
import { runCheckBooks } from '../areas/reports/server/checkBooksTool';
import type { BooksToolsContext } from '../areas/reports/server/booksTools';
import type { ChartAccount, Workspace } from '../types';
import { inChartOrder, isBankAccount } from '../lib/accountUtils';

const NO_EUR_RATE = 'No exchange rate for EUR is known for this account, so the whole statement stays in USD, the books\' currency.';
const nativeFetch = globalThis.fetch;

describe('TB-3 statement note in the screen', () => {
  test('a EUR customer with a USD invoice shows USD 100.00 and the no-rate note in StatementView', async () => {
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w-money', workspaces: [{ id: 'w-money', name: 'Money Books', currency: 'USD', timezone: 'UTC' } as Workspace] });
    useLedgerStore.setState({
      customers: [makeCustomer({ id: 'eu-view', name: 'Euro Customer', currency: 'EUR' })],
      vendors: [],
      invoices: [makeInvoice({ id: 'inv-view', number: 'INV-U', customerId: 'eu-view', amountCents: 10_000, date: '2026-06-01', status: 'sent', currency: 'USD' })],
      bills: [], payments: [], creditNotes: [], vendorCredits: [],
    });
    try {
      render(React.createElement(StatementView as React.ComponentType<{ startDate: string; endDate: string }>, { startDate: '2026-06-01', endDate: '2026-06-30' }));
      await waitFor(() => assert.ok(screen.getByTestId('statement-currency-note')));
      assert.equal(screen.getByTestId('statement-currency-note').textContent, NO_EUR_RATE);
      assert.match(screen.getByText('Ending Outstanding Balance').parentElement!.textContent || '', /\$100\.00/);
      assert.doesNotMatch(screen.getByText('Opening Balance Brought Forward').closest('table')!.textContent || '', /€|EUR 100\.00|EUR 10,000/);
    } finally {
      cleanup();
      globalThis.fetch = nativeFetch;
    }
  });
});

describe('TB-3 money cases on real PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let statements: Company;
  let monthEnd: Company;
  let previousTz: string | undefined;
  const salesCode = async (c: Company) => String((await c.rows('chartAccounts')).find(a => a.type === 'income')!.code);
  const put = (c: Company, table: string, suffix: string, data: Row) => app.db.collection(table).doc(`${c.id}_${suffix}`).set({ id: `${c.id}_${suffix}`, workspaceId: c.id, ...data });

  before(async () => {
    // Pin the clock and the zone for the whole suite: no daily pass and no local-date rule can change the findings.
    previousTz = process.env.TZ;
    process.env.TZ = 'UTC';
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-01T12:00:00Z') });
    app = await startCompanies('tb3-review-money');
    // The plan allows two companies per owner: one for the statement cases, one for the two old-month close cases.
    statements = await app.company({ name: 'Statement Money Books', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    monthEnd = await app.company({ name: 'Old Month Books', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
  });
  after(async () => {
    try { await app?.stop(); } finally {
      mock.timers.reset();
      if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz;
    }
  });

  test('older customer and invoice records: EUR customer saved before with a USD invoice gives USD 100.00 and the note; API and view agree', { timeout: 120_000 }, async () => {
    const c = statements;
    await c.importRows('customers', [{ name: 'Old Euro', currency: 'EUR' }]);
    const customerId = await c.idOf('customers', 'Old Euro');
    const invoiceId = await c.invoice('OLD-1', 'Old Euro', '2026-06-01', '2026-06-30', [[await salesCode(c), 10_000]]);
    // The old invoice has no exchangeRate saved (it is in the books' currency); the customer's currency was set before this change.
    const stored = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    assert.equal(stored.exchangeRate, undefined);
    assert.equal((await c.rows('customers')).find(row => row.id === customerId)?.currency, 'EUR');

    const api = await c.get('/api/v1/reports/statement', { type: 'customer', contactId: customerId, startDate: '2026-06-01', endDate: '2026-06-30' });
    const contact = (await c.rows('customers')).find(row => row.id === customerId)!;
    const view = computeStatement(contact as never, (await c.rows('invoices')) as never, [], [], '2026-06-01', '2026-06-30', 'customer', [], 'USD');
    assert.deepEqual({
      apiCurrency: api.currency, apiNote: api.currencyNote, apiEnding: api.endingBalanceCents,
      viewCurrency: view.currency, viewNote: view.currencyNote, viewEnding: view.endingBalanceCents,
    }, {
      apiCurrency: 'USD', apiNote: NO_EUR_RATE, apiEnding: 10_000,
      viewCurrency: 'USD', viewNote: NO_EUR_RATE, viewEnding: 10_000,
    });
  });

  test('edit and remove a sent invoice: statement total, rate choice and posted entries follow the change', { timeout: 120_000 }, async () => {
    const c = statements;
    await c.importRows('customers', [{ name: 'Edit Euro', currency: 'EUR' }]);
    const customerId = await c.idOf('customers', 'Edit Euro');
    const sales = await salesCode(c);
    const receivable = c.codeOf('Receivables');
    const ledgerBase = (await c.trialBalance('2026-06-30'))[receivable] ?? 0;
    const aId = await c.invoice('INV-A', 'Edit Euro', '2025-01-01', '2026-06-30', [[sales, 10_000]], { currency: 'EUR', exchangeRate: 1.0 });
    const bId = await c.invoice('INV-B', 'Edit Euro', '2026-06-29', '2026-06-30', [[sales, 10_000]], { currency: 'EUR', exchangeRate: 1.2 });
    await c.invoice('INV-U', 'Edit Euro', '2026-06-01', '2026-06-30', [[sales, 10_000]]);
    const statement = () => c.get('/api/v1/reports/statement', { type: 'customer', contactId: customerId, startDate: '2026-06-01', endDate: '2026-06-30' });
    const ledger = async () => {
      const tb = await c.trialBalance('2026-06-30');
      return tb[receivable] ?? 0;
    };
    const postedInvoiceNet = async (id: string) => (await c.rows('transactions'))
      .filter(row => (row.metadata as Row | undefined)?.invoiceId === id)
      .flatMap(row => (row.lines as Row[]).filter(line => line.accountId === c.account(receivable)).map(line => Number(line.amountCents)))
      .reduce((sum, amount) => sum + amount, 0);

    // INV-B (29 June, rate 1.2) is closest to 30 June: USD 100.00 becomes EUR 83.33.
    const beforeEdit = await statement();
    assert.deepEqual({ currency: beforeEdit.currency, ending: beforeEdit.endingBalanceCents, ledger: await ledger() }, { currency: 'EUR', ending: 28_333, ledger: ledgerBase + 32_000 });
    assert.equal(await postedInvoiceNet(bId), 12_000);

    // Edit INV-B: date moves far from the statement date and amount doubles. INV-A (2025, rate 1.0) now sets the rate,
    // so USD 100.00 converts at 1.0, not at the edited invoice's 1.2.
    const bRow = (await c.rows('invoices')).find(row => row.id === bId)!;
    const { id: _id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...bData } = bRow;
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: bId, data: {
      ...bData, date: '2024-12-01', amountCents: 20_000,
      items: (bData.items as Row[]).map((item, index) => (index === 0 ? { ...item, rateCents: 20_000, amountCents: 20_000 } : item)),
    } });
    const afterEdit = await statement();
    assert.deepEqual({ currency: afterEdit.currency, ending: afterEdit.endingBalanceCents, ledger: await ledger() }, { currency: 'EUR', ending: 40_000, ledger: ledgerBase + 44_000 });
    assert.equal(await postedInvoiceNet(bId), 24_000, 'the posted entry follows the edited amount at its own rate');

    // Remove INV-B: its 1.2 rate must not price the statement any more; INV-A's 1.0 remains, and its posted entry is gone.
    await c.run('document.post', { action: 'delete', collection: 'invoices', docId: bId, data: {} });
    const afterRemove = await statement();
    assert.deepEqual({ currency: afterRemove.currency, ending: afterRemove.endingBalanceCents, ledger: await ledger() }, { currency: 'EUR', ending: 20_000, ledger: ledgerBase + 20_000 });
    assert.equal(await postedInvoiceNet(bId), 0, 'the removed invoice has no live posted entry');
    assert.equal(await postedInvoiceNet(aId), 10_000);
  });

  test('after a foreign-currency invoice, ledger health, reports and stored balances agree on the same figure', { timeout: 120_000 }, async () => {
    const c = statements;
    await c.importRows('customers', [{ name: 'Agree Euro', currency: 'EUR' }]);
    const customerId = await c.idOf('customers', 'Agree Euro');
    const receivable = c.codeOf('Receivables');
    const ledgerBefore = (await c.trialBalance('2026-06-30'))[receivable] ?? 0;
    const invoiceId = await c.invoice('FX-1', 'Agree Euro', '2026-06-02', '2026-06-30', [[await salesCode(c), 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    const ledger = ((await c.trialBalance('2026-06-30'))[receivable] ?? 0) - ledgerBefore;
    const aging = (await c.report('registry/ar-aging-summary', { asOfDate: '2026-06-30' })).rows.find((row: Row) => row.id === `party:${customerId}`)!;
    const statement = await c.get('/api/v1/reports/statement', { type: 'customer', contactId: customerId, startDate: '2026-06-01', endDate: '2026-06-30' });
    const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Record<string, unknown>;
    const ctx: BooksToolsContext = { workspaceId: c.id, workspace, currency: 'USD' };
    const health = await runCheckBooks(app.db, ctx, { asOfDate: '2026-06-30' });
    const storedInvoice = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    const posted = (await c.rows('transactions')).filter(row => (row.metadata as Row | undefined)?.invoiceId === invoiceId);
    const postedReceivable = posted.flatMap(row => (row.lines as Row[]).filter(line => line.accountId === c.account(receivable)).map(line => Number(line.amountCents)));
    assert.deepEqual({
      ledger, aging: aging.cells.totalCents, statementCurrency: statement.currency, statementEnding: statement.endingBalanceCents,
      controlFindings: health.checks.filter(f => f.id === 'control-balance').length,
      storedAmount: storedInvoice.amountCents, storedCurrency: storedInvoice.currency, storedRate: storedInvoice.exchangeRate, postedReceivable,
    }, {
      ledger: 11_000, aging: 11_000, statementCurrency: 'EUR', statementEnding: 10_000,
      controlFindings: 0, storedAmount: 10_000, storedCurrency: 'EUR', storedRate: 1.1, postedReceivable: [11_000],
    });
  });

  test('old month with recurring-problem and negative bank balance needs sign-off, not a block, by the API', { timeout: 120_000 }, async () => {
    const c = monthEnd;
    const chart = inChartOrder(await c.rows('chartAccounts') as ChartAccount[]);
    // isBankAccount matches "Bank Fees" by name in this chart; the expense line must be another account,
    // and chart order makes the choice the same whatever order the rows come back in.
    const bankCode = String(chart.find(a => isBankAccount(a as never))!.code);
    const expenseCode = String(chart.find(a => a.type === 'expense' && a.code !== bankCode)!.code);
    await c.entry('2026-05-10', 'Bank fee', [[bankCode, -5_000], [expenseCode, 5_000]]);
    // Not due: a daily recurring job in another test must not pick up this fixture and clear its error.
    await put(c, 'recurring', 'rent', { description: 'Studio rent', isActive: true, lastErrorCode: 'CARD_DECLINED', type: 'bill', frequency: 'monthly', nextOccurrence: '2099-05-01', amountCents: 10_000, template: {} });
    const list = async () => c.get('/api/v1/reports/registry/month-end-checklist', { asOfDate: '2026-05-15' });
    const first = await list();
    const health = first.rows.find((row: Row) => row.id === 'health')!;
    assert.equal(health.cells.state, 'needs attention');
    assert.ok(Number(health.cells.count) >= 2, JSON.stringify(health));
    assert.match(String(health.cells.detail), /sign this step off with a note/);
    assert.equal(first.metadata.readyToClose, false);
    assert.ok(first.metadata.stepsLeft.includes('health'));

    const note = 'Agreed overdraft; rent card declined and will be retried.';
    await c.run('period.signoff', { month: '2026-05', itemId: 'health', note });
    const signed = await list();
    assert.equal(signed.rows.find((row: Row) => row.id === 'health')!.cells.state, 'signed off');
    assert.equal(signed.metadata.readyToClose, true);
    const period = (await app.db.collection('periods').doc(`${c.id}_2026-05`).get()).data() as Row | undefined;
    assert.ok(String(period?.signOffs?.health?.by).includes(app.owner));
    assert.match(String(period?.signOffs?.health?.note), /retried/);
  });

  test('an unbalanced entry in an old month still blocks, by the API', { timeout: 120_000 }, async () => {
    const c = monthEnd;
    const chart = inChartOrder(await c.rows('chartAccounts') as ChartAccount[]);
    const bankCode = String(chart.find(a => isBankAccount(a as never))!.code);
    const expenseCode = String(chart.find(a => a.type === 'expense' && a.code !== bankCode)!.code);
    // A corrupt row saved outside the normal commands (the database's double-entry trigger would refuse it).
    const broken = {
      workspaceId: c.id, date: '2026-06-10', description: 'Hand entry', status: 'posted', currency: 'USD', totalAmountCents: 5_000,
      lines: [{ id: 'l1', accountId: c.account(bankCode), amountCents: -5_000 }, { id: 'l2', accountId: c.account(expenseCode), amountCents: 4_000 }],
    };
    const client = await app.db.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local session_replication_role = replica');
      await client.query('insert into public.transactions (id, data) values ($1, $2::jsonb)', [`${c.id}_unbalanced`, JSON.stringify(broken)]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    const list = await c.get('/api/v1/reports/registry/month-end-checklist', { asOfDate: '2026-06-15' });
    const health = list.rows.find((row: Row) => row.id === 'health')!;
    assert.equal(health.cells.state, 'blocks closing');
    assert.equal(list.metadata.readyToClose, false);
    assert.ok(list.metadata.stepsLeft.includes('health'));
  });
});
