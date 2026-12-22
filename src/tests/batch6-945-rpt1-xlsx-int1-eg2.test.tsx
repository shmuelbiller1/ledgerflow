import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import React from 'react';
import ExcelJS from 'exceljs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { allocations } from '../accounting';
import ActiveSessionsSection from '../components/platform/settings/ActiveSessionsSection';
import { RegisteredReportView } from '../components/reporting/RegisteredReportView';
import { accessReviewRows, TWO_STEP_LABELS } from '../lib/accessReview';
import { LedgerFlowClient } from '../../sdk/ledgerflowClient';
import { paymentLedgerBackfillCommand } from '../server/commands/paymentLedgerBackfill';
import type { Firestore } from '../server/db/firestore';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import { findExternalEntityLink } from '../server/integrations/externalLinks';
import {
  handleInboundProviderWebhook,
  signInboundWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import { registerStripeConnectWebhookProcessor } from '../server/integrations/stripeConnectService';
import { listSyncExceptions } from '../server/integrations/syncQuarantine';
import { formatRegisteredReportXlsx } from '../server/reports/registry/xlsxWriter';
import { createReportRouter } from '../server/routes/reportRoutes';
import type { BackfillWorkspaceResult } from '../server/services/allocationBackfillService';
import { recordAuthEvent } from '../server/services/authAuditService';
import { getWorkspaceMemberSecurity } from '../server/services/memberSecurityService';
import { useAuthStore } from '../stores/useAuthStore';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import {
  fakeRequest,
  MemoryDb,
  owner,
  runnerDependencies,
  seedWorkspace,
  workspaceId,
} from './helpers/commandTestUtils';

const bookkeeper = {
  uid: 'bookkeeper-1',
  email: 'bookkeeper@example.test',
  aal: 'aal2' as const,
  auth_time: Math.floor(Date.now() / 1000),
};

beforeEach(() => {
  process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
  process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
});

class Batch6TestDb extends MemoryDb {
  private readonly knownTables = new Set([
    'integrationConnections',
    'externalEntityLinks',
    'integrationSyncRuns',
    'syncExceptions',
    'integrationInboxEvents',
    'outboxEvents',
    'stockMoves',
    'paymentAllocations',
    'allocationOperations',
  ]);

  async tables(): Promise<Set<string>> {
    return new Set(this.knownTables);
  }
}

const originalFetch = globalThis.fetch;

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await flushScheduledOutboxDrains();
});

