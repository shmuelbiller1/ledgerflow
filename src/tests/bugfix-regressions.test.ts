/**
 * Worked-figure and contract regression tests for:
 * OPEN-025, OPEN-126, OPEN-029, OPEN-034, OPEN-114, OPEN-116, OPEN-125, OPEN-127, OPEN-130, OPEN-138.
 * All tests run without PostgreSQL using MemoryDb and pure functions.
 */
import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
import { makeChartAccount, makeInvoice, makeTransaction } from './fixtures';
import { landInTransaction, liveLandedCostsForBill, undoLandedCostInTransaction } from '../areas/stock/server/landedCostService';
import { prepareDocumentPost } from '../server/services/documentPostService';
import { createPaymentAtomic } from '../server/services/paymentService';
import { backfillWorkspacePaymentAllocationsInTx } from '../server/services/allocationBackfillService';
import { allocationId } from '../server/services/allocationLedger';
import { buildLenderReadyPackage } from '../lib/lenderReadyPackage';
import { isWorkspaceNotFoundError } from '../server/reports/readScope';
import { createBalanceRouter } from '../server/routes/balanceRoutes';
import { reportRouter } from '../server/routes/reportRoutes';
import { buildClosing } from '../server/services/periodClosingService';
import { snapshotFromEntries } from '../server/services/balanceSnapshots';
import { contactMergeCommand } from '../server/commands/workspaceHousekeeping';
import { generalLedgerOver, salesByItemOver } from '../server/services/balanceService';
import { ledgerRewrite } from '../server/services/ledgerDoor';
import { VirtualRow } from '../components/ledger/TransactionGridShared';
import { useEntityOperations } from '../hooks/useEntityOperations';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Transaction } from '../types';
import { cleanup as domCleanup, fireEvent, render, screen } from '@testing-library/react';
import { formatTzDate } from '../lib/calendarDate';

process.env.SYSTEM_SALT = 'test-ledgerflow-salt-32b-deterministic';

