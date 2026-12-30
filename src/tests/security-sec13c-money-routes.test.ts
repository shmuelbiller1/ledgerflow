/**
 * SEC-13 slice (c): Route authorization tests for all 39 previously-untested
 * money, ledger, reconciliation, fixed-asset, payroll, and stock/landed-cost
 * Express routes across 13 route modules:
 *   - badDebtRoutes.ts (2)
 *   - accountMergeRoutes.ts (2)
 *   - assetCreateRoutes.ts (1)
 *   - assetDisposalRoutes.ts (2)
 *   - assetTransferRoutes.ts (2)
 *   - placeInServiceRoutes.ts (2)
 *   - landedCostRoutes.ts (2)
 *   - stockClosingRoutes.ts (2)
 *   - payRunRoutes.ts (7)
 *   - payrollImportRoutes.ts (1)
 *   - transactions/bulkRoutes.ts (4)
 *   - transactions/reconcileRoutes.ts (9)
 *   - transactions/reverseRoutes.ts (2)
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13c-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13c-test-session-secret-32-characters!!';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { badDebtRouter } from '../server/routes/badDebtRoutes';
import { accountMergeRouter } from '../server/routes/accountMergeRoutes';
import { assetCreateRouter } from '../areas/assets/routes/assetCreateRoutes';
import { assetDisposalRouter } from '../areas/assets/routes/assetDisposalRoutes';
import { assetTransferRouter } from '../areas/assets/routes/assetTransferRoutes';
import { placeInServiceRouter } from '../areas/assets/routes/placeInServiceRoutes';
import { landedCostRouter } from '../server/routes/landedCostRoutes';
import { registerStockClosingRoutes } from '../areas/stock/routes/stockClosingRoutes';
import { payRunRouter } from '../areas/payroll/routes/payRunRoutes';
import { payrollImportRouter } from '../areas/payroll/routes/payrollImportRoutes';
import { registerTransactionBulkRoutes } from '../server/routes/transactions/bulkRoutes';
import { registerReconcileRoutes } from '../areas/banking/routes/reconcileRoutes';
import { registerReverseRoutes } from '../server/routes/transactions/reverseRoutes';
import { requireLedgerWriter } from '../server/middleware/requireLedgerWriter';
import { invoiceWriteOffCommand, invoiceWriteOffReverseCommand } from '../server/commands/documentAdjustments';
import { accountMergeCommand, accountMergePreviewCommand } from '../server/commands/workspaceHousekeeping';
import {
  assetCreateCommand,
  assetDisposeCommand,
  assetPlaceInServiceCommand,
  assetTransferCommand,
  assetUndoDisposalCommand,
  assetUndoPlaceInServiceCommand,
  assetUndoTransferCommand,
} from '../areas/assets/commands/assets';
import {
  payRunApprovalCommand,
  payRunApproveCommand,
  payRunPostCommand,
  payRunRejectCommand,
  payRunUndoCommand,
  payrollImportCommand,
  payrollPostingCommand,
} from '../areas/payroll/commands/payroll';
import {
  inventoryLandedCostCommand,
  inventoryLandedCostUndoCommand,
  inventoryStockClosingCommand,
} from '../areas/stock/commands/inventory';
import {
  bankLinePayCommand,
  bankLineSplitCommand,
  bankRulesRerunCommand,
  clearEntriesCommand,
  completeReconciliationCommand,
  reconcileCommand,
  updateBankLineCommand,
} from '../areas/banking/commands/reconciliations';
import { transactionsBatchCommand, transactionsRecategorizeCommand } from '../server/commands/transactions';
import { dimensionsMigrateCommand } from '../server/commands/transactionHousekeeping';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { journalIntercompanyCommand } from '../server/commands/journalIntercompany';
import {
  bootSec13LiveContext,
  verifyCrossWorkspaceAndRoleGates,
  verifyUnauthenticatedGate,
  type Sec13LiveContext,
  type Sec13RouteSpec,
} from './helpers/sec13RouteMatrix';

const SLICE_C_ROUTES: readonly Sec13RouteSpec[] = [
  // badDebtRoutes.ts (2) — owner / accountant
  {
    label: 'badDebtRoutes POST /:invoiceId/write-off',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/invoices/inv_missing/write-off`,
    body: () => ({ date: '2026-07-15', badDebtAccountId: 'acc_exp' }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'badDebtRoutes POST /:invoiceId/write-off/reverse',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/invoices/inv_missing/write-off/reverse`,
    body: () => ({ date: '2026-07-16' }),
    refusedRole: 'bookkeeper',
  },
  // accountMergeRoutes.ts (2) — owner / accountant
  {
    label: 'accountMergeRoutes POST /merge/preview',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/chart-accounts/merge/preview`,
    body: () => ({ fromId: 'acc_a', intoId: 'acc_b' }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'accountMergeRoutes POST /merge',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/chart-accounts/merge`,
    body: () => ({ fromId: 'acc_a', intoId: 'acc_b' }),
    refusedRole: 'bookkeeper',
  },
  // assetCreateRoutes.ts (1) — owner / accountant / bookkeeper
  {
    label: 'assetCreateRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/assets`,
    body: () => ({
      name: 'Delivery Van',
      assetAccountId: 'acc_equip',
      paymentAccountId: 'acc_bank',
      costCents: 1200,
      boughtDate: '2026-07-15',
      usefulLifeMonths: 24,
    }),
    refusedRole: 'viewer',
  },
  // assetDisposalRoutes.ts (2) — owner / accountant / bookkeeper
  {
    label: 'assetDisposalRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/disposal`,
    body: () => ({ date: '2026-07-15', proceedsCents: 0 }),
    refusedRole: 'viewer',
  },
  {
    label: 'assetDisposalRoutes DELETE /',
    method: 'DELETE',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/disposal`,
    refusedRole: 'viewer',
  },
  // assetTransferRoutes.ts (2) — owner / accountant / bookkeeper
  {
    label: 'assetTransferRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/transfer`,
    body: () => ({ date: '2026-07-15', location: 'HQ' }),
    refusedRole: 'viewer',
  },
  {
    label: 'assetTransferRoutes DELETE /',
    method: 'DELETE',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/transfer`,
    refusedRole: 'viewer',
  },
  // placeInServiceRoutes.ts (2) — owner / accountant / bookkeeper
  {
    label: 'placeInServiceRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/in-service`,
    body: () => ({ date: '2026-07-15', assetAccountId: 'acc_equip' }),
    refusedRole: 'viewer',
  },
  {
    label: 'placeInServiceRoutes DELETE /',
    method: 'DELETE',
    path: (ws) => `/api/v1/workspaces/${ws}/assets/ast_missing/in-service`,
    refusedRole: 'viewer',
  },
  // payRunRoutes.ts (7) + payrollImportRoutes.ts (1)
  {
    label: 'payRunRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs`,
    body: () => ({
      date: '2026-07-31',
      wagesAccountId: 'acc_w',
      employerTaxAccountId: 'acc_et',
      taxPayableAccountId: 'acc_tp',
      netPayAccountId: 'acc_np',
      employees: [],
    }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'payRunRoutes DELETE /:payRunId',
    method: 'DELETE',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/pr_missing`,
    refusedRole: 'bookkeeper',
  },
  {
    label: 'payRunRoutes PUT /approval',
    method: 'PUT',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/approval`,
    body: () => ({ required: false }),
    refusedRole: 'accountant',
  },
  {
    label: 'payRunRoutes PUT /posting',
    method: 'PUT',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/posting`,
    body: () => ({ enabled: false }),
    refusedRole: 'accountant',
  },
  {
    label: 'payRunRoutes POST /:payRunId/approve',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/pr_missing/approve`,
    body: () => ({}),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'payRunRoutes POST /:payRunId/reject',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/pr_missing/reject`,
    body: () => ({ note: 'Recheck hours' }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'payRunRoutes GET /:payRunId/payslips/:employeeId',
    method: 'GET',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/pr_missing/payslips/emp_1`,
    refusedRole: 'bookkeeper',
  },
  {
    label: 'payrollImportRoutes POST /',
    method: 'POST',
    path: (ws) => `/api/v1/workspaces/${ws}/pay-runs/imports`,
    body: () => ({
      provider: 'gusto',
      csv: 'Pay Date,Gross Pay,Employer Taxes,Employee Taxes,Net Pay\n2026-07-31,1000.00,100.00,200.00,800.00\n',
      wagesAccountId: 'acc_w',
      employerTaxAccountId: 'acc_et',
      taxPayableAccountId: 'acc_tp',
      netPayAccountId: 'acc_np',
    }),
    refusedRole: 'bookkeeper',
  },
  // landedCostRoutes.ts (2) — owner / accountant
  {
    label: 'landedCostRoutes POST /',
    method: 'POST',
    path: () => '/api/v1/inventory/landed-cost',
    body: (ws) => ({ workspaceId: ws, charge: { billId: 'bill_missing' }, receiptBillIds: ['rcpt_1'], basis: 'value', dryRun: true }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'landedCostRoutes POST /:entryId/undo',
    method: 'POST',
    path: () => '/api/v1/inventory/landed-cost/lc_missing/undo',
    body: (ws) => ({ workspaceId: ws }),
    refusedRole: 'bookkeeper',
  },
  // stockClosingRoutes.ts (2) — POST owner only; GET any workspace member
  {
    label: 'stockClosingRoutes POST /stock-closing',
    method: 'POST',
    path: () => '/api/v1/inventory/stock-closing',
    body: (ws) => ({ workspaceId: ws, asOf: '2026-06-30' }),
    refusedRole: 'accountant',
  },
  {
    label: 'stockClosingRoutes GET /stock-closing',
    method: 'GET',
    path: (ws) => `/api/v1/inventory/stock-closing?workspaceId=${encodeURIComponent(ws)}`,
    refusedRole: null,
  },
  // transactions/bulkRoutes.ts (4) — owner / accountant / bookkeeper
  {
    label: 'bulkRoutes POST /bulk',
    method: 'POST',
    path: () => '/api/v1/transactions/bulk',
    body: (ws) => ({ workspaceId: ws, transactions: [] }),
    refusedRole: 'viewer',
  },
  {
    label: 'bulkRoutes POST /recategorize',
    method: 'POST',
    path: () => '/api/v1/transactions/recategorize',
    body: (ws) => ({ workspaceId: ws, transactionIds: ['tx_missing'], accountId: 'acc_exp' }),
    refusedRole: 'viewer',
  },
  {
    label: 'bulkRoutes POST /batch',
    method: 'POST',
    path: () => '/api/v1/transactions/batch',
    body: (ws) => ({ workspaceId: ws, updates: [] }),
    refusedRole: 'viewer',
  },
  {
    label: 'bulkRoutes POST /migrate-dimensions',
    method: 'POST',
    path: () => '/api/v1/transactions/migrate-dimensions',
    body: (ws) => ({ workspaceId: ws, dimensions: [] }),
    refusedRole: 'viewer',
  },
  // transactions/reconcileRoutes.ts (9)
  {
    label: 'reconcileRoutes POST /reconcile',
    method: 'POST',
    path: () => '/api/v1/transactions/reconcile',
    body: (ws) => ({ workspaceId: ws, operations: [] }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes POST /bank-lines/:id/pay',
    method: 'POST',
    path: () => '/api/v1/transactions/bank-lines/bl_missing/pay',
    body: (ws) => ({ workspaceId: ws, allocations: [{ documentType: 'invoice', documentId: 'inv_1', amountCents: 100 }] }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes POST /bank-lines/:id/split',
    method: 'POST',
    path: () => '/api/v1/transactions/bank-lines/bl_missing/split',
    body: (ws) => ({ workspaceId: ws, lines: [{ accountId: 'acc_exp', amountCents: 100 }] }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes POST /bank-lines/apply-rules',
    method: 'POST',
    path: () => '/api/v1/transactions/bank-lines/apply-rules',
    body: (ws) => ({ workspaceId: ws }),
    refusedRole: 'bookkeeper',
  },
  {
    label: 'reconcileRoutes PATCH /bank-lines/:id',
    method: 'PATCH',
    path: () => '/api/v1/transactions/bank-lines/bl_missing',
    body: (ws) => ({ workspaceId: ws, status: 'ignored' }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes GET /bank-lines/matches',
    method: 'GET',
    path: (ws) => `/api/v1/transactions/bank-lines/matches?workspaceId=${encodeURIComponent(ws)}`,
    refusedRole: null,
  },
  {
    label: 'reconcileRoutes GET /reconciliation/status',
    method: 'GET',
    path: (ws) => `/api/v1/transactions/reconciliation/status?workspaceId=${encodeURIComponent(ws)}`,
    refusedRole: null,
  },
  {
    label: 'reconcileRoutes POST /reconciliation/match',
    method: 'POST',
    path: () => '/api/v1/transactions/reconciliation/match',
    body: (ws) => ({ workspaceId: ws, externalBankLines: [] }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes POST /reconciliation/clear',
    method: 'POST',
    path: () => '/api/v1/transactions/reconciliation/clear',
    body: (ws) => ({ workspaceId: ws, transactionIds: ['tx_missing'], cleared: true }),
    refusedRole: 'viewer',
  },
  {
    label: 'reconcileRoutes POST /reconciliation/complete',
    method: 'POST',
    path: () => '/api/v1/transactions/reconciliation/complete',
    body: (ws) => ({
      workspaceId: ws,
      accountId: 'acc_bank',
      statementDate: '2026-07-31',
      endingBalanceCents: 0,
      clearedTransactionIds: [],
    }),
    refusedRole: 'viewer',
  },
  // transactions/reverseRoutes.ts (2) — owner / accountant / bookkeeper
  {
    label: 'reverseRoutes POST /:id/reverse',
    method: 'POST',
    path: () => '/api/v1/transactions/tx_missing/reverse',
    body: (ws) => ({ workspaceId: ws, reason: 'Correction' }),
    refusedRole: 'viewer',
  },
  {
    label: 'reverseRoutes POST /intercompany/post',
    method: 'POST',
    path: () => '/api/v1/transactions/intercompany/post',
    body: (ws, peerWs) => ({ sourceWorkspaceId: ws, targetWorkspaceId: peerWs, amountCents: 5000 }),
    refusedRole: 'viewer',
  },
];

describe('SEC-13(c) Money routes — signed-out HTTP gate & command role contracts', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = express();
    app.use(express.json());

    const wsRouter = express.Router();
    wsRouter.use('/:workspaceId/invoices', badDebtRouter);
    wsRouter.use('/:workspaceId/chart-accounts', accountMergeRouter);
    wsRouter.use('/:workspaceId/assets', assetCreateRouter);
    wsRouter.use('/:workspaceId/assets/:assetId/disposal', assetDisposalRouter);
    wsRouter.use('/:workspaceId/assets/:assetId/transfer', assetTransferRouter);
    wsRouter.use('/:workspaceId/assets/:assetId/in-service', placeInServiceRouter);
    wsRouter.use('/:workspaceId/pay-runs', payRunRouter);
    wsRouter.use('/:workspaceId/pay-runs/imports', payrollImportRouter);

    const invRouter = express.Router();
    registerStockClosingRoutes(invRouter);
    invRouter.use('/landed-cost', landedCostRouter);

    const txRouter = express.Router();
    txRouter.use(requireLedgerWriter);
    registerTransactionBulkRoutes(txRouter);
    registerReconcileRoutes(txRouter);
    registerReverseRoutes(txRouter);

    const testLimiter = rateLimit({ windowMs: 60_000, limit: 100_000 });
    app.use('/api/v1/workspaces', testLimiter, apiAuthenticate, wsRouter);
    app.use('/api/v1/inventory', testLimiter, apiAuthenticate, invRouter);
    app.use('/api/v1/transactions', testLimiter, apiAuthenticate, txRouter);

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('all 39 money routes refuse signed-out and bad-token callers with 401 before reaching handlers', async () => {
    assert.equal(SLICE_C_ROUTES.length, 39);
    await verifyUnauthenticatedGate(baseUrl, SLICE_C_ROUTES);
  });

  test('every money command enforces explicit least-privilege workspace roles', () => {
    for (const cmd of [
      payRunApprovalCommand,
      payrollPostingCommand,
      inventoryStockClosingCommand,
    ]) {
      assert.deepEqual([...cmd.roles], ['owner'], `${cmd.name} must remain owner-only`);
    }

    for (const cmd of [
      invoiceWriteOffCommand,
      invoiceWriteOffReverseCommand,
      accountMergePreviewCommand,
      accountMergeCommand,
      payRunPostCommand,
      payRunUndoCommand,
      payRunApproveCommand,
      payRunRejectCommand,
      payrollImportCommand,
      inventoryLandedCostCommand,
      inventoryLandedCostUndoCommand,
      bankRulesRerunCommand,
    ]) {
      assert.deepEqual([...cmd.roles], ['owner', 'accountant'], `${cmd.name} must require owner or accountant`);
    }

    for (const cmd of [
      assetCreateCommand,
      assetDisposeCommand,
      assetUndoDisposalCommand,
      assetTransferCommand,
      assetUndoTransferCommand,
      assetPlaceInServiceCommand,
      assetUndoPlaceInServiceCommand,
      reconcileCommand,
      bankLinePayCommand,
      bankLineSplitCommand,
      updateBankLineCommand,
      clearEntriesCommand,
      completeReconciliationCommand,
      transactionsRecategorizeCommand,
      transactionsBatchCommand,
      dimensionsMigrateCommand,
      journalReverseCommand,
      journalIntercompanyCommand,
    ]) {
      assert.ok(!cmd.roles.includes('viewer' as never), `${cmd.name} must never allow viewer`);
      assert.deepEqual([...cmd.roles], ['owner', 'accountant', 'bookkeeper'], `${cmd.name} writer roles`);
    }
  });
});

const hasPg = Boolean(process.env.LF_TEST_DATABASE_URL);

describe(
  'SEC-13(c) Money routes — createApp() + PostgreSQL cross-workspace, low-role, and positive controls',
  { skip: !hasPg && 'LF_TEST_DATABASE_URL not set' },
  () => {
    let ctx: Sec13LiveContext;
    let txInWsB = '';
    let mergeFromId = '';
    let mergeIntoId = '';

    before(async () => {
      ctx = await bootSec13LiveContext('sec13c');
      mergeFromId = `${ctx.wsA}_acc_from`;
      mergeIntoId = `${ctx.wsA}_acc_into`;
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_bank`, '1010', 'Operating Bank', 'asset');
      await ctx.seedAccount(ctx.wsA, mergeFromId, '6110', 'Temp Office', 'expense');
      await ctx.seedAccount(ctx.wsA, mergeIntoId, '6100', 'Office Expense', 'expense');
      const bankB = `${ctx.wsB}_bank`;
      await ctx.seedAccount(ctx.wsB, bankB, '1010', 'Workspace B Bank', 'asset');
      txInWsB = `${ctx.wsB}_tx_protected`;
      await ctx.db.collection('transactions').doc(txInWsB).set({
        id: txInWsB,
        workspaceId: ctx.wsB,
        date: '2026-07-10',
        description: 'Workspace B protected posting',
        status: 'completed',
        lines: [
          { accountId: bankB, amountCents: 12_500 },
          { accountId: bankB, amountCents: -12_500 },
        ],
      });
    });

    after(async () => {
      if (ctx) await ctx.close(['payRuns', 'assets', 'invoices', 'bankLines']);
    });

    test('all 39 money routes refuse cross-workspace and under-privileged callers with 403', async () => {
      await verifyCrossWorkspaceAndRoleGates(ctx, SLICE_C_ROUTES);

      // Cross-workspace transaction reversal by ID (even without body.workspaceId) must be refused and leave wsB untouched
      const crossReverse = await ctx.call(
        'POST',
        `/api/v1/transactions/${txInWsB}/reverse`,
        ctx.tokens.ownerA,
        { reason: 'Cross-workspace attempt' },
      );
      assert.equal(crossReverse.status, 403);
      const stillIntact = await ctx.db.collection('transactions').doc(txInWsB).get();
      assert.equal(stillIntact.exists, true);
      assert.notEqual(stillIntact.data()?.status, 'reversed');
    });

    test('allowed callers pass authorization and succeed on representative money operations (200)', async () => {
      const recStatus = await ctx.call(
        'GET',
        `/api/v1/transactions/reconciliation/status?workspaceId=${encodeURIComponent(ctx.wsA)}`,
        ctx.tokens.viewerA,
      );
      assert.equal(recStatus.status, 200);
      const matches = await ctx.call('GET', `/api/v1/transactions/bank-lines/matches?workspaceId=${encodeURIComponent(ctx.wsA)}`, ctx.tokens.viewerA);
      assert.equal(matches.status, 200);

      const stockCheck = await ctx.call(
        'GET',
        `/api/v1/inventory/stock-closing?workspaceId=${encodeURIComponent(ctx.wsA)}`,
        ctx.tokens.viewerA,
      );
      assert.equal(stockCheck.status, 200);

      const preview = await ctx.call(
        'POST',
        `/api/v1/workspaces/${ctx.wsA}/chart-accounts/merge/preview`,
        ctx.tokens.accountantA,
        { fromId: mergeFromId, intoId: mergeIntoId },
      );
      assert.equal(preview.status, 200);

      const merged = await ctx.call(
        'POST',
        `/api/v1/workspaces/${ctx.wsA}/chart-accounts/merge`,
        ctx.tokens.accountantA,
        { fromId: mergeFromId, intoId: mergeIntoId },
      );
      assert.equal(merged.status, 200);

      const approvalRes = await ctx.call(
        'PUT',
        `/api/v1/workspaces/${ctx.wsA}/pay-runs/approval`,
        ctx.tokens.ownerA,
        { required: true },
      );
      assert.equal(approvalRes.status, 200);

      const postingRes = await ctx.call(
        'PUT',
        `/api/v1/workspaces/${ctx.wsA}/pay-runs/posting`,
        ctx.tokens.ownerA,
        { enabled: true },
      );
      assert.equal(postingRes.status, 200);

      const rulesRes = await ctx.call(
        'POST',
        '/api/v1/transactions/bank-lines/apply-rules',
        ctx.tokens.accountantA,
        { workspaceId: ctx.wsA },
      );
      assert.equal(rulesRes.status, 200);

      const matchRes = await ctx.call(
        'POST',
        '/api/v1/transactions/reconciliation/match',
        ctx.tokens.bookkeeperA,
        { workspaceId: ctx.wsA, externalBankLines: [] },
      );
      assert.equal(matchRes.status, 200);

      const dimRes = await ctx.call(
        'POST',
        '/api/v1/transactions/migrate-dimensions',
        ctx.tokens.bookkeeperA,
        { workspaceId: ctx.wsA, dimensions: [] },
      );
      assert.equal(dimRes.status, 200);
    });
  },
);
