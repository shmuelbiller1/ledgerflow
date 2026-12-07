/**
 * SEC-13 slice (h): Route authorization & boundary review for all 49 remaining
 * accounting, period, ledger CRUD, inventory, prepaid/revenue-spread, lease,
 * payment, consolidation, document, open-item import, repost, and revenue
 * Express routes across 13 modules:
 *   - inventoryRoutes.ts (10)
 *   - periodRoutes.ts (8)
 *   - transactions/periodRoutes.ts (8)
 *   - transactions/crudRoutes.ts (4)
 *   - prepaidRoutes.ts (4)
 *   - leaseRoutes.ts (3)
 *   - paymentRoutes.ts (3)
 *   - consolidationRoutes.ts (2)
 *   - documentRoutes.ts (2)
 *   - openItemImportRoutes.ts (2)
 *   - documentPostRoutes.ts (1)
 *   - repostRoutes.ts (1)
 *   - revenueRoutes.ts (1)
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13h-test.supabase.co';
process.env.SUPABASE_JWT_SECRET ||= 'sec13h-test-jwt-secret-at-least-32-chars!!';
process.env.SESSION_SECRET ||= 'sec13h-test-session-secret-32-characters!!';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { workspaceRouter } from '../server/routes/workspaceRoutes';
import { inventoryRouter } from '../server/routes/inventoryRoutes';
import { periodRouter } from '../server/routes/periodRoutes';
import { registerPeriodRoutes } from '../server/routes/transactions/periodRoutes';
import { registerTransactionCrudRoutes } from '../server/routes/transactions/crudRoutes';
import { transactionRouter } from '../server/routes/kernelRoutes';
import { prepaidRouter, revenueSpreadRouter } from '../server/routes/prepaidRoutes';
import { leaseRouter } from '../server/routes/leaseRoutes';
import { paymentRouter } from '../server/routes/paymentRoutes';
import { consolidationRouter } from '../server/routes/consolidationRoutes';
import { documentRouter } from '../server/routes/documentRoutes';
import { documentPostRouter } from '../server/routes/documentPostRoutes';
import { openItemImportRouter } from '../server/routes/openItemImportRoutes';
import { repostRouter } from '../server/routes/repostRoutes';
import { revenueRouter } from '../server/routes/revenueRoutes';
import {
  bootSec13LiveContext,
  verifyCrossWorkspaceAndRoleGates,
  verifyUnauthenticatedGate,
  type Sec13LiveContext,
  type Sec13RouteSpec,
} from './helpers/sec13RouteMatrix';

const SLICE_H_ROUTES: readonly Sec13RouteSpec[] = [
  // inventoryRoutes.ts (10)
  { label: 'inventoryRouter POST /cogs', method: 'POST', path: () => '/api/v1/inventory/cogs', body: (ws) => ({ workspaceId: ws, itemId: 'itm_1', quantity: 1, date: '2026-01-15' }), refusedRole: 'viewer' },
  { label: 'inventoryRouter POST /adjust', method: 'POST', path: () => '/api/v1/inventory/adjust', body: (ws) => ({ workspaceId: ws, itemId: 'itm_1', quantityDelta: 1, date: '2026-01-15' }), refusedRole: 'viewer' },
  { label: 'inventoryRouter POST /count', method: 'POST', path: () => '/api/v1/inventory/count', body: (ws) => ({ workspaceId: ws, date: '2026-01-15', lines: [{ itemId: 'itm_1', countedQuantity: 5 }] }), refusedRole: 'viewer' },
  { label: 'inventoryRouter POST /revalue', method: 'POST', path: () => '/api/v1/inventory/revalue', body: (ws) => ({ workspaceId: ws, itemId: 'itm_1', newUnitCostCents: 500, date: '2026-01-15' }), refusedRole: 'bookkeeper' },
  { label: 'inventoryRouter PUT /stock-policy', method: 'PUT', path: () => '/api/v1/inventory/stock-policy', body: (ws) => ({ workspaceId: ws, blockNegativeStock: true }), refusedRole: 'accountant' },
  { label: 'inventoryRouter POST /deliveries', method: 'POST', path: () => '/api/v1/inventory/deliveries', body: (ws) => ({ workspaceId: ws, orderId: 'ord_1', date: '2026-01-15', lines: [{ itemId: 'itm_1', quantity: 1 }] }), refusedRole: 'viewer' },
  { label: 'inventoryRouter GET /deliveries/:deliveryId/note', method: 'GET', path: (ws) => `/api/v1/inventory/deliveries/del_1/note?workspaceId=${ws}&orderId=ord_1`, refusedRole: null },
  { label: 'inventoryRouter POST /deliveries/returns', method: 'POST', path: () => '/api/v1/inventory/deliveries/returns', body: (ws) => ({ workspaceId: ws, orderId: 'ord_1', deliveryId: 'del_1', date: '2026-01-15', lines: [{ itemId: 'itm_1', quantity: 1 }] }), refusedRole: 'viewer' },
  { label: 'inventoryRouter POST /deliveries/:deliveryId/undo', method: 'POST', path: () => '/api/v1/inventory/deliveries/del_1/undo', body: (ws) => ({ workspaceId: ws, orderId: 'ord_1' }), refusedRole: 'viewer' },
  { label: 'inventoryRouter POST /transfer', method: 'POST', path: () => '/api/v1/inventory/transfer', body: (ws) => ({ workspaceId: ws, itemId: 'itm_1', fromLocationId: 'loc_a', toLocationId: 'loc_b', quantity: 1, date: '2026-01-15' }), refusedRole: 'viewer' },

  // periodRoutes.ts (8 — mounted under /api/v1/workspaces/:ws/periods behind owner/accountant/bookkeeper; 5 owner/accountant commands)
  { label: 'periodRouter POST /unlock', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/unlock`, body: () => ({ fromDate: '2026-01-01', toDate: '2026-01-31', reason: 'Late vendor invoice adjustment' }), refusedRole: 'bookkeeper' },
  { label: 'periodRouter PUT /close-steps', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/periods/close-steps`, body: () => ({ steps: [{ id: 'cs_step01', title: 'Bank rec', frequency: 'monthly' }] }), refusedRole: 'bookkeeper' },
  { label: 'periodRouter POST /relock', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/relock`, body: () => ({}), refusedRole: 'bookkeeper' },
  { label: 'periodRouter POST /:month/close', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/2026-01/close`, body: () => ({ mode: 'soft' }), refusedRole: 'bookkeeper' },
  { label: 'periodRouter POST /:month/reopen', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/2026-01/reopen`, body: () => ({ reason: 'Audit adjustment needed after close' }), refusedRole: 'bookkeeper' },
  { label: 'periodRouter GET /:month/balance-check', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/periods/2026-01/balance-check`, refusedRole: 'viewer' },
  { label: 'periodRouter POST /:month/sign-off', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/2026-01/sign-off`, body: () => ({ itemId: 'reconcile' }), refusedRole: 'viewer' },
  { label: 'periodRouter POST /:month/depreciation', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/periods/2026-01/depreciation`, body: () => ({}), refusedRole: 'viewer' },

  // transactions/periodRoutes.ts (8)
  { label: 'txPeriod POST /revaluation/preview', method: 'POST', path: () => '/api/v1/transactions/revaluation/preview', body: (ws) => ({ workspaceId: ws, date: '2026-01-31', rates: { EUR: 1.08 } }), refusedRole: 'bookkeeper' },
  { label: 'txPeriod POST /revaluation/run', method: 'POST', path: () => '/api/v1/transactions/revaluation/run', body: (ws) => ({ workspaceId: ws, date: '2026-01-31', rates: { EUR: 1.08 } }), refusedRole: 'bookkeeper' },
  { label: 'txPeriod POST /revaluation/undo', method: 'POST', path: () => '/api/v1/transactions/revaluation/undo', body: (ws) => ({ workspaceId: ws, date: '2026-01-31' }), refusedRole: 'bookkeeper' },
  { label: 'txPeriod POST /close-year', method: 'POST', path: () => '/api/v1/transactions/close-year', body: (ws) => ({ workspaceId: ws, closingDate: '2025-12-31', lockPeriod: false }), refusedRole: 'bookkeeper' },
  { label: 'txPeriod GET /period-closings', method: 'GET', path: (ws) => `/api/v1/transactions/period-closings?workspaceId=${ws}`, refusedRole: null },
  { label: 'txPeriod POST /period-balances/rebuild', method: 'POST', path: () => '/api/v1/transactions/period-balances/rebuild', body: (ws) => ({ workspaceId: ws }), refusedRole: 'accountant' },
  { label: 'txPeriod POST /close-month', method: 'POST', path: () => '/api/v1/transactions/close-month', body: (ws) => ({ workspaceId: ws, month: '2026-01' }), refusedRole: 'bookkeeper' },
  { label: 'txPeriod POST /reset', method: 'POST', path: () => '/api/v1/transactions/reset', body: (ws) => ({ workspaceId: ws, confirmReset: true }), refusedRole: 'accountant' },

  // transactions/crudRoutes.ts (4)
  { label: 'txCrud GET /', method: 'GET', path: (ws) => `/api/v1/transactions?workspaceId=${ws}`, refusedRole: null },
  { label: 'txCrud POST /batch-create', method: 'POST', path: () => '/api/v1/transactions/batch-create', body: (ws) => ({ workspaceId: ws, transactions: [{ date: '2026-01-15', description: 'Entry', lines: [{ accountId: '1000', debitCents: 100, creditCents: 0 }, { accountId: '4000', debitCents: 0, creditCents: 100 }] }] }), refusedRole: 'viewer' },
  { label: 'txCrud PUT /:id', method: 'PUT', path: () => '/api/v1/transactions/tx_missing', body: (ws) => ({ workspaceId: ws, date: '2026-01-15', description: 'Edit', lines: [{ accountId: '1000', debitCents: 100, creditCents: 0 }, { accountId: '4000', debitCents: 0, creditCents: 100 }] }), refusedRole: 'viewer' },
  { label: 'txCrud DELETE /:id', method: 'DELETE', path: (ws) => `/api/v1/transactions/tx_missing?workspaceId=${ws}`, refusedRole: 'viewer' },

  // prepaidRoutes.ts (4)
  { label: 'prepaidRouter POST /:billId/spread', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/bills/bill_missing/spread`, body: () => ({ startMonth: '2026-01', months: 3, assetAccountId: 'acc_prepaid' }), refusedRole: 'viewer' },
  { label: 'prepaidRouter POST /:billId/spread/undo', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/bills/bill_missing/spread/undo`, body: () => ({}), refusedRole: 'viewer' },
  { label: 'revenueSpreadRouter POST /:invoiceId/spread', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/invoices/inv_missing/spread`, body: () => ({ startMonth: '2026-01', months: 3, liabilityAccountId: 'acc_def_rev' }), refusedRole: 'viewer' },
  { label: 'revenueSpreadRouter POST /:invoiceId/spread/undo', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/invoices/inv_missing/spread/undo`, body: () => ({}), refusedRole: 'viewer' },

  // leaseRoutes.ts (3)
  { label: 'leaseRouter POST /capitalize', method: 'POST', path: () => '/api/v1/lease/capitalize', body: (ws) => ({ workspaceId: ws, leaseName: 'Office', pvAmountCents: 100_000, date: '2026-01-01', rouAssetAccountId: 'acc_rou', leaseLiabilityAccountId: 'acc_ll' }), refusedRole: 'viewer' },
  { label: 'leaseRouter POST /trust-reconciliation', method: 'POST', path: () => '/api/v1/lease/trust-reconciliation', body: (ws) => ({ workspaceId: ws, asOfDate: '2026-01-31', bankStatementTrustCents: 0, trustCashBookBalanceCents: 0, trustLiabilityAccountBalanceCents: 0, tenantSubledgers: [] }), refusedRole: 'viewer' },
  { label: 'leaseRouter POST /rent-roll', method: 'POST', path: () => '/api/v1/lease/rent-roll', body: (ws) => ({ workspaceId: ws, asOfDate: '2026-01-31', units: [] }), refusedRole: 'viewer' },

  // paymentRoutes.ts (3)
  { label: 'paymentRouter POST /credits/refund', method: 'POST', path: () => '/api/v1/payments/credits/refund', body: (ws) => ({ workspaceId: ws, documentType: 'credit_note', documentId: 'cn_1', amountCents: 1000, date: '2026-01-15', cashAccountId: '1000' }), refusedRole: 'viewer' },
  { label: 'paymentRouter POST /payout-run', method: 'POST', path: () => '/api/v1/payments/payout-run', body: (ws) => ({ workspaceId: ws, cashAccountId: '1000', payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 1000, operationId: 'op_1', allocations: [{ documentId: 'b1', documentType: 'bill', amountCents: 1000 }] }] }), refusedRole: 'viewer' },
  { label: 'paymentRouter GET /volume-summary', method: 'GET', path: (ws) => `/api/v1/payments/volume-summary?workspaceId=${ws}&month=2026-01`, refusedRole: null },

  // consolidationRoutes.ts (2)
  { label: 'consolidationRouter POST /eliminate', method: 'POST', path: () => '/api/v1/consolidation/eliminate', body: (ws) => ({ workspaceId: ws, entityWorkspaceIds: [ws], asOfDate: '2026-01-31' }), refusedRole: 'viewer' },
  { label: 'consolidationRouter GET /close-status', method: 'GET', path: (ws) => `/api/v1/consolidation/close-status?workspaceId=${ws}&asOfDate=2026-01-31`, refusedRole: null },

  // documentRoutes.ts (2) & documentPostRoutes.ts (1)
  { label: 'documentRouter POST /zip', method: 'POST', path: () => '/api/v1/documents/zip', body: (ws) => ({ workspaceId: ws, type: 'invoice', ids: ['inv_missing'] }), refusedRole: null },
  { label: 'documentRouter POST /:type/:id/pdf', method: 'POST', path: () => '/api/v1/documents/invoice/inv_missing/pdf', body: (ws) => ({ workspaceId: ws }), refusedRole: null },
  { label: 'documentPostRouter POST /:type/:id/post', method: 'POST', path: () => '/api/v1/documents/invoices/inv_1/post', body: (ws) => ({ workspaceId: ws, action: 'update', data: { id: 'inv_1', workspaceId: ws } }), refusedRole: 'viewer' },

  // openItemImportRoutes.ts (2)
  { label: 'openItemImportRouter POST /preview', method: 'POST', path: () => '/api/v1/open-items/preview', body: (ws) => ({ workspaceId: ws, side: 'customer', csv: 'number,customer,date,dueDate,amount\nINV-1,Acme,2025-12-01,2025-12-31,100.00' }), refusedRole: 'bookkeeper' },
  { label: 'openItemImportRouter POST /confirm', method: 'POST', path: () => '/api/v1/open-items/confirm', body: (ws) => ({ workspaceId: ws, side: 'customer', csv: 'number,customer,date,dueDate,amount\nINV-1,Acme,2025-12-01,2025-12-31,100.00' }), refusedRole: 'bookkeeper' },

  // repostRoutes.ts (1)
  { label: 'repostRouter POST /', method: 'POST', path: () => '/api/v1/repost', body: (ws) => ({ workspaceId: ws, dryRun: true }), refusedRole: 'bookkeeper' },

  // revenueRoutes.ts (1)
  { label: 'revenueRouter POST /recognize', method: 'POST', path: () => '/api/v1/revenue/recognize', body: (ws) => ({ workspaceId: ws, amountCents: 1000, deferredAccountId: 'acc_def', revenueAccountId: 'acc_rev', date: '2026-01-31' }), refusedRole: 'viewer' },
];

function buildSliceHApp(): express.Express {
  const app = express();
  app.use(
    rateLimit({
      windowMs: 60_000,
      max: 5_000,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );
  app.use(express.json());

  for (const routerRef of [
    periodRouter,
    prepaidRouter,
    revenueSpreadRouter,
    documentPostRouter,
    registerPeriodRoutes,
    registerTransactionCrudRoutes,
  ]) {
    assert.equal(typeof routerRef, 'function');
  }

  app.use('/api/v1/workspaces', apiAuthenticate, workspaceRouter);
  app.use('/api/v1/inventory', apiAuthenticate, inventoryRouter);
  app.use('/api/v1/transactions', apiAuthenticate, transactionRouter);
  app.use('/api/v1/lease', apiAuthenticate, leaseRouter);
  app.use('/api/v1/payments', apiAuthenticate, paymentRouter);
  app.use('/api/v1/consolidation', apiAuthenticate, consolidationRouter);
  app.use('/api/v1/documents', apiAuthenticate, documentRouter);
  app.use('/api/v1/open-items', apiAuthenticate, openItemImportRouter);
  app.use('/api/v1/repost', apiAuthenticate, repostRouter);
  app.use('/api/v1/revenue', apiAuthenticate, revenueRouter);
  return app;
}

describe('SEC-13(h): accounting, period, ledger CRUD, inventory, lease, payment & document routes (in-memory)', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = buildSliceHApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  test('refuses signed-out and forged-JWT callers with 401 across all 49 routes', async () => {
    assert.equal(SLICE_H_ROUTES.length, 49);
    await verifyUnauthenticatedGate(baseUrl, SLICE_H_ROUTES);
  });
});

describe(
  'SEC-13(h): live cross-workspace, low-role, and positive member checks',
  { skip: !process.env.LF_TEST_DATABASE_URL },
  () => {
    let ctx: Sec13LiveContext;

    before(async () => {
      ctx = await bootSec13LiveContext('sec13h');
    });

    after(async () => {
      await ctx.close();
    });

    test('enforces cross-workspace and low-role refusals across all 49 routes', async () => {
      await verifyCrossWorkspaceAndRoleGates(ctx, SLICE_H_ROUTES);
    });

    test('allows authorized workspace reads on transactions, period-closings, payment volume, and consolidation close-status', async () => {
      const txList = await ctx.call('GET', `/api/v1/transactions?workspaceId=${ctx.wsA}`, ctx.tokens.viewerA);
      assert.equal(txList.status, 200);
      const closings = await ctx.call('GET', `/api/v1/transactions/period-closings?workspaceId=${ctx.wsA}`, ctx.tokens.viewerA);
      assert.equal(closings.status, 200);
      const vol = await ctx.call('GET', `/api/v1/payments/volume-summary?workspaceId=${ctx.wsA}&month=2026-01`, ctx.tokens.viewerA);
      assert.equal(vol.status, 200);
      const closeStatus = await ctx.call('GET', `/api/v1/consolidation/close-status?workspaceId=${ctx.wsA}&asOfDate=2026-01-31`, ctx.tokens.viewerA);
      assert.equal(closeStatus.status, 200);
    });
  },
);