describe('OPEN-126 & OPEN-025: landed cost micro-cent precision and bill mutation guard', () => {
  const seedLandedWorkspace = (db: MemoryDb, ws: string, currency: string) => {
    seedWorkspace(db, ws, { currency, members: [owner.uid], timezone: 'UTC' });
    db.seed(`chartAccounts/${ws}_ap`, { workspaceId: ws, name: 'Accounts Payable', code: '2000', type: 'liability', category: 'Payables', role: 'ap' });
    db.seed(`chartAccounts/${ws}_cash`, { workspaceId: ws, name: 'Cash', code: '1000', type: 'asset', category: 'Cash & Cash Equivalents', role: 'cash' });
    db.seed(`chartAccounts/${ws}_inv`, { workspaceId: ws, name: 'Inventory', code: '1300', type: 'asset', category: 'Inventory', role: 'inventory' });
    db.seed(`chartAccounts/${ws}_cogs`, { workspaceId: ws, name: 'COGS', code: '5000', type: 'expense', category: 'COGS', role: 'cogs' });
    db.seed(`chartAccounts/${ws}_freight`, { workspaceId: ws, name: 'Freight', code: '5100', type: 'expense', category: 'Freight', role: 'expense' });
    // 3 units at 100 minor units (100_000_000 micro-units) each = 300 total
    db.seed(`inventory/${ws}_item1`, {
      workspaceId: ws, name: 'Bolt', itemType: 'stock', quantityAtHand: 3, unitCostCents: 100, unitCostMicroCents: 100_000_000,
    });
    const today = formatTzDate(new Date(), 'UTC');
    db.seed(`bills/${ws}_rcpt1`, {
      workspaceId: ws, vendorId: 'v1', date: today, dueDate: today, status: 'unpaid', currency, exchangeRate: 1,
      amountCents: 300, splits: [{ itemId: `${ws}_item1`, accountId: `${ws}_inv`, quantity: 3, amountCents: 300 }],
    });
    db.seed(`bills/${ws}_chg1`, {
      workspaceId: ws, vendorId: 'v2', date: today, dueDate: today, status: 'unpaid', currency, exchangeRate: 1,
      amountCents: 1, splits: [{ accountId: `${ws}_freight`, amountCents: 1, description: 'Freight' }],
    });
    db.seed(`transactions/${ws}_tx1`, {
      workspaceId: ws, uid: owner.uid, date: today, currency, exchangeRate: 1, status: 'completed', type: 'actual',
      totalAmountCents: 300, description: 'Receipt bill', metadata: { billId: `${ws}_rcpt1` },
      lines: [{ id: 'l1', accountId: `${ws}_inv`, amountCents: 300 }, { id: 'l2', accountId: `${ws}_ap`, amountCents: -300 }],
    });
    db.seed(`transactions/${ws}_tx_chg1`, {
      workspaceId: ws, uid: owner.uid, date: today, currency, exchangeRate: 1, status: 'completed', type: 'actual',
      totalAmountCents: 1, description: 'Charge bill', metadata: { billId: `${ws}_chg1` },
      lines: [{ id: 'l1', accountId: `${ws}_freight`, amountCents: 1 }, { id: 'l2', accountId: `${ws}_ap`, amountCents: -1 }],
    });
    db.seed(`stockMoves/${ws}_mv1`, {
      workspaceId: ws, itemId: `${ws}_item1`, itemName: 'Bolt', date: today, seq: '000001',
      kind: 'purchase', quantity: 3, quantityBefore: 0, quantityAfter: 3, unitCostCents: 100, valueCents: 300,
      transactionId: `${ws}_tx1`, documentType: 'bill', documentId: `${ws}_rcpt1`, documentLine: 0,
    });
    return today;
  };

  for (const currency of ['USD', 'JPY'] as const) {
    test(`OPEN-126 (${currency}): 1 minor unit landed on 3 units updates unitCostMicroCents and undo restores it exactly`, async () => {
      const ws = `ws_lc_${currency.toLowerCase()}`;
      const db = new MemoryDb();
      const today = seedLandedWorkspace(db, ws, currency);

      const posted = await db.runTransaction(t => landInTransaction(db as never, t as never, {
        workspaceId: ws, user: owner, charge: { kind: 'bill', billId: `${ws}_chg1`, line: 0 },
        receiptBillIds: [`${ws}_rcpt1`], basis: 'value', date: today,
      }));
      assert.equal(posted.posted, true);
      const after = (await db.collection('inventory').doc(`${ws}_item1`).get()).data()!;
      // Old code computed movingAverageCents(3, 100, 1, 3) === 100 and skipped updating unitCostMicroCents!
      assert.equal(after.unitCostCents, 100);
      assert.equal(after.unitCostMicroCents, 100_333_333, `${currency}: 3 * 100_333_333 ≈ 301_000_000 (no lost minor unit)`);

      // Undo restores exact 100_000_000 micro-units
      const undone = await db.runTransaction(t => undoLandedCostInTransaction(db as never, t as never, {
        workspaceId: ws, user: owner, entryId: posted.entryId,
      }));
      assert.equal(undone.replayed, false);
      const restored = (await db.collection('inventory').doc(`${ws}_item1`).get()).data()!;
      assert.equal(restored.unitCostMicroCents, 100_000_000);
      assert.equal(restored.unitCostCents, 100);
    });
  }

  test('OPEN-025: live landed cost blocks voiding, deleting, or repricing charge/receipt bills, allows paying, unblocks after undo', async () => {
    const ws = 'ws_lc_guard';
    const db = new MemoryDb();
    const today = seedLandedWorkspace(db, ws, 'USD');
    const posted = await db.runTransaction(t => landInTransaction(db as never, t as never, {
      workspaceId: ws, user: owner, charge: { kind: 'bill', billId: `${ws}_chg1`, line: 0 },
      receiptBillIds: [`${ws}_rcpt1`], basis: 'value', date: today,
    }));

    assert.deepEqual(await liveLandedCostsForBill(db as never, ws, `${ws}_chg1`), [{ id: posted.entryId, role: 'charge' }]);
    assert.deepEqual(await liveLandedCostsForBill(db as never, ws, `${ws}_rcpt1`), [{ id: posted.entryId, role: 'receipt' }]);

    // Voiding charge bill is refused with 409
    await assert.rejects(
      prepareDocumentPost(db as never, owner, { workspaceId: ws, collection: 'bills', action: 'update', docId: `${ws}_chg1`, data: { status: 'void' } }),
      (err: unknown) => (err as { status?: number; body?: { error?: string } }).status === 409 && /landed cost/i.test(String((err as { body?: { error?: string } }).body?.error)),
    );
    // Deleting receipt bill is refused with 409
    await assert.rejects(
      prepareDocumentPost(db as never, owner, { workspaceId: ws, collection: 'bills', action: 'delete', docId: `${ws}_rcpt1`, data: {} }),
      (err: unknown) => (err as { status?: number }).status === 409,
    );
    // Repricing charge bill is refused with 409 (both update and create-over-existing)
    await assert.rejects(
      prepareDocumentPost(db as never, owner, {
        workspaceId: ws, collection: 'bills', action: 'update', docId: `${ws}_chg1`,
        data: { amountCents: 99, splits: [{ accountId: `${ws}_freight`, amountCents: 99 }] },
      }),
      (err: unknown) => (err as { status?: number }).status === 409,
    );
    await assert.rejects(
      prepareDocumentPost(db as never, owner, {
        workspaceId: ws, collection: 'bills', action: 'create', docId: `${ws}_chg1`,
        data: { vendorId: `${ws}_v`, status: 'open', date: today, currency: 'USD', amountCents: 99, totalCents: 99, splits: [{ accountId: `${ws}_freight`, amountCents: 99 }] },
      }),
      (err: unknown) => (err as { status?: number }).status === 409,
    );

    // Paying through the real payment service remains allowed; a document save may not forge Paid.
    const paid = await createPaymentAtomic(db as never, {
      workspaceId: ws, uid: owner.uid, paymentDate: today, amountCents: 1,
      vendorId: 'v2', entityName: 'Vendor 2', cashAccountId: `${ws}_cash`,
      allocations: [{ documentId: `${ws}_chg1`, documentType: 'bill', amountCents: 1 }],
    });
    assert.equal(paid.payment.status, 'posted');
    const paidBill = (await db.collection('bills').doc(`${ws}_chg1`).get()).data();
    assert.equal(paidBill?.status, 'paid');
    assert.equal(paidBill?.amountPaidCents, 1);

    // After undo, bill guard clears
    await db.runTransaction(t => undoLandedCostInTransaction(db as never, t as never, {
      workspaceId: ws, user: owner, entryId: posted.entryId,
    }));
    assert.deepEqual(await liveLandedCostsForBill(db as never, ws, `${ws}_chg1`), []);
    assert.deepEqual(await liveLandedCostsForBill(db as never, ws, `${ws}_rcpt1`), []);
    const afterUndoVoid = await prepareDocumentPost(db as never, owner, {
      workspaceId: ws, collection: 'bills', action: 'update', docId: `${ws}_rcpt1`, data: { status: 'void' },
    });
    assert.equal(afterUndoVoid.document.status, 'void');
  });
});