describe('#945 Auth & Access-Review Security (S-13, S-21, S-28 / S-47)', () => {
  test('S-13: login without workspaceId alerts on new network across user workspaces, and 5 failed logins trigger deduplicated burst alerts', async () => {
    const db = new Batch6TestDb();
    const memberUid = 'user_member_s13';
    seedWorkspace(db, workspaceId, {
      uid: owner.uid,
      members: [owner.uid, memberUid],
      roles: { [owner.uid]: 'owner', [memberUid]: 'accountant' },
      currency: 'USD',
    });

    // First login from 198.51.100.10 establishes baseline (not a "new" network)
    await recordAuthEvent(
      { uid: memberUid, email: 'member@example.test', event: 'login', ip: '198.51.100.10', userAgent: 'Mozilla/5.0 Chrome/130.0' },
      db as unknown as Firestore,
    );
    assert.equal(db.entries('notifications').length, 0);

    // Second login from an unseen network WITHOUT workspaceId resolves member's workspace and notifies user + owner
    await recordAuthEvent(
      { uid: memberUid, email: 'member@example.test', event: 'login', ip: '203.0.113.77', userAgent: 'Mozilla/5.0 Safari/18.0' },
      db as unknown as Firestore,
    );
    const newNetNotes = db.entries('notifications').map(e => e.data).filter(d => d.kind === 'security.new_sign_in');
    assert.ok(newNetNotes.length >= 1, 'Expected security.new_sign_in notification even when workspaceId was omitted');

    // Record 4 failed_login events -> below threshold (5), no burst alert yet
    const baseMs = Date.parse('2026-11-29T12:02:00.000Z');
    for (let i = 0; i < 4; i++) {
      await recordAuthEvent(
        { uid: memberUid, email: 'member@example.test', event: 'failed_login', ip: '203.0.113.99', timestamp: new Date(baseMs + i * 10_000).toISOString() },
        db as unknown as Firestore,
      );
    }
    assert.equal(db.entries('notifications').some(e => e.data.kind === 'security.failed_login_burst'), false);

    // 5th failed_login within 15m triggers security.failed_login_burst + AUTH_FAILED_LOGIN_BURST audit log
    await recordAuthEvent(
      { uid: memberUid, email: 'member@example.test', event: 'failed_login', ip: '203.0.113.99', timestamp: new Date(baseMs + 50_000).toISOString() },
      db as unknown as Firestore,
    );

    const burstNotes = db.entries('notifications').map(e => e.data).filter(d => d.kind === 'security.failed_login_burst');
    assert.ok(burstNotes.length >= 1, 'Expected failed_login burst notification on 5th attempt');

    const burstAudits = db.entries('auditLogs').map(e => e.data).filter(d => d.action === 'AUTH_FAILED_LOGIN_BURST');
    assert.equal(burstAudits.length, 1);

    // 6th failed_login within same 15m window does NOT emit a duplicate burst audit
    await recordAuthEvent(
      {
        uid: memberUid,
        email: 'member@example.test',
        event: 'failed_login',
        ip: '203.0.113.99',
        timestamp: new Date(baseMs + 60_000).toISOString(),
      },
      db as unknown as Firestore,
    );
    assert.equal(
      db.entries('auditLogs').filter(e => e.data.action === 'AUTH_FAILED_LOGIN_BURST').length,
      1,
    );
  });

  test('S-21: getWorkspaceMemberSecurity enforces owner/accountant RBAC and enriches accessReviewRows with server MFA & sign-in timestamps', async () => {
    const db = new Batch6TestDb();
    const ownerUuid = '11111111-1111-4111-8111-111111111111';
    const acctUuid = '22222222-2222-4222-8222-222222222222';
    const bkUuid = '33333333-3333-4333-8333-333333333333';

    seedWorkspace(db, workspaceId, {
      uid: ownerUuid,
      members: [ownerUuid, acctUuid, bkUuid],
      roles: {
        [ownerUuid]: 'owner',
        [acctUuid]: 'accountant',
        [bkUuid]: 'bookkeeper',
      },
      currency: 'USD',
    });

    // Attach a mocked pg pool with auth.users + auth.mfa_factors
    (db as unknown as { pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> } }).pool = {
      async query(sql: string) {
        if (sql.includes('information_schema.columns')) {
          return {
            rows: [
              { table_name: 'users', column_name: 'id' },
              { table_name: 'users', column_name: 'email' },
              { table_name: 'users', column_name: 'last_sign_in_at' },
              { table_name: 'mfa_factors', column_name: 'user_id' },
              { table_name: 'mfa_factors', column_name: 'status' },
            ],
          };
        }
        if (sql.includes('from auth.users')) {
          return {
            rows: [
              { id: ownerUuid, email: 'owner@firm.test', last_sign_in_at: '2026-11-28T09:00:00.000Z' },
              { id: acctUuid, email: 'cpa@firm.test', last_sign_in_at: '2026-06-15T14:30:00.000Z' },
              { id: bkUuid, email: 'books@firm.test', last_sign_in_at: null },
            ],
          };
        }
        if (sql.includes('from auth.mfa_factors')) {
          return {
            rows: [{ user_id: ownerUuid }, { user_id: acctUuid }],
          };
        }
        return { rows: [] };
      },
    };

    // Bookkeeper is denied (403)
    await assert.rejects(
      () => getWorkspaceMemberSecurity(db as unknown as Firestore, workspaceId, { uid: bkUuid }),
      /403|owners and accountants/i,
    );

    // Accountant is allowed and receives verified MFA + historical sign-in beyond browser auditLogs cap
    const snapshots = await getWorkspaceMemberSecurity(db as unknown as Firestore, workspaceId, { uid: acctUuid });
    assert.equal(snapshots[ownerUuid].mfaEnrolled, true);
    assert.equal(snapshots[acctUuid].mfaEnrolled, true);
    assert.equal(snapshots[bkUuid].mfaEnrolled, false);
    assert.equal(snapshots[acctUuid].lastSignInAt, '2026-06-15T14:30:00.000Z');

    const rows = accessReviewRows({
      ownerUid: ownerUuid,
      members: [ownerUuid, acctUuid, bkUuid],
      roles: { [ownerUuid]: 'owner', [acctUuid]: 'accountant', [bkUuid]: 'bookkeeper' },
      requireTwoStep: false,
      auditLogs: [], // Empty browser audit log window!
      selfUid: ownerUuid,
      selfTwoStep: true,
      memberSecurity: snapshots,
    });
    assert.equal(rows.length, 3);
    assert.equal(rows[1].email, 'cpa@firm.test');
    assert.equal(rows[1].lastSignInAt?.toISOString(), '2026-06-15T14:30:00.000Z');
    assert.equal(rows[1].twoStep, 'member-on');
    assert.equal(TWO_STEP_LABELS[rows[1].twoStep], 'On (verified on server)');
    assert.equal(rows[2].twoStep, 'member-off');
    assert.equal(TWO_STEP_LABELS[rows[2].twoStep], 'Off (checked on server)');
  });

  test('S-28 / S-47: ActiveSessionsSection lists devices and revokes one device via POST /api/v1/auth/revoke-sessions', async () => {
    useAuthStore.setState({
      isGuest: false,
      user: {
        uid: 'u_sess_owner',
        email: 'owner@firm.test',
        isAnonymous: false,
        getIdToken: async () => 'tok_test_123',
      } as never,
    });

    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const sessCurrentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const sessOtherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, method, body });

      if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
        return new Response(
          JSON.stringify({
            status: 'success',
            sessions: [
              {
                id: sessCurrentId,
                createdAt: '2026-11-29T08:00:00.000Z',
                lastActiveAt: '2026-11-29T10:00:00.000Z',
                ip: '198.51.100.1',
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/130.0.0.0 Safari/537.36',
                aal: 'aal2',
                current: true,
              },
              {
                id: sessOtherId,
                createdAt: '2026-11-25T08:00:00.000Z',
                lastActiveAt: '2026-11-26T09:00:00.000Z',
                ip: '203.0.113.42',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/132.0',
                aal: 'aal1',
                current: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/v1/auth/revoke-sessions') && method === 'POST') {
        return new Response(
          JSON.stringify({ success: true, sessionId: body?.sessionId, message: 'That device is signed out.' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    render(<ActiveSessionsSection />);

    await waitFor(() => {
      assert.ok(screen.getByText('Chrome on macOS'));
      assert.ok(screen.getByText('Firefox on Windows'));
      assert.ok(screen.getByText('This device'));
      assert.ok(screen.getByText('2FA verified'));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign out Firefox on Windows' }));

    await waitFor(() => {
      assert.equal(screen.queryByText('Firefox on Windows'), null);
    });
    const revokeCall = calls.find(c => c.url.endsWith('/api/v1/auth/revoke-sessions'));
    assert.ok(revokeCall);
    assert.deepEqual(revokeCall.body, { sessionId: sessOtherId });
  });
});

describe('#1073 §6 (RPT-1 Phase 2): 13 Canonical Reports + Zero-Dependency OOXML .xlsx Export', () => {
  test('executes all Phase 2 canonical reports and round-trips .xlsx through ExcelJS with currency minor units & formula safety', async () => {
    const db = new Batch6TestDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', timezone: 'UTC' });

    await db.collection('chartAccounts').doc('acc_bank').set({
      workspaceId,
      name: 'Operating Bank',
      code: '1000',
      type: 'asset',
      role: 'cash',
    });
    await db.collection('chartAccounts').doc('acc_inv').set({
      workspaceId,
      name: 'Merchandise Inventory',
      code: '1200',
      type: 'asset',
      role: 'inventory',
    });
    await db.collection('chartAccounts').doc('acc_exp').set({
      workspaceId,
      name: 'Cloud Hosting',
      code: '6100',
      type: 'expense',
      role: 'expense',
    });

    await db.collection('transactions').doc('tx_exp_1').set({
      workspaceId,
      date: '2026-11-10',
      description: 'November AWS bill',
      currency: 'USD',
      totalAmountCents: 40000,
      status: 'completed',
      lines: [
        { accountId: 'acc_exp', amountCents: 40000, description: 'Hosting' },
        { accountId: 'acc_bank', amountCents: -40000, description: 'Hosting' },
      ],
    });
    await db.collection('transactions').doc('tx_inv_1').set({
      workspaceId,
      date: '2026-11-05',
      description: 'Opening stock receipt',
      currency: 'USD',
      totalAmountCents: 50000,
      status: 'completed',
      lines: [
        { accountId: 'acc_inv', amountCents: 50000 },
        { accountId: 'acc_bank', amountCents: -50000 },
      ],
    });

    await db.collection('budgets').doc('bud_1').set({
      workspaceId,
      targetType: 'account',
      targetId: 'acc_exp',
      period: '2026-11',
      amountCents: 100000,
      createdAt: '2026-11-01T00:00:00.000Z',
    });

    await db.collection('customers').doc('cust_formula').set({
      workspaceId,
      name: '=HYPERLINK("http://evil.test","Acme EU")',
    });
    // €1,000.00 invoice at 1.10 -> $1,100.00 gross ($1,000 net + $100 output tax)
    await db.collection('invoices').doc('inv_eu_1').set({
      workspaceId,
      customerId: 'cust_formula',
      date: '2026-11-12',
      dueDate: '2026-12-12',
      status: 'sent',
      currency: 'EUR',
      exchangeRate: 1.1,
      amountCents: 100000,
      taxAmountCents: 10000,
      taxRateName: 'EU VAT',
    });

    await db.collection('vendors').doc('vend_1').set({
      workspaceId,
      name: 'Cloud Corp',
    });
    // $440.00 bill ($400 net + $40 input tax)
    await db.collection('bills').doc('bill_1').set({
      workspaceId,
      vendorId: 'vend_1',
      date: '2026-11-14',
      dueDate: '2026-12-14',
      status: 'pending',
      currency: 'USD',
      amountCents: 44000,
      taxAmountCents: 4000,
      taxRateName: 'US State Tax',
    });

    await db.collection('inventory').doc('item_1').set({
      workspaceId,
      sku: 'SKU-100',
      name: ' Precision Sensor',
      category: 'Hardware',
      quantityAtHand: 10,
      unitCostCents: 5000,
    });
    await db.collection('stockMoves').doc('sm_item_1').set({
      workspaceId,
      itemId: 'item_1',
      itemName: ' Precision Sensor',
      date: '2026-11-10',
      kind: 'purchase',
      quantity: 10,
      quantityBefore: 0,
      quantityAfter: 10,
      unitCostCents: 5000,
      valueCents: 50000,
      seq: '2026-11-10T10:00:00.000Z-0001',
      uid: owner.uid,
      createdAt: '2026-11-10T10:00:00.000Z',
    });

    await db.collection('paymentAllocations').doc('payment-p1-p1-inv_eu_1').set({
      workspaceId,
      date: '2026-11-20',
      kind: 'payment',
      side: 'receivable',
      partyId: 'cust_formula',
      documentType: 'invoice',
      documentId: 'inv_eu_1',
      sourceType: 'payment',
      sourceId: 'p1',
      currency: 'EUR',
      amountCents: 40000,
      baseClearedCents: 44000,
      baseSettledCents: 44800,
      realizedFxCents: 800,
      dateSource: 'recorded',
    });

    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { user: typeof owner }).user = owner;
      next();
    });
    app.use('/api/v1/reports', createReportRouter(db as unknown as Firestore));

    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const client = new LedgerFlowClient({
        apiKey: 'lf_test.secret',
        baseUrl: `http://127.0.0.1:${port}`,
      });

      const catalog = await client.listReports(workspaceId);
      const ids = new Set(catalog.map(r => r.id));
      for (const expectedId of [
        'profit-and-loss',
        'balance-sheet',
        'trial-balance',
        'cash-flow-statement',
        'ar-aging-summary',
        'ap-aging-summary',
        'general-ledger',
        'sales-by-customer',
        'expenses-by-vendor',
        'budget-vs-actual',
        'tax-summary',
        'inventory-valuation',
        'payment-ledger',
      ]) {
        assert.ok(ids.has(expectedId), `Missing canonical report ${expectedId}`);
      }
      assert.deepEqual(catalog[0].supportedExports, ['json', 'csv', 'xlsx']);

      const gl = await client.runReport(workspaceId, 'general-ledger', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(gl.totals?.debitCents, 90000);
      assert.equal(gl.totals?.creditCents, 90000);

      const sales = await client.runReport(workspaceId, 'sales-by-customer', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(sales.totals?.netSalesCents, 110000); // €1,000 * 1.10 = $1,100.00

      const expenses = await client.runReport(workspaceId, 'expenses-by-vendor', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(expenses.totals?.netExpensesCents, 44000);

      const bva = await client.runReport(workspaceId, 'budget-vs-actual', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(bva.totals?.budgetCents, 100000);
      assert.equal(bva.totals?.actualCents, 40000);
      assert.equal(bva.totals?.varianceCents, 60000);
      assert.equal(bva.totals?.utilizationBps, 4000); // 40.00%

      const tax = await client.runReport(workspaceId, 'tax-summary', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      // Output tax = €100 * 1.10 = $110.00 (11000c); Input tax = $40.00 (4000c); Net liability = $70.00 (7000c)
      assert.equal(tax.totals?.taxCents, 7000);

      const invVal = await client.runReport(workspaceId, 'inventory-valuation', {
        asOfDate: '2026-11-30',
      });
      assert.equal(invVal.totals?.valueCents, 50000);
      assert.equal((invVal.metadata as { differenceCents?: number })?.differenceCents, 0);

      const payLedger = await client.runReport(workspaceId, 'payment-ledger', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(payLedger.totals?.baseClearedCents, 44000);
      assert.equal(payLedger.totals?.baseSettledCents, 44800);
      assert.equal(payLedger.totals?.realizedFxCents, 800);

      // Round-trip XLSX download via SDK -> ExcelJS parser!
      const xlsxBytes = await client.exportReportXlsx(workspaceId, 'sales-by-customer', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(xlsxBytes) as never);
      assert.equal(workbook.worksheets.length, 2);
      const reportSheet = workbook.getWorksheet('Report');
      const summarySheet = workbook.getWorksheet('Summary');
      assert.ok(reportSheet);
      assert.ok(summarySheet);

      assert.equal(reportSheet.getCell('A1').value, 'Customer');
      assert.equal(reportSheet.getCell('E1').value, 'Net Sales');
      // Formula-injection string prefixed with leading apostrophe
      assert.equal(String(reportSheet.getCell('A2').value), '\'=HYPERLINK("http://evil.test","Acme EU")');
      // Numeric major units ($1,100.00 -> 1100) and share percentage (10000 bps -> 1)
      assert.equal(reportSheet.getCell('E2').value, 1100);
      assert.equal(reportSheet.getCell('F2').value, 1);
      // Totals row
      assert.equal(reportSheet.getCell('A3').value, 'Total');
      assert.equal(reportSheet.getCell('E3').value, 1100);

      // Verify 3-decimal KWD & Hebrew RTL workbook generation
      const kwdOutput = {
        ...sales,
        scope: { ...sales.scope, baseCurrency: 'KWD' },
        provenance: { source: 'server' as const, completeness: 'complete' as const },
      };
      const heBuf = formatRegisteredReportXlsx(kwdOutput as never, 'he');
      const heWb = new ExcelJS.Workbook();
      await heWb.xlsx.load(heBuf as never);
      const heSheet = heWb.getWorksheet('דוח');
      assert.ok(heSheet);
      assert.equal(heSheet.views[0]?.rightToLeft, true);
      // 110000 fils in KWD (3 decimals) === 110 KWD
      assert.equal(heSheet.getCell('E2').value, 110);

      // Verify RegisteredReportView Excel button callback
      let excelClickedFilename = '';
      render(
        <RegisteredReportView
          output={kwdOutput as never}
          onDownloadXlsx={(_out, filename) => {
            excelClickedFilename = filename;
          }}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Excel/i }));
      assert.match(excelClickedFilename, /^sales-by-customer-.*\.xlsx$/);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('#1073 §3 (INT-1 Phase 2) & EG-2 Step 3 (Stripe Webhooks & Payment Ledger Backfill)', () => {
  test('Stripe Connect webhook processor handles account.updated, payout.paid, payout.failed, and deauthorized', async () => {
    const db = new Batch6TestDb();
    seedWorkspace(db, workspaceId, { uid: owner.uid, currency: 'USD' });
    await db.collection('chartAccounts').doc('acc_clearing').set({
      workspaceId,
      name: 'Stripe Clearing',
      code: '1050',
      type: 'asset',
      role: 'cash',
    });
    await db.collection('chartAccounts').doc('acc_checking').set({
      workspaceId,
      name: 'Operating Checking',
      code: '1010',
      type: 'asset',
      role: 'cash',
    });

    const whSecret = 'whsec_stripe_phase2_secret_123456';
    const now = new Date('2026-11-29T18:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);

    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'stripe',
      displayName: 'Stripe US',
      externalAccountId: 'acct_connect_999',
      credentials: { webhookSecret: whSecret, accessToken: 'acct_connect_999' },
      metadata: { stripeAccountId: 'acct_connect_999', cashAccountId: 'acc_clearing', livemode: true },
      now: () => now,
    });

    const previousSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = whSecret;
    const unreg = registerStripeConnectWebhookProcessor();
    try {
      const dispatch = async (event: Record<string, unknown>) => {
        const enriched = {
          livemode: true,
          account: 'acct_connect_999',
          ...event,
        };
        const rawBody = Buffer.from(JSON.stringify(enriched), 'utf8');
        const sig = signInboundWebhookPayload(whSecret, rawBody, nowSec);
        return handleInboundProviderWebhook({
          db: db as unknown as Firestore,
          provider: 'stripe',
          connectionId: conn.id,
          rawBody,
          headers: { 'stripe-signature': `t=${nowSec},v1=${sig.replace(/^sha256=/, '')}` },
          now: () => now,
        });
      };

      // 1. account.updated with past_due requirements -> marks reauth_required
      const updPastDue = await dispatch({
        id: 'evt_acc_past_due',
        type: 'account.updated',
        data: {
          object: {
            id: 'acct_connect_999',
            charges_enabled: false,
            payouts_enabled: false,
            details_submitted: true,
            requirements: { disabled_reason: 'requirements.past_due' },
          },
        },
      });
      assert.equal(updPastDue.httpStatus, 200, JSON.stringify(db.entries('integrationInboxEvents')));
      assert.equal((await db.collection('integrationConnections').doc(conn.id).get()).data()?.status, 'reauth_required');

      // 2. account.updated once verified -> returns to connected & sets onboardingComplete: true
      await dispatch({
        id: 'evt_acc_ready',
        type: 'account.updated',
        data: {
          object: {
            id: 'acct_connect_999',
            charges_enabled: true,
            payouts_enabled: true,
            details_submitted: true,
            requirements: { disabled_reason: null },
          },
        },
      });
      const readyConn = (await db.collection('integrationConnections').doc(conn.id).get()).data()!;
      assert.equal(readyConn.status, 'connected');
      assert.equal((readyConn.metadata as Record<string, unknown>).onboardingComplete, true);

      // 3. payout.paid before payoutBankAccountId is mapped -> quarantines UNMAPPED_ACCOUNT
      await dispatch({
        id: 'evt_po_unmapped',
        type: 'payout.paid',
        data: { object: { id: 'po_unmapped_1', amount: 25000, currency: 'usd', arrival_date: nowSec } },
      });
      const exceptions1 = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      assert.ok(exceptions1.some(e => e.externalId === 'po_unmapped_1' && e.reasonCode === 'UNMAPPED_ACCOUNT'));

      // 4. Map payoutBankAccountId and deliver payout.paid -> posts balanced journal.create & links externalEntityLinks
      await db.collection('integrationConnections').doc(conn.id).set({
        ...readyConn,
        metadata: { ...(readyConn.metadata as object), payoutBankAccountId: 'acc_checking' },
      });
      await dispatch({
        id: 'evt_po_paid_1',
        type: 'payout.paid',
        data: { object: { id: 'po_paid_1', amount: 75000, currency: 'usd', arrival_date: nowSec } },
      });
      const link = await findExternalEntityLink(db as unknown as Firestore, {
        workspaceId,
        provider: 'stripe',
        connectionId: conn.id,
        entityType: 'transaction',
        externalId: 'po_paid_1',
      });
      assert.ok(link, 'Expected externalEntityLink for Stripe payout.paid');

      // 5. payout.failed -> quarantines diagnostic exception
      await dispatch({
        id: 'evt_po_failed_1',
        type: 'payout.failed',
        data: {
          object: {
            id: 'po_failed_1',
            amount: 12000,
            currency: 'usd',
            failure_code: 'account_closed',
            failure_message: 'Bank account closed',
          },
        },
      });
      const exceptions2 = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      assert.ok(exceptions2.some(e => e.externalId === 'po_failed_1' && e.reasonCode === 'VALIDATION_REFUSED'));

      // 6. account.application.deauthorized -> disconnects connection
      await dispatch({
        id: 'evt_deauth_1',
        type: 'account.application.deauthorized',
        data: { object: { id: 'acct_connect_999' } },
      });
      assert.equal((await db.collection('integrationConnections').doc(conn.id).get()).data()?.status, 'disconnected');
    } finally {
      unreg();
      if (previousSecret === undefined) delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
      else process.env.STRIPE_CONNECT_WEBHOOK_SECRET = previousSecret;
    }
  });

  test('EG-2 Step 3: openAmountAsOf matches worked multi-currency example and backfill command is idempotent', async () => {
    // Worked example from docs/design/EG-2-payment-ledger.md:
    // Invoice €1,000.00 at 1.10 ($1,100.00) dated 2026-10-01
    // A1: 2026-10-15 payment €400 (baseCleared 44000)
    // A2: 2026-10-20 credit €100 (baseCleared 11000)
    // A3: 2026-11-02 payment €500 (baseCleared 55000)
    const workedDoc = {
      id: 'inv_worked',
      date: '2026-10-01',
      status: 'paid',
      currency: 'EUR',
      exchangeRate: 1.1,
      amountCents: 100000,
      amountPaidCents: 100000,
      settledByRecordsCents: 100000,
    };
    const workedRows = [
      { kind: 'payment', date: '2026-10-15', amountCents: 40000, baseClearedCents: 44000 },
      { kind: 'credit', date: '2026-10-20', amountCents: 10000, baseClearedCents: 11000 },
      { kind: 'payment', date: '2026-11-02', amountCents: 50000, baseClearedCents: 55000 },
    ];

    assert.deepEqual(allocations.openAmountAsOf(workedRows, workedDoc, '2026-10-31', 'USD'), {
      cents: 50000,
      baseCents: 55000,
    });
    assert.deepEqual(allocations.openAmountAsOf(workedRows, workedDoc, '2026-11-30', 'USD'), {
      cents: 0,
      baseCents: 0,
    });

    // Workspace backfill test: pre-ledger payment, write-off, deposit, manual paid, and void anomaly
    const db = new Batch6TestDb();
    seedWorkspace(db, workspaceId, {
      uid: owner.uid,
      members: [owner.uid, bookkeeper.uid],
      roles: { [owner.uid]: 'owner', [bookkeeper.uid]: 'bookkeeper' },
      currency: 'USD',
    });

    // 1) Invoice settled by pre-ledger payment + deposit
    await db.collection('invoices').doc('inv_bf_1').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-10-05',
      status: 'paid',
      currency: 'USD',
      amountCents: 100000,
      depositCents: 20000,
      amountPaidCents: 80000,
      settledByRecordsCents: 80000,
    });
    await db.collection('payments').doc('pay_bf_1').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-10-12',
      status: 'completed',
      currency: 'USD',
      amountCents: 80000,
      allocations: [{ documentId: 'inv_bf_1', documentType: 'invoice', amountCents: 80000 }],
    });

    // 2) Invoice settled by write-off + manual cash-with-document
    await db.collection('invoices').doc('inv_bf_2').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-10-08',
      status: 'paid',
      currency: 'USD',
      amountCents: 50000,
      amountPaidCents: 50000,
      settledByRecordsCents: 30000,
      writtenOffCents: 30000,
      writtenOffAt: '2026-10-25',
    });

    // 3) Voided payment whose target bill was already zeroed vs still-counted void anomaly
    await db.collection('bills').doc('bill_void_anom').set({
      workspaceId,
      vendorId: 'vend_1',
      date: '2026-10-09',
      status: 'partially_paid',
      currency: 'USD',
      amountCents: 40000,
      amountPaidCents: 15000,
      settledByRecordsCents: 15000,
    });
    await db.collection('payments').doc('pay_void_1').set({
      workspaceId,
      vendorId: 'vend_1',
      date: '2026-10-15',
      status: 'void',
      currency: 'USD',
      amountCents: 15000,
      allocations: [{ documentId: 'bill_void_anom', documentType: 'bill', amountCents: 15000 }],
    });

    const deps = { ...runnerDependencies(db), getDb: () => db as unknown as Firestore };

    // Non-owner refused
    const forbidden = await runRegisteredCommand(
      fakeRequest(bookkeeper, { dryRun: true }),
      { definition: paymentLedgerBackfillCommand, workspaceId, input: { dryRun: true } },
      deps,
    );
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.status, 403);

    // Dry-run writes nothing
    const dry = await runRegisteredCommand(
      fakeRequest(owner, { dryRun: true }),
      { definition: paymentLedgerBackfillCommand, workspaceId, input: { dryRun: true } },
      deps,
    );
    assert.equal(dry.ok, true, JSON.stringify(dry));
    if (!dry.ok) throw new Error('Expected dryRun ok');
    const dryData = dry.data as BackfillWorkspaceResult;
    assert.equal(dryData.createdCount, 4); // payment + deposit + write_off + manual
    assert.equal(db.entries('paymentAllocations').length, 0);
    assert.equal(dryData.voidStillApplied.length, 1);
    assert.equal(dryData.voidStillApplied[0].paymentId, 'pay_void_1');
    assert.equal(dryData.unmatchedResiduals.length, 1); // bill_void_anom has unexplained 15000c

    // Real run writes the 4 deterministic rows
    const applied = await runRegisteredCommand(
      fakeRequest(owner, { dryRun: false, backfillRunId: 'bf_test_1' }),
      {
        definition: paymentLedgerBackfillCommand,
        workspaceId,
        input: { dryRun: false, backfillRunId: 'bf_test_1' },
      },
      deps,
    );
    assert.equal(applied.ok, true);
    if (!applied.ok) throw new Error('Expected backfill ok');
    const appliedData = applied.data as BackfillWorkspaceResult;
    assert.equal(appliedData.createdCount, 4);
    assert.equal(db.entries('paymentAllocations').length, 4);

    // Running a second time writes 0 new rows (100% idempotent)
    const second = await runRegisteredCommand(
      fakeRequest(owner, { dryRun: false }),
      { definition: paymentLedgerBackfillCommand, workspaceId, input: { dryRun: false } },
      deps,
    );
    assert.equal(second.ok, true);
    if (!second.ok) throw new Error('Expected second backfill ok');
    const secondData = second.data as BackfillWorkspaceResult;
    assert.equal(secondData.createdCount, 0);
    assert.equal(secondData.skippedExistingCount, 4);
    assert.equal(db.entries('paymentAllocations').length, 4);
  });
});
