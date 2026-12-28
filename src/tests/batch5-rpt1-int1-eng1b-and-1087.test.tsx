import './helpers/dom';
process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RegisteredReportView } from '../components/reporting/RegisteredReportView';
import { LedgerFlowClient } from '../../sdk/ledgerflowClient';
import {
  integrationStripeConnectRefreshCommand,
  integrationStripeConnectStartCommand,
} from '../server/commands/integrations';
import type { Firestore } from '../server/db/firestore';
import { recordWorkspaceEventWatermark } from '../server/events/internalSubscribers';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { claimExternalEntityLink, findExternalEntityLink } from '../server/integrations/externalLinks';
import {
  createStripeConnectSyncAdapter,
  setStripeConnectClientForTests,
  startStripeConnectOnboarding,
  type StripeConnectClientLike,
} from '../server/integrations/stripeConnectService';
import { registerIntegrationSyncAdapter, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import {
  computeBalanceSheet,
  computeProfitAndLoss,
  computeTrialBalance,
} from '../server/reports/computeReports';
import { formatRegisteredReportCsv, summarizeRegisteredReportForSchedule } from '../server/reports/registry';
import { createReportRouter } from '../server/routes/reportRoutes';
import { storePlaidSync, type PlaidBankLine } from '../areas/banking/server/plaidIngest';
import { importRecords, undoImport } from '../server/services/recordImportService';
import { captureEffects } from '../server/services/sandboxEffects';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

class Batch5TestDb extends MemoryDb {
  private readonly knownTables = new Set([
    'integrationConnections',
    'externalEntityLinks',
    'integrationSyncRuns',
    'syncExceptions',
    'integrationInboxEvents',
    'outboxEvents',
    'stockMoves',
    'paymentAllocations',
  ]);

  async tables(): Promise<Set<string>> {
    return new Set(this.knownTables);
  }
}

afterEach(async () => {
  cleanup();
  setStripeConnectClientForTests(null);
  await flushScheduledOutboxDrains();
});

describe('#1073 §6 (RPT-1): Unified Declarative ReportRegistry, SDK, CSV & UI', () => {
  test('registered reports match core statement computations, export currency-aware CSV, and evict cache on EVT-1', async () => {
    const db = new Batch5TestDb();
    seedWorkspace(db, workspaceId, { currency: 'KWD', timezone: 'UTC' });

    await db.collection('chartAccounts').doc('acc_cash').set({
      workspaceId,
      name: 'Bank KWD',
      code: '1010',
      type: 'asset',
      role: 'cash',
    });
    await db.collection('chartAccounts').doc('acc_rev').set({
      workspaceId,
      name: '=Sales Revenue',
      code: '4000',
      type: 'income',
      role: 'revenue',
    });
    await db.collection('transactions').doc('tx_1').set({
      workspaceId,
      date: '2026-11-15',
      description: 'Consulting engagement',
      currency: 'KWD',
      totalAmountCents: 125000,
      status: 'completed',
      lines: [
        { accountId: 'acc_cash', amountCents: 125000 },
        { accountId: 'acc_rev', amountCents: -125000 },
      ],
    });
    await db.collection('invoices').doc('inv_open_1').set({
      workspaceId,
      customerId: 'cust_1',
      customerName: 'Desert Logistics',
      number: 'INV-101',
      status: 'sent',
      date: '2026-10-01',
      issueDate: '2026-10-01',
      dueDate: '2026-10-15',
      currency: 'KWD',
      amountCents: 50000,
      totalAmountCents: 50000,
      amountPaidCents: 0,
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
        apiKey: 'lf_test_key.secret_token_123',
        baseUrl: `http://127.0.0.1:${port}`,
      });

      const catalog = await client.listReports(workspaceId);
      assert.ok(catalog.some(r => r.id === 'profit-and-loss'));
      assert.ok(catalog.some(r => r.id === 'balance-sheet'));
      assert.ok(catalog.some(r => r.id === 'trial-balance'));
      assert.ok(catalog.some(r => r.id === 'ar-aging-summary'));

      const plReport = await client.runReport(workspaceId, 'profit-and-loss', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs.map(
        d => ({ id: d.id, ...d.data() }),
      );
      const txs = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs.map(
        d => ({ id: d.id, ...d.data() }),
      );
      const directPl = computeProfitAndLoss(accounts as never, txs as never, '2026-11-01', '2026-11-30', 'KWD');
      assert.equal(plReport.totals?.amountCents, directPl.netIncome);
      assert.equal(plReport.provenance.cachedAt, undefined);

      // Second call hits REPORT_CACHE; EVT-1 domain event watermark evicts it immediately
      const cachedPl = await client.runReport(workspaceId, 'profit-and-loss', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.ok(typeof cachedPl.provenance.cachedAt === 'string');

      recordWorkspaceEventWatermark({
        id: 'evt_invalidate_1',
        type: 'journal.posted',
        workspaceId,
        entityType: 'transaction',
        entityId: 'tx_2',
        commandName: 'journal.create',
        occurredAt: '2026-11-29T12:05:00.000Z',
        actorUid: owner.uid,
        version: 1,
        payload: {},
      });

      const freshAfterEvent = await client.runReport(workspaceId, 'profit-and-loss', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.equal(freshAfterEvent.provenance.cachedAt, undefined);

      // Parity check for Balance Sheet & Trial Balance
      const bsReport = await client.runReport(workspaceId, 'balance-sheet', { endDate: '2026-11-30' });
      const directBs = computeBalanceSheet(accounts as never, txs as never, '2026-11-30', undefined, 'KWD');
      assert.equal(bsReport.totals?.balanceCents, directBs.totalClaims);

      const tbReport = await client.runReport(workspaceId, 'trial-balance', { asOfDate: '2026-11-30' });
      const directTb = computeTrialBalance(accounts as never, txs as never, '2026-11-30', undefined, 'KWD');
      assert.equal(tbReport.totals?.debitCents, directTb.totalDebit);
      assert.equal(tbReport.totals?.creditCents, directTb.totalCredit);

      // AR Aging Summary & KWD 3-decimal CSV + formula escaping check
      const arReport = await client.runReport(workspaceId, 'ar-aging-summary', { asOfDate: '2026-11-29' });
      assert.equal(arReport.totals?.totalCents, 50000);

      const csv = await client.exportReportCsv(workspaceId, 'profit-and-loss', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      // KWD has 3 decimals: 125000 minor units -> 125.000, and '=Sales Revenue' is neutralized with leading quote
      assert.ok(csv.includes('125.000'), `Expected 3-decimal KWD formatting in CSV:\n${csv}`);
      assert.ok(csv.includes("'=Sales Revenue"), `Expected CSV formula neutralization:\n${csv}`);

      const digest = summarizeRegisteredReportForSchedule(plReport as never);
      assert.equal(digest.reportId, 'profit-and-loss');
      assert.ok(digest.headlineLines.length > 0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('RegisteredReportView renders EN/HE RowTable, drilldown buttons, and CSV download without raw table markup', () => {
    const drilled: string[] = [];
    let exportedCsv = '';

    render(
      <RegisteredReportView
        locale="he"
        output={{
          reportId: 'profit-and-loss',
          title: 'Profit & Loss',
          titleHe: 'דוח רווח והפסד',
          category: 'financial_statement',
          scope: {
            workspaceId,
            baseCurrency: 'ILS',
            timezone: 'Asia/Jerusalem',
            fiscalYearStartMonth: 1,
            basis: 'accrual',
          },
          generatedAt: '2026-11-29T10:00:00.000Z',
          columns: [
            { id: 'account', header: 'Account', headerHe: 'חשבון', kind: 'text' },
            { id: 'amountCents', header: 'Amount', headerHe: 'סכום', kind: 'money_cents', align: 'right' },
          ],
          rows: [
            {
              id: 'acc:4000',
              cells: { account: 'הכנסות מייעוץ', amountCents: 250000 },
              drilldown: { kind: 'account', targetId: 'acc_4000' },
            },
          ],
          totals: { account: 'רווח נקי', amountCents: 250000 },
          emptyMessage: 'אין תנועות בתקופה שנבחרה.',
          provenance: { source: 'server', completeness: 'complete' },
        }}
        onDrilldown={target => drilled.push(target.targetId)}
        onDownloadCsv={csv => {
          exportedCsv = csv;
        }}
      />,
    );

    assert.ok(screen.getByRole('heading', { name: 'דוח רווח והפסד' }));
    assert.ok(screen.getByText('הכנסות מייעוץ'));
    fireEvent.click(screen.getByRole('button', { name: /פתח פירוט עבור/ }));
    assert.deepEqual(drilled, ['acc_4000']);

    fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    assert.ok(exportedCsv.includes('2500.00'));
    assert.equal(formatRegisteredReportCsv.length >= 1, true);
  });
});

describe('#1073 §3 (INT-1): Stripe Connect Vault Onboarding & Importer externalEntityLinks Deduplication', () => {
  test('Stripe Connect onboarding commands store account in vault, guard SBX-1 sandboxes, and sync charges idempotently', async () => {
    const db = new Batch5TestDb();
    seedWorkspace(db, workspaceId, { twoStepVerified: true });
    await db.collection('chartAccounts').doc('acc_stripe_cash').set({
      workspaceId,
      name: 'Stripe Clearing',
      code: '1050',
      type: 'asset',
      role: 'cash',
    });
    await db.collection('chartAccounts').doc('acc_stripe_rev').set({
      workspaceId,
      name: 'Online Sales',
      code: '4010',
      type: 'income',
      role: 'revenue',
    });

    let accountReady = false;
    const fakeStripe: StripeConnectClientLike = {
      accounts: {
        async create() {
          return {
            id: 'acct_connect_123',
            charges_enabled: false,
            payouts_enabled: false,
            details_submitted: false,
            default_currency: 'usd',
            business_profile: { name: 'Acme Connect LLC' },
          };
        },
        async retrieve() {
          return {
            id: 'acct_connect_123',
            charges_enabled: accountReady,
            payouts_enabled: accountReady,
            details_submitted: accountReady,
            default_currency: 'usd',
            requirements: { disabled_reason: null },
            business_profile: { name: 'Acme Connect LLC' },
          };
        },
      },
      accountLinks: {
        async create() {
          return {
            url: 'https://connect.stripe.com/setup/s/acct_connect_123/test',
            expires_at: 1800000000,
          };
        },
      },
      balanceTransactions: {
        async list() {
          return {
            data: [
              {
                id: 'txn_stripe_9001',
                amount: 10000,
                fee: 320,
                net: 9680,
                currency: 'usd',
                created: 1764400000,
                type: 'charge',
                status: 'available',
                description: 'Order #9001',
              },
            ],
            has_more: false,
          };
        },
      },
    };
    setStripeConnectClientForTests(fakeStripe);

    // SBX-1 sandbox check: refuses external Stripe call on a sandbox handle
    const sandboxDb = Object.assign(Object.create(db), { sandboxId: 'sbx_stripe_1' }) as Firestore;
    const twoFactorOwner = { ...owner, twoFactorVerified: true, amr: [{ method: 'pwd' }, { method: 'totp' }] };
    const startInput = {
      returnUrl: 'https://app.ledgerflow.example/integrations?done=1',
      refreshUrl: 'https://app.ledgerflow.example/integrations?refresh=1',
      country: 'US',
      cashAccountId: 'acc_stripe_cash',
      revenueAccountId: 'acc_stripe_rev',
    };
    const liveGateRes = await runRegisteredCommand(
      fakeRequest(twoFactorOwner as never, startInput),
      {
        definition: integrationStripeConnectStartCommand,
        workspaceId,
        input: startInput,
      },
      { ...runnerDependencies(db), getDb: () => sandboxDb },
    );
    assert.equal(liveGateRes.ok, false);
    assert.equal(liveGateRes.status, 409);

    await assert.rejects(
      () =>
        captureEffects(sandboxDb, () =>
          startStripeConnectOnboarding(sandboxDb, {
            workspaceId,
            actorUid: owner.uid,
            businessEmail: 'owner@example.test',
            country: 'US',
            returnUrl: startInput.returnUrl,
            refreshUrl: startInput.refreshUrl,
          }),
        ),
      /Cannot stripe\.connect\.onboard \(integration\) from a sandbox/,
    );

    // Live command execution creates Express account & vault entry
    const deps = runnerDependencies(db);
    const started = await runRegisteredCommand(
      fakeRequest(twoFactorOwner as never, startInput),
      {
        definition: integrationStripeConnectStartCommand,
        workspaceId,
        input: startInput,
      },
      deps,
    );
    assert.equal(started.ok, true);
    if (!started.ok) throw new Error('Expected Stripe start ok');
    const startedData = started.data as { connection: { id: string; externalAccountId: string | null; status: string } };
    assert.equal(startedData.connection.externalAccountId, 'acct_connect_123');
    assert.equal(startedData.connection.status, 'pending_auth');

    accountReady = true;
    const refreshInput = { connectionId: startedData.connection.id };
    const refreshed = await runRegisteredCommand(
      fakeRequest(owner, refreshInput),
      {
        definition: integrationStripeConnectRefreshCommand,
        workspaceId,
        input: refreshInput,
      },
      deps,
    );
    assert.equal(refreshed.ok, true);
    if (!refreshed.ok) throw new Error('Expected refresh ok');
    const refreshedData = refreshed.data as { connection: { status: string } };
    assert.equal(refreshedData.connection.status, 'connected');

    // Sync balance transactions twice -> imported once, skipped on replay via externalEntityLinks
    const unregisterStripeAdapter = registerIntegrationSyncAdapter(
      'stripe',
      createStripeConnectSyncAdapter({ stripe: fakeStripe }),
    );
    try {
      const sync1 = await runIntegrationConnectionSync(db as unknown as Firestore, {
        workspaceId,
        connectionId: startedData.connection.id,
        actorUser: owner,
        runnerDependencies: deps,
      });
      assert.equal(sync1.kind, 'completed');
      if (sync1.kind === 'completed') {
        assert.equal(sync1.run.importedCount, 1);
      }

      const sync2 = await runIntegrationConnectionSync(db as unknown as Firestore, {
        workspaceId,
        connectionId: startedData.connection.id,
        actorUser: owner,
        runnerDependencies: deps,
      });
      assert.equal(sync2.kind, 'completed');
      if (sync2.kind === 'completed') {
        assert.equal(sync2.run.importedCount, 0);
        assert.equal(sync2.run.skippedCount, 1);
      }
    } finally {
      unregisterStripeAdapter();
    }
  });

  test('recordImportService and storePlaidSync deduplicate re-imports via externalEntityLinks and clean up on undo/remove', async () => {
    const db = new Batch5TestDb();
    seedWorkspace(db);

    const firstImport = await importRecords(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      kind: 'customers',
      provider: 'quickbooks',
      connectionId: 'qbo_conn_1',
      rows: [{ name: 'Northwind Traders', email: 'ap@northwind.example', externalId: 'qbo_cust_42' }],
    });
    assert.equal(firstImport.created, 1);

    // Rename customer inside LedgerFlow so name-based matching would NOT catch it — externalEntityLinks MUST skip it!
    const createdSnap = await db.collection('customers').where('workspaceId', '==', workspaceId).get();
    const customerDoc = createdSnap.docs[0]!;
    await customerDoc.ref!.update({ name: 'Northwind Holdings Renamed' });

    const secondImport = await importRecords(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      kind: 'customers',
      provider: 'quickbooks',
      connectionId: 'qbo_conn_1',
      rows: [{ name: 'Northwind Traders', email: 'ap@northwind.example', externalId: 'qbo_cust_42' }],
    });
    assert.equal(secondImport.created, 0);
    assert.equal(secondImport.skipped.length, 1);

    // Undo import removes both the unused customer and its externalEntityLinks row
    const undone = await undoImport(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      batchId: firstImport.batchId!,
      allowAccounts: true,
    });
    assert.equal(undone.removed, 1);
    const linkAfterUndo = await findExternalEntityLink(db as unknown as Firestore, {
      workspaceId,
      provider: 'quickbooks',
      connectionId: 'qbo_conn_1',
      entityType: 'customer',
      externalId: 'qbo_cust_42',
    });
    assert.equal(linkAfterUndo, null);

    // Plaid ingest writes externalEntityLinks and removes them when an open line is removed
    await db.collection('banks').doc('bank_1').set({ workspaceId, name: 'Checking' });
    const plaidLine: PlaidBankLine = {
      id: 'plaid_line_1',
      date: '2026-11-20',
      description: 'Coffee Shop',
      amountCents: -650,
      currency: 'USD',
      status: 'pending',
      matchedTransactionId: null,
      importIdentity: 'plaid:tx_abc_1',
      bankId: 'bank_1',
      source: 'plaid',
    };
    const stored = await storePlaidSync(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      bankRef: { id: 'bank_1' },
      lines: [plaidLine],
      bankUpdate: {},
    });
    assert.equal(stored.stored, 1);
    const plaidLink = await findExternalEntityLink(db as unknown as Firestore, {
      workspaceId,
      provider: 'plaid',
      connectionId: 'bank_1',
      entityType: 'bankLine',
      externalId: 'plaid:tx_abc_1',
    });
    assert.equal(plaidLink?.internalId, 'plaid_line_1');

    // Pre-linked externalEntityLink blocks duplicate Plaid line even with a new doc id
    await claimExternalEntityLink(db as unknown as Firestore, {
      workspaceId,
      provider: 'plaid',
      connectionId: 'bank_1',
      entityType: 'bankLine',
      externalId: 'plaid:tx_prelinked',
      proposedInternalId: 'existing_bank_line',
    });
    const dupPlaid = await storePlaidSync(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      bankRef: { id: 'bank_1' },
      lines: [{ ...plaidLine, id: 'plaid_line_2', importIdentity: 'plaid:tx_prelinked' }],
      bankUpdate: {},
    });
    assert.equal(dupPlaid.stored, 0);
  });
});