describe('OPEN-029: allocation backfill deduplicates against live write-offs', () => {
  for (const currency of ['USD', 'KWD'] as const) {
    test(`skips live write-off keyed by writeOffTransactionId (${currency}) and backfills when absent`, async () => {
      const ws = `ws_bf_${currency.toLowerCase()}`;
      const db = new MemoryDb();
      seedWorkspace(db, ws, { currency, members: [owner.uid] });
      const liveTxId = 'tx_wo_live_1';
      const invLive = 'inv_live';
      const invLegacy = 'inv_legacy';
      const invMissing = 'inv_missing';
      db.seed(`invoices/${invLive}`, { workspaceId: ws, customerId: 'c1', status: 'sent', date: '2026-03-01', currency, amountCents: 5000, writtenOffCents: 5000, writtenOffAt: '2026-03-10', writeOffTransactionId: liveTxId });
      db.seed(`invoices/${invLegacy}`, { workspaceId: ws, customerId: 'c1', status: 'sent', date: '2026-03-01', currency, amountCents: 3000, writtenOffCents: 3000, writtenOffAt: '2026-03-10', writeOffTransactionId: 'tx_wo_legacy_2' });
      db.seed(`invoices/${invMissing}`, { workspaceId: ws, customerId: 'c1', status: 'sent', date: '2026-03-01', currency, amountCents: 2000, writtenOffCents: 2000, writtenOffAt: '2026-03-10', writeOffTransactionId: 'tx_wo_new_3' });

      const liveId = allocationId('write_off', liveTxId, liveTxId, invLive);
      db.seed(`paymentAllocations/${liveId}`, {
        id: liveId, workspaceId: ws, side: 'receivable', partyId: 'c1', documentType: 'invoice', documentId: invLive,
        kind: 'write_off', sourceType: 'writeOff', sourceId: liveTxId, operationId: liveTxId, date: '2026-03-10',
        amountCents: 5000, currency, documentRate: 1, settlementRate: 1, baseClearedCents: 5000, baseSettledCents: 5000, realizedFxCents: 0, transactionId: liveTxId,
      });
      const legacyId = allocationId('write_off', invLegacy, invLegacy, invLegacy);
      db.seed(`paymentAllocations/${legacyId}`, {
        id: legacyId, workspaceId: ws, side: 'receivable', partyId: 'c1', documentType: 'invoice', documentId: invLegacy,
        kind: 'write_off', sourceType: 'writeOff', sourceId: invLegacy, operationId: invLegacy, date: '2026-03-10',
        amountCents: 3000, currency, documentRate: 1, settlementRate: 1, baseClearedCents: 3000, baseSettledCents: 3000, realizedFxCents: 0, transactionId: 'tx_wo_legacy_2',
      });

      const res = await db.runTransaction(tx => backfillWorkspacePaymentAllocationsInTx(db as never, tx as never, { workspaceId: ws, actorUid: owner.uid, dryRun: false }));
      assert.equal(res.skippedExistingCount, 2, 'live write-off and legacy backfilled write-off are both skipped');
      assert.equal(res.createdCount, 1, 'only the missing write-off is created');
      const createdId = allocationId('write_off', 'tx_wo_new_3', 'tx_wo_new_3', invMissing);
      assert.equal((await db.collection('paymentAllocations').doc(createdId).get()).exists, true);
      assert.equal((await db.collection('paymentAllocations').doc(allocationId('write_off', invLive, invLive, invLive)).get()).exists, false, 'no duplicate row created for invLive');
    });
  }
});

