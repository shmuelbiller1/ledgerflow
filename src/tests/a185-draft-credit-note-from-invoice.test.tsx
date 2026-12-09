/**
 * A-185: Credit note from invoice in one click (draft-first; posting only on Issue).
 *
 * Hand-checked worked figures:
 *   1. USD (2 dec): Invoice INV-USD-1 total $120.00 (12,000c) including $20.00 tax (2,000c, 20% VAT, taxVersion: 2).
 *      - One-click draft credit note -> status: 'draft', amountCents: 12,000, remainingCents: 12,000, taxAmountCents: 2,000.
 *      - Saving via creditnote.create posts ZERO GL entries (A/R remains +12,000c, Sales -10,000c, Tax Payable -2,000c).
 *      - Issuing via creditnote.update ({ status: 'open' }) posts Dr Sales +10,000c, Dr Tax Payable +2,000c, Cr A/R -12,000c -> net A/R = 0c.
 *   2. JPY (0 dec): Invoice INV-JPY-1 total ¥11,000 including ¥1,000 consumption tax (10%, taxVersion: 2),
 *      with an existing ¥3,300 open credit note -> remaining creditable = ¥7,700 (taxShare = round(1,000 × 7,700 / 11,000) = ¥700).
 *      - Draft saves with zero GL; issuing posts Dr Sales +¥7,000, Dr Tax Payable +¥700, Cr A/R -¥7,700.
 *   3. KWD (3 dec): Invoice INV-KWD-1 total KWD 47.250 (47,250 fils) including KWD 2.250 tax (2,250 fils, 5%, taxVersion: 2).
 *      - Draft credit note -> amountCents: 47,250 fils, taxAmountCents: 2,250 fils; zero GL while draft;
 *        issuing posts Dr Sales +45,000 fils, Dr Tax Payable +2,250 fils, Cr A/R -47,250 fils.
 */
import './helpers/dom';
import assert from 'node:assert/strict';

process.env.SYSTEM_SALT ||= 'a185-test-salt-0123456789abcdef';

import { afterEach, describe, it } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { creditNoteCreateCommand, creditNoteUpdateCommand, invoiceCreateCommand, invoiceUpdateCommand, invoiceDeleteCommand } from '../server/commands/documents';
import { buildDraftCreditNoteFromInvoice, canDraftCreditNoteFromInvoice, remainingCreditableInvoiceCents } from '../lib/draftCreditNoteFromInvoice';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import CreditNotesView from '../components/finance/CreditNotesView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import type { ChartAccount, CreditNote, Customer, Invoice, Transaction } from '../types';

