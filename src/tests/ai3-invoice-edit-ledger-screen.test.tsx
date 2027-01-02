/**
 * AI #3 / review point 1 through the screen: editing customer, number or deposit in the invoice dialog sends the
 * change to the real program, which reverses and reposts the ledger. Checked on a normal invoice, an older 2025
 * record and a EUR invoice.
 */
import './helpers/dom';
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import type { Invoice } from '../types';

const realFetch = globalThis.fetch;

describe('AI #3: invoice screen edits repost the ledger', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let betaId = '';
  let arId = '';
  let revenueId = '';
  let depositId = '';

  const rowOf = async (id: string) => (await c.rows('invoices')).find((row: Row) => row.id === id)!;
  const entriesFor = async (id: string) => (await c.rows('transactions')).filter((tx: Row) => tx.metadata?.invoiceId === id);
  const liveFor = async (id: string) => {
    const all = await entriesFor(id);
    const reversed = new Set(all.filter(tx => tx.metadata?.isReversal === true).map(tx => tx.metadata?.reversesTxId));
    return all.filter(tx => tx.metadata?.isReversal !== true && !reversed.has(tx.id) && !tx.metadata?.reversesTxId);
  };
  const reversalsFor = async (id: string) => (await entriesFor(id)).filter(tx => tx.metadata?.isReversal === true);
  const assertReversed = (reversals: Row[], oldId: string, what: string) => {
    assert.ok(reversals.some(tx => tx.metadata?.reversesTxId === oldId), `${what}: the old entry ${oldId} is reversed`);
  };
  const lineAmount = (tx: Row, accountId: string) => {
    const line = (tx.lines || []).find((item: Row) => item.accountId === accountId);
    return line ? Number(line.amountCents) : 0;
  };
  const liveAccrual = async (id: string, description: string, totalCents: number) => {
    const accruals = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-accrual');
    assert.equal(accruals.length, 1, 'exactly one live invoice accrual');
    assert.equal(accruals[0].description, description);
    assert.equal(accruals[0].totalAmountCents, totalCents);
    assert.equal(lineAmount(accruals[0], arId), totalCents);
    assert.equal(lineAmount(accruals[0], revenueId), -totalCents);
    return accruals[0];
  };

  /** Load the real rows into the screen stores, open the dialog on one invoice and save through the real command. */
  const editOnScreen = async (invoiceId: string, edit: () => Promise<void>) => {
    cleanup();
    const [invoices, customers, accounts] = await Promise.all([c.rows('invoices'), c.rows('customers'), c.rows('chartAccounts')]);
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('invoices', 'customers', 'accounts', 'taxRates', 'inventory', 'transactions');
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({
      invoices: invoices.map(row => ({ ...row, workspaceId: 'component-workspace' })) as never,
      customers: customers.map(row => ({ ...row, workspaceId: 'component-workspace' })) as never,
      accounts: accounts.map(row => ({ ...row, workspaceId: 'component-workspace' })) as never,
      taxRates: [], inventory: [], dimensionNodes: [], transactions: [],
    });
    const initial = { ...(await rowOf(invoiceId)), workspaceId: 'component-workspace' } as unknown as Invoice;
    let saved = 0;
    let saveError: unknown;
    render(
      <InvoiceModal
        isOpen
        onClose={() => {}}
        customers={customers.map(row => ({ ...row, workspaceId: 'component-workspace' })) as never}
        accounts={accounts.map(row => ({ ...row, workspaceId: 'component-workspace' })) as never}
        initialInvoice={initial}
        onSave={async savedInvoice => {
          const { id, ...data } = savedInvoice;
          try {
            await c.run('invoice.update', { id: String(id), data });
            saved += 1;
          } catch (err) {
            saveError = err;
            throw err;
          }
        }}
      />,
    );
    await edit();
    await act(async () => { fireEvent.click(screen.getByText('Send Invoice')); });
    await waitFor(() => assert.ok(saved === 1 || saveError, 'the screen save finished'));
    if (saveError) throw saveError;
    cleanup();
  };

  const changeField = (id: string, value: string) => {
    const field = document.getElementById(id) as HTMLInputElement;
    assert.ok(field, `the screen has ${id}`);
    fireEvent.change(field, { target: { value } });
  };

  before(async () => {
    app = await startCompanies('ai3-invoice-edit-ledger-screen');
    c = await app.company({ name: 'Alder & Quill', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Alpha' }, { name: 'Beta' }]);
    betaId = await c.idOf('customers', 'Beta');
    await c.addAccount('2300', 'Customer Deposits', 'liability', 'Customer Deposits');
    arId = c.account(c.codeOf('Receivables'));
    revenueId = c.account('4000');
    depositId = c.account('2300');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(app.base)) return realFetch(input, init);
      if (url.includes('/next-number')) return Response.json({ number: 'INV-UNUSED' });
      return Response.json({ status: 'success', data: [] });
    }) as typeof fetch;
  });

  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await app?.stop();
  });

  test('editing customer, number and deposit in the dialog reposts the ledger each time', async () => {
    const id = await c.invoice('INV-SCR-CUST', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const oldCustomer = await liveAccrual(id, 'Invoice INV-SCR-CUST - Alpha', 10_000);
    await editOnScreen(id, async () => { changeField('inv-customer', 'Beta'); });
    assertReversed(await reversalsFor(id), oldCustomer.id, 'screen customer edit');
    await liveAccrual(id, 'Invoice INV-SCR-CUST - Beta', 10_000);
    assert.equal((await rowOf(id)).customerId, betaId);

    const numberId = await c.invoice('INV-SCR-900', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const oldNumber = await liveAccrual(numberId, 'Invoice INV-SCR-900 - Alpha', 10_000);
    await editOnScreen(numberId, async () => { changeField('inv-number', 'INV-SCR-901'); });
    assertReversed(await reversalsFor(numberId), oldNumber.id, 'screen number edit');
    await liveAccrual(numberId, 'Invoice INV-SCR-901 - Alpha', 10_000);
    assert.equal((await rowOf(numberId)).number, 'INV-SCR-901');

    const depositInvoiceId = await c.invoice('INV-SCR-DEP', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const oldDeposit = await liveAccrual(depositInvoiceId, 'Invoice INV-SCR-DEP - Alpha', 10_000);
    await editOnScreen(depositInvoiceId, async () => { changeField('inv-deposit', '25'); });
    assertReversed(await reversalsFor(depositInvoiceId), oldDeposit.id, 'screen deposit edit');
    await liveAccrual(depositInvoiceId, 'Invoice INV-SCR-DEP - Alpha', 10_000);
    assert.equal((await rowOf(depositInvoiceId)).depositCents, 2_500);
    const deposits = (await liveFor(depositInvoiceId)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1, 'the screen deposit edit books the deposit entry');
    assert.equal(deposits[0].totalAmountCents, 2_500);
    assert.equal(lineAmount(deposits[0], depositId), 2_500);
    assert.equal(lineAmount(deposits[0], arId), -2_500);
  });

  test('editing an old 2025 record on the screen reposts customer, number and deposit', async () => {
    const id = await c.invoice('INV-SCR-OLD', 'Alpha', '2025-11-01', '2025-11-15', [['4000', 12_000]]);
    let old = await liveAccrual(id, 'Invoice INV-SCR-OLD - Alpha', 12_000);

    await editOnScreen(id, async () => { changeField('inv-customer', 'Beta'); });
    assertReversed(await reversalsFor(id), old.id, 'old screen customer edit');
    old = await liveAccrual(id, 'Invoice INV-SCR-OLD - Beta', 12_000);

    await editOnScreen(id, async () => { changeField('inv-number', 'INV-SCR-OLD-2'); });
    assertReversed(await reversalsFor(id), old.id, 'old screen number edit');
    old = await liveAccrual(id, 'Invoice INV-SCR-OLD-2 - Beta', 12_000);

    await editOnScreen(id, async () => { changeField('inv-deposit', '20'); });
    assertReversed(await reversalsFor(id), old.id, 'old screen deposit edit');
    await liveAccrual(id, 'Invoice INV-SCR-OLD-2 - Beta', 12_000);
    const deposits = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1);
    assert.equal(deposits[0].totalAmountCents, 2_000);
    assert.equal(lineAmount(deposits[0], depositId), 2_000);
    assert.equal(lineAmount(deposits[0], arId), -2_000);
  });

  test('editing a EUR invoice on the screen reposts customer, number and deposit in the books currency', async () => {
    const id = await c.invoice('INV-SCR-EUR', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    let old = await liveAccrual(id, 'Invoice INV-SCR-EUR - Alpha', 11_000);

    await editOnScreen(id, async () => { changeField('inv-customer', 'Beta'); });
    assertReversed(await reversalsFor(id), old.id, 'EUR screen customer edit');
    old = await liveAccrual(id, 'Invoice INV-SCR-EUR - Beta', 11_000);

    await editOnScreen(id, async () => { changeField('inv-number', 'INV-SCR-EUR-2'); });
    assertReversed(await reversalsFor(id), old.id, 'EUR screen number edit');
    old = await liveAccrual(id, 'Invoice INV-SCR-EUR-2 - Beta', 11_000);

    await editOnScreen(id, async () => { changeField('inv-deposit', '25'); });
    assertReversed(await reversalsFor(id), old.id, 'EUR screen deposit edit');
    await liveAccrual(id, 'Invoice INV-SCR-EUR-2 - Beta', 11_000);
    const deposits = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1);
    assert.equal(deposits[0].totalAmountCents, 2_750, 'EUR 25.00 at 1.1 is 27.50 in the USD books');
    assert.equal(lineAmount(deposits[0], depositId), 2_750);
    assert.equal(lineAmount(deposits[0], arId), -2_750);
  });
});