describe('OPEN-034: lender-ready package classifies fx_rounding (8999) by account statement type', () => {
  for (const currency of ['USD', 'JPY'] as const) {
    test(`${currency}: FX loss on 8999 (role fx_rounding, type expense) hits P&L expense, not total assets`, () => {
      const accounts: ChartAccount[] = [
        makeChartAccount({ id: 'cash', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
        makeChartAccount({ id: 'eq', code: '3000', name: 'Equity', type: 'equity', category: 'Equity' }),
        makeChartAccount({ id: 'fx', code: '8999', name: 'Foreign Exchange Gain/Loss & Rounding', type: 'expense', category: 'Rounding Differences', subtype: 'rounding', role: 'fx_rounding' }),
        makeChartAccount({ id: 'fxgain', code: '4999', name: 'FX Gain', type: 'income', category: 'Revenue', role: 'fx_rounding' }),
      ];
      const txs: Transaction[] = [
        makeTransaction({ id: 't1', date: '2026-01-02', currency, lines: [{ accountId: 'cash', amountCents: 10000 }, { accountId: 'eq', amountCents: -10000 }] }),
        makeTransaction({ id: 't2', date: '2026-02-01', currency, lines: [{ accountId: 'fx', amountCents: 500 }, { accountId: 'cash', amountCents: -500 }] }),
        makeTransaction({ id: 't3', date: '2026-02-02', currency, lines: [{ accountId: 'cash', amountCents: 200 }, { accountId: 'fxgain', amountCents: -200 }] }),
      ];
      const pkg = buildLenderReadyPackage({
        workspace: { id: 'ws1', name: 'Co', currency },
        period: { from: '2026-01-01', to: '2026-12-31' },
        generatedAt: '2026-12-31T00:00:00Z',
        accounts, transactions: txs, invoices: [], bills: [], auditLogs: [],
      });
      assert.equal(pkg.summary.revenueCents, 200);
      assert.equal(pkg.summary.expenseCents, 500);
      assert.equal(pkg.summary.netIncomeCents, -300);
      assert.equal(pkg.summary.totalAssetsCents, 9700, '8999 debit must not inflate total assets');
      assert.equal(pkg.summary.balancedBalanceSheet, true);
    });
  }
});

describe('OPEN-114: only explicit workspace-missing errors become 404 Workspace not found', () => {
  test('isWorkspaceNotFoundError matches workspace-missing messages only', () => {
    assert.equal(isWorkspaceNotFoundError('NOT_FOUND'), true);
    assert.equal(isWorkspaceNotFoundError('NOT_FOUND: Workspace not found.'), true);
    assert.equal(isWorkspaceNotFoundError('Workspace not found.'), true);
    assert.equal(isWorkspaceNotFoundError('Workspace not found'), true);
    assert.equal(isWorkspaceNotFoundError('Item not found'), false);
    assert.equal(isWorkspaceNotFoundError('Account not found in chart'), false);
    assert.equal(isWorkspaceNotFoundError('RECORD_NOT_FOUND'), false);
    assert.equal(isWorkspaceNotFoundError('function compute_x not found'), false);
  });

  test('balanceRoutes and reportRoutes return 500 with real error instead of 404 Workspace not found for unrelated errors', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, 'ws1', { currency: 'USD', members: [owner.uid] });
    const throwingDb = {
      sandboxId: undefined,
      collection: (name: string) => {
        if (name === 'workspaces') return db.collection(name);
        throw new Error('Item not found during computation');
      },
    };
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { user: typeof owner }).user = owner;
      next();
    });
    app.use('/balances', createBalanceRouter(throwingDb as never, throwingDb as never));
    app.use('/reports', reportRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const balRes = await fetch(`${base}/balances?workspaceId=ws1&asOf=2026-06-01`);
      assert.equal(balRes.status, 500);
      const balBody = await balRes.json() as { message: string };
      assert.doesNotMatch(balBody.message, /Workspace not found/i);
    } finally {
      await new Promise<void>((r, j) => server.close(e => e ? j(e) : r()));
    }
  });
});