function seedBooks(db: MemoryDb, ws: string, currency: string) {
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, ws, { currency, defaultCurrency: currency });
  const accounts: Array<Partial<ChartAccount> & { id: string; name: string; type: ChartAccount['type']; code: string }> = [
    { id: `${ws}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ar`, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: `${ws}_sales`, name: 'Sales Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: `${ws}_tax`, name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
  ];
  for (const acc of accounts) {
    db.seed(`chartAccounts/${acc.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...acc });
  }
  db.seed(`customers/${ws}_c1`, { id: `${ws}_c1`, workspaceId: ws, uid: owner.uid, name: 'Bright Side Co' });
}

function accountBalance(txs: Transaction[], accountId: string): number {
  let sum = 0;
  for (const tx of txs) {
    if (tx.status === 'void' || tx.status === 'draft') continue;
    for (const line of tx.lines || []) {
      if (line.accountId === accountId) sum += line.amountCents;
    }
  }
  return sum;
}

describe('A-185: buildDraftCreditNoteFromInvoice & server draft-then-issue posting (USD, JPY, KWD)', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  it('USD worked figure ($120.00 incl. $20.00 tax): draft posts zero GL entries, issuing posts exact A/R + Sales + Tax reversal', async () => {
    const ws = 'ws-a185-usd';
    const db = new MemoryDb();
    seedBooks(db, ws, 'USD');
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

    const inv: Invoice = {
      id: `${ws}_inv1`,
      uid: owner.uid,
      workspaceId: ws,
      customerId: `${ws}_c1`,
      customerName: 'Bright Side Co',
      number: 'INV-USD-1',
      amountCents: 12_000,
      taxAmountCents: 2_000,
      taxRate: 20,
      taxVersion: 2,
      currency: 'USD',
      date: '2026-11-01',
      dueDate: '2026-12-01',
      status: 'sent',
      items: [{ id: 'l1', description: 'Consulting', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: `${ws}_sales` }],
    };

    const invRes = await run(invoiceCreateCommand, { invoice: inv });
    assert.equal(invRes.ok, true);

    assert.equal(canDraftCreditNoteFromInvoice({ ...inv, status: 'draft' }), false);
    assert.equal(canDraftCreditNoteFromInvoice({ ...inv, status: 'void' }), false);
    assert.equal(canDraftCreditNoteFromInvoice(inv), true);

    const built = buildDraftCreditNoteFromInvoice({
      invoice: inv,
      creditNotes: [],
      number: 'CN-USD-0001',
      date: '2026-11-10',
      workspaceCurrency: 'USD',
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.creditNote.status, 'draft');
    assert.equal(built.creditNote.amountCents, 12_000);
    assert.equal(built.creditNote.remainingCents, 12_000);
    assert.equal(built.creditNote.taxAmountCents, 2_000);
    assert.equal(built.creditNote.currency, 'USD');

    const draftRes = await run(creditNoteCreateCommand, {
      creditNote: { ...built.creditNote, id: `${ws}_cn1` } as Record<string, unknown>,
    });
    assert.equal(draftRes.ok, true);

    const txsAfterDraft = db.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(txsAfterDraft, `${ws}_ar`), 12_000, 'draft credit note posts zero A/R change');
    assert.equal(accountBalance(txsAfterDraft, `${ws}_sales`), -10_000, 'draft credit note posts zero revenue change');
    assert.equal(accountBalance(txsAfterDraft, `${ws}_tax`), -2_000, 'draft credit note posts zero tax change');

    // Second draft against fully-covered invoice is refused cleanly
    const secondBuilt = buildDraftCreditNoteFromInvoice({
      invoice: inv,
      creditNotes: [{ ...(built.creditNote as CreditNote), id: `${ws}_cn1` }],
      number: 'CN-USD-0002',
      date: '2026-11-10',
      workspaceCurrency: 'USD',
    });
    assert.equal(secondBuilt.ok, false);

    // Issuing the draft credit note posts exact reversal entries
    const issueRes = await run(creditNoteUpdateCommand, {
      id: `${ws}_cn1`,
      data: { status: 'open' },
    });
    assert.equal(issueRes.ok, true);

    const txsAfterIssue = db.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(txsAfterIssue, `${ws}_ar`), 0);
    assert.equal(accountBalance(txsAfterIssue, `${ws}_sales`), 0);
    assert.equal(accountBalance(txsAfterIssue, `${ws}_tax`), 0);
  });

  it('JPY (0 dec: ¥11,000 less ¥3,300 prior credit = ¥7,700 incl. ¥700 tax) and KWD (3 dec: 47.250 incl. 2.250 tax) preserve minor units', async () => {
    // JPY
    const wsJpy = 'ws-a185-jpy';
    const dbJpy = new MemoryDb();
    seedBooks(dbJpy, wsJpy, 'JPY');
    const runJpy = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: wsJpy, input }, runnerDependencies(dbJpy));

    const jpyInv: Invoice = {
      id: `${wsJpy}_inv1`,
      uid: owner.uid,
      workspaceId: wsJpy,
      customerId: `${wsJpy}_c1`,
      customerName: 'Tokyo Client KK',
      number: 'INV-JPY-1',
      amountCents: 11_000,
      taxAmountCents: 1_000,
      taxRate: 10,
      taxVersion: 2,
      currency: 'JPY',
      date: '2026-11-01',
      dueDate: '2026-12-01',
      status: 'sent',
      items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: `${wsJpy}_sales` }],
    };
    await runJpy(invoiceCreateCommand, { invoice: jpyInv });

    const priorJpyCn: CreditNote = {
      id: `${wsJpy}_cn_prior`,
      uid: owner.uid,
      workspaceId: wsJpy,
      customerId: `${wsJpy}_c1`,
      customerName: 'Tokyo Client KK',
      invoiceId: jpyInv.id,
      number: 'CN-JPY-0001',
      amountCents: 3_300,
      remainingCents: 3_300,
      taxAmountCents: 300,
      taxVersion: 2,
      currency: 'JPY',
      date: '2026-11-03',
      reason: 'Partial discount',
      status: 'open',
      createdAt: '2026-11-03T00:00:00Z',
    };
    assert.equal(remainingCreditableInvoiceCents(jpyInv, [priorJpyCn]), 7_700);

    const jpyBuilt = buildDraftCreditNoteFromInvoice({
      invoice: jpyInv,
      creditNotes: [priorJpyCn],
      number: 'CN-JPY-0002',
      date: '2026-11-10',
      workspaceCurrency: 'JPY',
    });
    assert.equal(jpyBuilt.ok, true);
    if (!jpyBuilt.ok) return;
    assert.equal(jpyBuilt.creditNote.amountCents, 7_700);
    assert.equal(jpyBuilt.creditNote.taxAmountCents, 700);

    await runJpy(creditNoteCreateCommand, { creditNote: { ...jpyBuilt.creditNote, id: `${wsJpy}_cn2` } as Record<string, unknown> });
    assert.equal(accountBalance(dbJpy.entries('transactions').map(e => e.data as unknown as Transaction), `${wsJpy}_ar`), 11_000);
    await runJpy(creditNoteUpdateCommand, { id: `${wsJpy}_cn2`, data: { status: 'open' } });
    const jpyTxs = dbJpy.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_ar`), 3_300); // 11,000 - 7,700
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_sales`), -3_000); // -10,000 + 7,000
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_tax`), -300); // -1,000 + 700

    // KWD (3 decimals)
    const wsKwd = 'ws-a185-kwd';
    const dbKwd = new MemoryDb();
    seedBooks(dbKwd, wsKwd, 'KWD');
    const runKwd = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: wsKwd, input }, runnerDependencies(dbKwd));

    const kwdInv: Invoice = {
      id: `${wsKwd}_inv1`,
      uid: owner.uid,
      workspaceId: wsKwd,
      customerId: `${wsKwd}_c1`,
      customerName: 'Kuwait Trading WLL',
      number: 'INV-KWD-1',
      amountCents: 47_250,
      taxAmountCents: 2_250,
      taxRate: 5,
      taxVersion: 2,
      currency: 'KWD',
      date: '2026-11-01',
      dueDate: '2026-12-01',
      status: 'sent',
      items: [{ id: 'l1', description: 'Retainer', quantity: 1, rateCents: 45_000, amountCents: 45_000, accountId: `${wsKwd}_sales` }],
    };
    await runKwd(invoiceCreateCommand, { invoice: kwdInv });
    const kwdBuilt = buildDraftCreditNoteFromInvoice({
      invoice: kwdInv,
      creditNotes: [],
      number: 'CN-KWD-0001',
      date: '2026-11-10',
      workspaceCurrency: 'KWD',
    });
    assert.equal(kwdBuilt.ok, true);
    if (!kwdBuilt.ok) return;
    assert.equal(kwdBuilt.creditNote.amountCents, 47_250);
    assert.equal(kwdBuilt.creditNote.taxAmountCents, 2_250);

    await runKwd(creditNoteCreateCommand, { creditNote: { ...kwdBuilt.creditNote, id: `${wsKwd}_cn1` } as Record<string, unknown> });
    assert.equal(accountBalance(dbKwd.entries('transactions').map(e => e.data as unknown as Transaction), `${wsKwd}_ar`), 47_250);
    await runKwd(creditNoteUpdateCommand, { id: `${wsKwd}_cn1`, data: { status: 'open' } });
    const kwdTxs = dbKwd.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_ar`), 0);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_sales`), 0);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_tax`), 0);
  });

  it('wires one-click Draft credit note on InvoiceRecordPage -> CreditNotesView DRAFT row -> Issue button', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('invoices', 'customers', 'payments', 'auditLogs', 'transactions', 'creditNotes', 'bills', 'vendorCredits', 'vendors');

    const sentInv: Invoice = {
      id: 'inv-ui-1',
      uid: 'test-user',
      workspaceId: 'component-workspace',
      customerId: 'cust-1',
      customerName: 'Acme Corp',
      number: 'INV-2026-099',
      amountCents: 8_400,
      taxAmountCents: 400,
      taxRate: 5,
      taxVersion: 2,
      currency: 'USD',
      date: '2026-11-05',
      dueDate: '2026-12-05',
      status: 'sent',
      items: [{ id: 'l1', description: 'Audit', quantity: 1, rateCents: 8_000, amountCents: 8_000, accountId: 'acc-sales' }],
    };

    useLedgerStore.setState({
      invoices: [sentInv],
      customers: [{ id: 'cust-1', name: 'Acme Corp' } as Customer],
      payments: [],
      transactions: [],
      auditLogs: [],
      creditNotes: [],
      vendorCredits: [],
      bills: [],
      vendors: [],
    });
    useUIStore.setState({ activeTab: 'sales' });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      if (url.endsWith('/next-number')) {
        return new Response(JSON.stringify({ number: 'CN-2026-0042' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const { unmount } = render(
      <InvoiceRecordPage
        invoiceId="inv-ui-1"
        onBack={() => {}}
        onEdit={() => {}}
        onSendEmail={() => {}}
        onReceivePayment={() => {}}
        onPreviewPdf={() => {}}
        onDownloadPdf={() => {}}
        onVoid={() => {}}
        onOpenCustomer={() => {}}
      />,
    );

    const draftBtn = screen.getByRole('button', { name: /Draft credit note/i });
    await act(async () => {
      fireEvent.click(draftBtn);
    });

    await waitFor(() => assert.ok(calls.some(c => c.url.endsWith('/commands/creditnote.create'))));
    const createCall = calls.find(c => c.url.endsWith('/commands/creditnote.create'))!;
    const createdCn = (createCall.body.input as { creditNote: Record<string, unknown> }).creditNote;
    assert.equal(createdCn.status, 'draft');
    assert.equal(createdCn.number, 'CN-2026-0042');
    assert.equal(createdCn.invoiceId, 'inv-ui-1');
    assert.equal(createdCn.amountCents, 8_400);
    assert.equal(createdCn.taxAmountCents, 400);
    assert.equal(useUIStore.getState().activeTab, 'credit-notes');
    unmount();

    // Render CreditNotesView with that draft credit note and click Issue
    useLedgerStore.setState({
      creditNotes: [{
        id: 'cn-draft-42',
        uid: 'test-user',
        workspaceId: 'component-workspace',
        customerId: 'cust-1',
        customerName: 'Acme Corp',
        invoiceId: 'inv-ui-1',
        number: 'CN-2026-0042',
        amountCents: 8_400,
        remainingCents: 8_400,
        taxAmountCents: 400,
        taxVersion: 2,
        currency: 'USD',
        date: '2026-11-10',
        reason: 'Credit against Invoice INV-2026-099',
        status: 'draft',
        createdAt: '2026-11-10T00:00:00Z',
      }],
    });

    render(<CreditNotesView />);
    assert.ok(screen.getByText('DRAFT'));
    const issueBtn = screen.getByRole('button', { name: /Issue credit note CN-2026-0042/i });
    await act(async () => {
      fireEvent.click(issueBtn);
    });

    await waitFor(() => assert.ok(calls.some(c => c.url.endsWith('/commands/creditnote.update'))));
    const updateCall = calls.find(c => c.url.endsWith('/commands/creditnote.update'))!;
    const updateInput = updateCall.body.input as { id: string; data: Record<string, unknown> };
    assert.equal(updateInput.id, 'cn-draft-42');
    assert.equal(updateInput.data.status, 'open');
  });
});

it('invoice-linked issuance rechecks current eligibility and aggregate credits under concurrent requests (JPY/KWD)', async () => {
  // Serialize commits as PostgreSQL's SERIALIZABLE conflict/retry does. Both prepares can still
  // observe the same original invoice; only the in-transaction predicate decides the winner.
  class SerialDb extends MemoryDb {
    private tail: Promise<unknown> = Promise.resolve();
    override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
      const next = this.tail.then(() => super.runTransaction(handler));
      this.tail = next.catch(() => undefined);
      return next as Promise<T>;
    }
  }
  for (const [currency, total] of [['JPY', 10000], ['KWD', 100000]] as const) {
    const ws = `issue-${currency}`;
    const db = new SerialDb();
    seedBooks(db, ws, currency);
    const inv = { id: `${ws}-inv`, workspaceId: ws, customerId: `${ws}_c1`, status: 'sent', amountCents: total, currency, date: '2026-11-01' };
    db.seed(`invoices/${inv.id}`, inv);
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));
    for (const id of ['a', 'b']) {
      assert.equal((await run(creditNoteCreateCommand, { creditNote: { id, customerId: inv.customerId, invoiceId: inv.id, amountCents: total,
        remainingCents: total, currency, status: 'draft', date: '2026-11-02', number: `CN-${id}` } })).ok, true);
    }
    const outcomes = await Promise.all(['a', 'b'].map(id => run(creditNoteUpdateCommand, { id, data: { status: 'open' } })));
    assert.equal(outcomes.filter(o => o.ok).length, 1);
    assert.equal(outcomes.filter(o => !o.ok && o.status === 409).length, 1);
    const loser = db.read('creditNotes/a')?.status === 'draft' ? 'a' : 'b';
    assert.equal(db.read(`creditNotes/${loser}`)?.status, 'draft');
    const txs = db.entries('transactions').map(d => d.data as unknown as Transaction);
    assert.equal(accountBalance(txs, `${ws}_ar`), -total, 'only one invoice amount was credited');
    db.seed(`customers/${ws}_c2`, { id: `${ws}_c2`, workspaceId: ws, name: 'Other buyer' });
    // Issued but unapplied credits protect the parent too; failed corrections write nothing.
    for (const [definition, input] of [
      [invoiceUpdateCommand, { id: inv.id, data: { amountCents: total / 2 } }],
      [invoiceUpdateCommand, { id: inv.id, data: { status: 'void' } }],
      [invoiceUpdateCommand, { id: inv.id, data: { status: 'draft' } }],
      [invoiceDeleteCommand, { id: inv.id }],
      [invoiceUpdateCommand, { id: inv.id, data: { customerId: `${ws}_c2` } }],
      [invoiceUpdateCommand, { id: inv.id, data: { currency: currency === 'JPY' ? 'KWD' : 'JPY', exchangeRate: 1 } }],
    ] as const) {
      const before = JSON.stringify([db.read(`invoices/${inv.id}`), db.entries('transactions')]);
      const refused = await run(definition, input);
      assert.equal(refused.ok, false);
      if (!refused.ok) assert.equal(refused.status, 409);
      assert.equal(JSON.stringify([db.read(`invoices/${inv.id}`), db.entries('transactions')]), before);
    }
    // Standalone credits do not consume the invoice-specific cap.
    assert.equal((await run(creditNoteCreateCommand, { creditNote: { customerId: inv.customerId, amountCents: total,
      remainingCents: total, currency, status: 'open', date: '2026-11-02', number: 'standalone' } })).ok, true);
    for (const patch of [{ status: 'void' }, { currency: 'USD' }, { customerId: 'someone-else' }, { amountCents: total / 2 }]) {
      db.seed(`invoices/${inv.id}`, { ...inv, ...patch });
      const before = JSON.stringify(db.entries('transactions'));
      assert.equal((await run(creditNoteUpdateCommand, { id: loser, data: { status: 'open' } })).ok, false);
      assert.equal(JSON.stringify(db.entries('transactions')), before);
    }
    db.seed(`invoices/${inv.id}`, inv);
    const winner = loser === 'a' ? 'b' : 'a';
    assert.equal((await run(creditNoteUpdateCommand, { id: winner, data: { status: 'void' } })).ok, true);
    assert.equal((await run(invoiceUpdateCommand, { id: inv.id, data: { amountCents: total / 2 } })).ok, true, 'correct the credit first, then reduce the parent');
  }
});