describe('OPEN-116: retrying a failed Save & Send update still emails the invoice', () => {
  test('attempt 2 sees status=sent (from dropped attempt 1 commit) and still calls /api/v1/email/send with same idempotency key', async () => {
    useAuthStore.setState({
      user: { uid: owner.uid, email: owner.email } as never,
      currentWorkspaceId: 'ws_retry',
      isGuest: false,
      workspaces: [{ id: 'ws_retry', name: 'Retry Co', currency: 'USD', uid: owner.uid, members: [owner.uid] }] as never,
    });
    useLedgerStore.setState({
      invoices: [makeInvoice({ id: 'inv_1', workspaceId: 'ws_retry', status: 'draft', customerId: 'c1', amountCents: 1000 })],
      customers: [{ id: 'c1', workspaceId: 'ws_retry', name: 'Acme', email: 'acme@example.com' }] as never,
    });

    const commandKeys: string[] = [];
    const emailCalls: string[] = [];
    let updateAttempts = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/commands/invoice.update')) {
        updateAttempts += 1;
        const headers = new Headers(init?.headers);
        commandKeys.push(headers.get('Idempotency-Key') || '');
        if (updateAttempts === 1) {
          // Simulate server committed status=sent before connection dropped
          useLedgerStore.setState({
            invoices: [makeInvoice({ id: 'inv_1', workspaceId: 'ws_retry', status: 'sent', customerId: 'c1', amountCents: 1000 })],
          });
          return new Response(JSON.stringify({ status: 'error', message: 'Gateway timeout' }), { status: 503, headers: { 'content-type': 'application/json' } });
        }
        return Response.json({ status: 'success', data: { id: 'inv_1', document: { id: 'inv_1', status: 'sent' } } });
      }
      if (url.includes('/email') || url.includes('/mail') || url.includes('/send')) {
        emailCalls.push(url);
        return Response.json({ status: 'success', to: 'acme@example.com' });
      }
      return Response.json({ status: 'success' });
    }) as typeof fetch;

    try {
      const { result } = renderHook(() => useEntityOperations());
      await act(async () => {
        await assert.rejects(
          result.current.updateEntity('invoices', 'inv_1', { status: 'sent' }, 'Invoice sent'),
          /Gateway timeout/,
        );
      });
      assert.ok(result.current.lastSaveFailure?.retryable, '503 should record a retryable failure');

      await act(async () => {
        await result.current.retryLastSave();
      });
      assert.equal(updateAttempts, 2);
      assert.equal(commandKeys[0], commandKeys[1], 'retry reuses identical idempotency key');
      assert.equal(emailCalls.length, 1, 'retry MUST still email the invoice even though previousInvoice is now sent');
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });
});

describe('OPEN-125: buildClosing honors homeCurrency (USD & JPY)', () => {
  test('JPY closing matches snapshotFromEntries instead of scaling foreign USD entry by 100×', () => {
    const accounts: ChartAccount[] = [
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'revenue', category: 'Revenue' }),
    ];
    // USD 10.00 (1000 cents) at 150 JPY/USD = 1500 JPY (NO stored baseAmountCents)
    const entries: Transaction[] = [
      makeTransaction({
        id: 't_fx', date: '2026-03-01', currency: 'USD', exchangeRate: 150,
        lines: [{ accountId: 'cash', amountCents: 1000 }, { accountId: 'sales', amountCents: -1000 }],
      }),
    ];
    const snap = snapshotFromEntries('ws_jpy', '2026-12-31', accounts, entries, 'owner', 'JPY');
    const closing = buildClosing({
      workspaceId: 'ws_jpy', yearStart: '2026-01-01', yearEnd: '2026-12-31', version: 1,
      accounts, entries, snapshot: snap, uid: 'owner', at: '2026-12-31T00:00:00Z', homeCurrency: 'JPY',
    });
    assert.equal(snap.retainedEarnings, 1500);
    assert.equal(closing.profitAndLoss.netIncome, 1500, 'must match snapshotFromEntries (1500 JPY, not 150000)');
    assert.equal(closing.balanceSheet.totalAssets, 1500);
    assert.equal(closing.balanceSheet.isBalanced, true);
  });
});

describe('OPEN-127: contactMergeCommand preview never falsely claims the person confirmed', () => {
  test('preview states confirmSameBusiness is set rather than "The person confirmed"', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, 'ws_m', { members: [owner.uid] });
    db.seed('customers/c1', { workspaceId: 'ws_m', name: 'Alpha Corp', email: 'a@alpha.test' });
    db.seed('customers/c2', { workspaceId: 'ws_m', name: 'Zeta LLC', email: 'z@zeta.test' });
    const deps = runnerDependencies(db);
    const preview = await contactMergeCommand.preview!(
      { db: db as never, workspaceId: 'ws_m', actor: owner.uid, email: owner.email, role: 'owner', workspace: {}, today: '2026-12-16', deps } as never,
      { side: 'customer', keepId: 'c1', mergeId: 'c2', confirmSameBusiness: true },
    );
    const text = preview.lines.join(' ');
    assert.doesNotMatch(text, /The person confirmed/i);
    assert.match(text, /confirmSameBusiness is set/i);
  });
});

describe('OPEN-130: generalLedgerOver passes workspace homeCurrency to computeGeneralLedger', () => {
  test('JPY workspace opening line uses JPY (0 decimals), not 100× USD fallback', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, 'ws_gl_jpy', { currency: 'JPY', members: [owner.uid] });
    db.seed('chartAccounts/cash', { workspaceId: 'ws_gl_jpy', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' });
    db.seed('chartAccounts/sales', { workspaceId: 'ws_gl_jpy', code: '4000', name: 'Sales', type: 'revenue', category: 'Revenue' });
    // Opening entry before 2026-03-01: USD 10.00 (1000 cents) at 150 JPY/USD = 1500 JPY
    db.seed('transactions/t_open', {
      workspaceId: 'ws_gl_jpy', date: '2026-02-01', currency: 'USD', exchangeRate: 150, status: 'completed', type: 'actual',
      lines: [{ accountId: 'cash', amountCents: 1000 }, { accountId: 'sales', amountCents: -1000 }],
    });
    // Period entry inside 2026-03-01..2026-03-31: USD 2.00 (200 cents) at 150 JPY/USD = 300 JPY
    db.seed('transactions/t_in', {
      workspaceId: 'ws_gl_jpy', date: '2026-03-05', currency: 'USD', exchangeRate: 150, status: 'completed', type: 'actual',
      lines: [{ accountId: 'cash', amountCents: 200 }, { accountId: 'sales', amountCents: -200 }],
    });
    const { ledger } = await generalLedgerOver(db as never, 'ws_gl_jpy', '2026-03-01', '2026-03-31');
    const cash = ledger.accounts.find(a => a.accountId === 'cash')!;
    assert.equal(cash.openingBalanceCents, 1500);
    assert.equal(cash.periodDebitsCents, 300, 'period debit must be 300 JPY, not 30000');
    assert.equal(cash.endingBalanceCents, 1800);
  });
});

describe('OPEN-071 server loader: salesByItemOver loads credited invoices outside the reporting period', () => {
  test('March credit note against a February Widget invoice attributes to Widget without recognizing February sales', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, 'ws_cn_ctx', { currency: 'USD', members: [owner.uid] });
    db.seed('chartAccounts/cogs', { workspaceId: 'ws_cn_ctx', code: '5000', name: 'COGS', type: 'expense', category: 'Cost of Goods Sold', role: 'cogs' });
    db.seed('inventory/item-w', { workspaceId: 'ws_cn_ctx', name: 'Widget', sku: 'W-1', unitCostCents: 400 });
    db.seed('invoices/inv-feb', {
      workspaceId: 'ws_cn_ctx', customerId: 'c1', date: '2026-02-15', status: 'sent', currency: 'USD',
      amountCents: 1000, totalCents: 1000,
      items: [{ id: 'l1', itemId: 'item-w', description: 'Widget', quantity: 1, rateCents: 1000, amountCents: 1000 }],
    });
    db.seed('creditNotes/cn-mar', {
      workspaceId: 'ws_cn_ctx', customerId: 'c1', invoiceId: 'inv-feb', date: '2026-03-10', status: 'open', currency: 'USD',
      amountCents: 300, taxAmountCents: 0, taxVersion: 2, remainingCents: 300,
    });
    const report = await salesByItemOver(db as never, 'ws_cn_ctx', '2026-03-01', '2026-03-31');
    assert.equal(report.invoicesRead, 0, 'out-of-period context invoice must not inflate invoicesRead');
    const widget = report.rows.find(r => r.key === 'item-w');
    assert.ok(widget, 'March credit must be attributed to Widget rather than No item');
    assert.equal(widget.salesCents, -300);
    assert.equal(report.rows.find(r => r.key === '__no_item__'), undefined);
    assert.equal(report.totals.salesCents, -300);
  });
});

describe('OPEN-138: grid project edit updates dimensions.project and ledgerRewrite canonicalizes dimensions', () => {
  test('ledgerRewrite canonicalizes line dimensions before writing', () => {
    const written: Record<string, unknown>[] = [];
    const tx = { update: (_ref: unknown, data: Record<string, unknown>) => written.push(data) };
    ledgerRewrite(tx, 'ref', {
      workspaceId: 'ws1', currency: 'USD', status: 'completed',
      lines: [{ accountId: 'a1', amountCents: 100, project: 'Alpha' }, { accountId: 'a2', amountCents: -100, project: 'Alpha' }],
    });
    assert.equal(written.length, 1);
    const lines = written[0].lines as Array<{ project?: string; dimensions?: Record<string, string> }>;
    assert.equal(lines[0].dimensions?.project, 'Alpha');
  });

  test('TransactionGridRow project edit writes both line.project and line.dimensions.project (and clears on blank)', () => {
    const updates: Array<Record<string, unknown>> = [];
    const rowTx = makeTransaction({
      id: 'tx_p1', date: '2026-03-01', project: 'Old',
      lines: [
        { accountId: 'a1', amountCents: 100, project: 'Old', dimensions: { project: 'Old', class: 'HQ' } },
        { accountId: 'a2', amountCents: -100, project: 'Old', dimensions: { project: 'Old' } },
      ],
    });
    const baseData = {
      transactions: [rowTx],
      isCompactMode: false, isProMode: false, isTabletGrid: false, isMobileGrid: false,
      hiddenColumns: new Set<string>(), columnLayout: undefined,
      selectedIds: new Set<string>(),
      toggleSelect: () => {}, toggleSelectRow: () => {},
      editingCell: { id: 'tx_p1', field: 'project' },
      setEditingCell: () => {}, onUpdate: (_id: string, patch: Record<string, unknown>) => updates.push(patch),
      onSelect: () => {}, focusedCell: null, setFocusedCell: () => {},
      onInspect: () => {}, onDelete: () => {}, onDuplicate: () => {}, onReverse: () => {},
      onToggleFlag: () => {}, onEditDetails: () => {}, onReverseAndCorrect: () => {}, setSplittingTxId: () => {},
      formatCurrency: (v: number) => String(v), dateFormat: 'YYYY-MM-DD',
      gridCols: '1fr', anomalyMap: new Map(), deterministicConflicts: new Map(), searchTerm: '',
      activeCellId: null, setActiveCellId: () => {},
      density: 'comfortable' as const, currency: 'USD',
      gridTemplateColumns: '1fr', columnOrder: ['project'],
      accountMap: new Map(),
      onToggleClear: () => {},
    };
    const { rerender } = render(React.createElement(VirtualRow, { index: 0, style: {}, data: baseData as never }));
    const input = screen.getByLabelText('Transaction project') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'New' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    assert.equal(updates.length, 1);
    const afterNew = updates[0].lines as Array<{ project: string; dimensions?: Record<string, string> }>;
    assert.equal(afterNew[0].project, 'New');
    assert.equal(afterNew[0].dimensions?.project, 'New');
    assert.equal(afterNew[0].dimensions?.class, 'HQ');

    // Clearing project deletes dimensions.project while preserving unrelated dimensions
    rerender(React.createElement(VirtualRow, { index: 0, style: {}, data: baseData as never }));
    const input2 = screen.getByLabelText('Transaction project') as HTMLInputElement;
    fireEvent.change(input2, { target: { value: '' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    const afterClear = updates[1].lines as Array<{ project: string; dimensions?: Record<string, string> }>;
    assert.equal(afterClear[0].project, '');
    assert.equal('project' in (afterClear[0].dimensions || {}), false);
    assert.equal(afterClear[0].dimensions?.class, 'HQ');
    domCleanup();
  });
});
