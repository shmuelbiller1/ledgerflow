import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LedgerFlowClient } from '../../sdk/ledgerflowClient';
import ActiveSessionsSection from '../components/platform/settings/ActiveSessionsSection';
import RegisteredReportExplorer from '../components/reporting/RegisteredReportExplorer';
import { reconcileDocumentAllocations } from '../lib/allocationReconciliation';
import { paymentLedgerBackfillCommand } from '../server/commands/paymentLedgerBackfill';
import type { Firestore } from '../server/db/firestore';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import {
  getIntegrationCredentials,
  upsertIntegrationConnection,
} from '../server/integrations/connectionVault';
import { findExternalEntityLink } from '../server/integrations/externalLinks';
import {
  handleInboundProviderWebhook,
  signInboundWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import {
  refreshStripeConnectStatus,
  registerStripeConnectWebhookProcessor,
} from '../server/integrations/stripeConnectService';
import { retryQuarantinedSyncException } from '../server/integrations/syncEngine';
import { listSyncExceptions } from '../server/integrations/syncQuarantine';
import {
  registerAuthRoutes,
  setPasswordSignInProviderForTests,
} from '../server/routes/authRoutes';
import { createReportRouter } from '../server/routes/reportRoutes';
import type { BackfillWorkspaceResult } from '../server/services/allocationBackfillService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { useAuthStore } from '../stores/useAuthStore';
import {
  fakeRequest,
  MemoryDb,
  owner,
  runnerDependencies,
  seedWorkspace,
  workspaceId,
} from './helpers/commandTestUtils';

class ReviewTestDb extends MemoryDb {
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

beforeEach(() => {
  process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
  process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  setPasswordSignInProviderForTests(null);
  await flushScheduledOutboxDrains();
});

describe('PR #1097 Review Fixes — Domain A (Stripe Connect INT-1 Guards, Reversals & Quarantine Retry)', () => {
  test('blocks livemode=false & foreign account webhooks, retries quarantined UNMAPPED_ACCOUNT payouts once mapped, reverses failed payouts idempotently, and preserves webhookSecret on refresh', async () => {
    const db = new ReviewTestDb();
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

    const whSecret = 'whsec_review_test_secret_987654';
    const now = new Date('2026-11-29T18:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);

    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'stripe',
      displayName: 'Stripe Live US',
      externalAccountId: 'acct_live_111',
      status: 'connected',
      credentials: { webhookSecret: whSecret, accessToken: 'sk_live_conn' },
      metadata: { cashAccountId: 'acc_clearing', livemode: true },
      now: () => now,
    });

    // Verify refreshStripeConnectStatus preserves encrypted webhookSecret
    await refreshStripeConnectStatus(
      db as unknown as Firestore,
      { workspaceId, connectionId: conn.id, actorUid: owner.uid, now: () => now },
      {
        stripe: {
          accounts: {
            create: async () => ({ id: 'acct_live_111' }),
            retrieve: async () => ({
              id: 'acct_live_111',
              charges_enabled: true,
              payouts_enabled: true,
              details_submitted: true,
              default_currency: 'usd',
              requirements: { disabled_reason: null },
            }),
          },
          accountLinks: {
            create: async () => ({ url: 'https://connect.stripe.com/setup', expires_at: nowSec + 300 }),
          },
        },
      },
    );
    const decryptedAfterRefresh = await getIntegrationCredentials(
      db as unknown as Firestore,
      workspaceId,
      conn.id,
    );
    assert.equal(decryptedAfterRefresh.credentials.webhookSecret, whSecret);

    const previousSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = whSecret;
    const unreg = registerStripeConnectWebhookProcessor();
    try {
      const dispatchRaw = async (event: Record<string, unknown>) => {
        const rawBody = Buffer.from(JSON.stringify(event), 'utf8');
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

      // 1. Thread 16: livemode === false event MUST NOT post to live books or mark inbox processed
      const testModeOutcome = await dispatchRaw({
        id: 'evt_test_mode_po',
        type: 'payout.paid',
        livemode: false,
        account: 'acct_live_111',
        data: { object: { id: 'po_test_1', amount: 50000, currency: 'usd', arrival_date: nowSec } },
      });
      assert.equal(testModeOutcome.httpStatus, 500);
      assert.equal(db.entries('transactions').length, 0);
      const testInbox = db.entries('integrationInboxEvents').find(e => e.data.externalEventId === 'evt_test_mode_po');
      assert.equal(testInbox?.data.status, 'failed');

      // 2. Thread 17: foreign Stripe account event MUST NOT mutate connection or post to books
      const foreignOutcome = await dispatchRaw({
        id: 'evt_foreign_acct',
        type: 'account.updated',
        livemode: true,
        account: 'acct_foreign_attacker',
        data: {
          object: {
            id: 'acct_foreign_attacker',
            charges_enabled: false,
            payouts_enabled: false,
            details_submitted: true,
            requirements: { disabled_reason: 'rejected.fraud' },
          },
        },
      });
      // no connection holds that account, so it is refused before anything is stored or run
      assert.equal(foreignOutcome.httpStatus, 401);
      assert.equal((await db.collection('integrationConnections').doc(conn.id).get()).data()?.status, 'connected');

      // 3. Thread 19: payout.paid arrives before payoutBankAccountId is mapped -> quarantined UNMAPPED_ACCOUNT,
      //    then operator maps payoutBankAccountId and calls retryQuarantinedSyncException -> posts $250.00 & resolves!
      const unmappedOutcome = await dispatchRaw({
        id: 'evt_po_unmapped_retry',
        type: 'payout.paid',
        livemode: true,
        account: 'acct_live_111',
        data: { object: { id: 'po_retry_250', amount: 25000, currency: 'usd', arrival_date: nowSec } },
      });
      assert.equal(unmappedOutcome.httpStatus, 200);
      const openExcs = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      const payoutExc = openExcs.find(e => e.externalId === 'po_retry_250');
      assert.ok(payoutExc, 'Expected quarantined payout exception');
      assert.equal(payoutExc.reasonCode, 'UNMAPPED_ACCOUNT');

      // Retrying BEFORE mapping still refuses with 422 UNMAPPED_ACCOUNT
      const prematureRetry = await retryQuarantinedSyncException(db as unknown as Firestore, {
        workspaceId,
        exceptionId: payoutExc.id,
        actorUser: owner,
        now: () => now,
      });
      assert.equal(prematureRetry.ok, false);
      if (!prematureRetry.ok) assert.equal(prematureRetry.code, 'UNMAPPED_ACCOUNT');

      // Map payoutBankAccountId on the connection and retry -> posts balanced $250.00 journal entry & resolves exception
      const snapConn = (await db.collection('integrationConnections').doc(conn.id).get()).data()!;
      await db.collection('integrationConnections').doc(conn.id).set({
        ...snapConn,
        metadata: { ...(snapConn.metadata as object), payoutBankAccountId: 'acc_checking' },
      });

      const retryRes = await retryQuarantinedSyncException(db as unknown as Firestore, {
        workspaceId,
        exceptionId: payoutExc.id,
        actorUser: owner,
        now: () => now,
      });
      assert.equal(retryRes.ok, true, JSON.stringify(retryRes));
      const openAfterRetry = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      assert.equal(openAfterRetry.filter(e => e.externalId === 'po_retry_250').length, 0);

      // 4. Thread 18: payout.failed for an already-posted payout (`po_retry_250`) reverses it via journal.reverse idempotently
      const linkBeforeFail = await findExternalEntityLink(db as unknown as Firestore, {
        workspaceId,
        provider: 'stripe',
        connectionId: conn.id,
        entityType: 'transaction',
        externalId: 'po_retry_250',
      });
      assert.ok(linkBeforeFail);
      const origTxId = linkBeforeFail.internalId;

      const failOutcome = await dispatchRaw({
        id: 'evt_po_failed_reverse',
        type: 'payout.failed',
        livemode: true,
        account: 'acct_live_111',
        data: {
          object: {
            id: 'po_retry_250',
            amount: 25000,
            currency: 'usd',
            arrival_date: nowSec,
            failure_code: 'account_closed',
            failure_message: 'Destination bank account closed',
          },
        },
      });
      assert.equal(failOutcome.httpStatus, 200);
      const origTxAfterFail = (await db.collection('transactions').doc(origTxId).get()).data()!;
      assert.ok(origTxAfterFail.reversalEventId, 'Expected original payout journal entry to carry reversalEventId');
      const txCountAfterFirstFail = db.entries('transactions').length;
      assert.equal(txCountAfterFirstFail, 2); // original + reversal

      // Duplicate payout.failed event is an idempotent no-op (still 2 transactions)
      const dupFailOutcome = await dispatchRaw({
        id: 'evt_po_failed_reverse_dup',
        type: 'payout.failed',
        livemode: true,
        account: 'acct_live_111',
        data: {
          object: {
            id: 'po_retry_250',
            amount: 25000,
            currency: 'usd',
            arrival_date: nowSec,
            failure_code: 'account_closed',
            failure_message: 'Destination bank account closed',
          },
        },
      });
      assert.equal(dupFailOutcome.httpStatus, 200);
      assert.equal(db.entries('transactions').length, 2);
    } finally {
      unreg();
      if (previousSecret === undefined) delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
      else process.env.STRIPE_CONNECT_WEBHOOK_SECRET = previousSecret;
    }
  });
});

describe('PR #1097 Review Fixes — Domain B (EG-2 Reconciliation, Transactional Backfill, Per-Doc FX & Invalid Targets)', () => {
  test('matchesCache checks deposit/paid/records caches individually; backfill runs strictly in tx, uses each target exchangeRate, and skips/reports invalid targets', async () => {
    // Thread 4: residualCents === 0 is NOT enough if deposit vs payment or manual vs record caches disagree
    const misclassifiedDeposit = reconcileDocumentAllocations(
      {
        id: 'inv_mis_dep',
        status: 'paid',
        amountCents: 10000,
        depositCents: 3000,
        amountPaidCents: 7000,
        settledByRecordsCents: 7000,
      },
      [{ kind: 'payment', date: '2026-10-10', amountCents: 10000 }],
    );
    assert.equal(misclassifiedDeposit.residualCents, 0);
    assert.equal(misclassifiedDeposit.matchesCache, false);

    const misclassifiedManual = reconcileDocumentAllocations(
      {
        id: 'inv_mis_man',
        status: 'paid',
        amountCents: 10000,
        amountPaidCents: 10000,
        settledByRecordsCents: 4000, // 6000 was manual cash-with-document
      },
      [{ kind: 'payment', date: '2026-10-10', amountCents: 10000 }],
    );
    assert.equal(misclassifiedManual.residualCents, 0);
    assert.equal(misclassifiedManual.matchesCache, false);

    // Threads 5, 7, 8: Multi-invoice FX payment + invalid targets + zero direct writes outside command tx
    const db = new ReviewTestDb();
    seedWorkspace(db, workspaceId, { uid: owner.uid, currency: 'USD' });

    // Invoice A: €100.00 booked at 1.10 ($110.00)
    await db.collection('invoices').doc('inv_fx_a').set({
      workspaceId,
      customerId: 'cust_fx',
      date: '2026-10-01',
      status: 'paid',
      currency: 'EUR',
      exchangeRate: 1.1,
      amountCents: 10000,
      amountPaidCents: 10000,
      settledByRecordsCents: 10000,
    });
    // Invoice B: €100.00 booked at 1.25 ($125.00)
    await db.collection('invoices').doc('inv_fx_b').set({
      workspaceId,
      customerId: 'cust_fx',
      date: '2026-10-05',
      status: 'paid',
      currency: 'EUR',
      exchangeRate: 1.25,
      amountCents: 10000,
      amountPaidCents: 10000,
      settledByRecordsCents: 10000,
    });
    // Draft invoice (non-issued target)
    await db.collection('invoices').doc('inv_draft_skip').set({
      workspaceId,
      customerId: 'cust_fx',
      date: '2026-10-06',
      status: 'draft',
      currency: 'EUR',
      exchangeRate: 1.2,
      amountCents: 5000,
    });

    // Payment settles Inv A (€100) + Inv B (€100) at settlement rate 1.20 ($240.00 total -> $120.00 each),
    // plus corrupt legacy references to draft & missing invoices
    await db.collection('payments').doc('pay_fx_multi').set({
      workspaceId,
      customerId: 'cust_fx',
      date: '2026-10-20',
      status: 'completed',
      currency: 'EUR',
      exchangeRate: 1.1,
      paymentExchangeRate: 1.2,
      amountCents: 20000,
      allocations: [
        { documentId: 'inv_fx_a', documentType: 'invoice', amountCents: 10000 },
        { documentId: 'inv_fx_b', documentType: 'invoice', amountCents: 10000 },
        { documentId: 'inv_draft_skip', documentType: 'invoice', amountCents: 5000 },
        { documentId: 'inv_missing_404', documentType: 'invoice', amountCents: 2500 },
      ],
    });

    db.directWriteCount = 0;
    const deps = { ...runnerDependencies(db), getDb: () => db as unknown as Firestore };
    const outcome = await runRegisteredCommand(
      fakeRequest(owner, { dryRun: false, backfillRunId: 'bf_fx_tx' }),
      { definition: paymentLedgerBackfillCommand, workspaceId, input: { dryRun: false, backfillRunId: 'bf_fx_tx' } },
      deps,
    );
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    // Thread 5: 0 non-transactional writes — all writes committed through command runner `tx`
    assert.equal(db.directWriteCount, 0);

    if (!outcome.ok) throw new Error('Expected backfill command ok');
    const res = outcome.data as BackfillWorkspaceResult;
    assert.equal(res.createdCount, 2); // Only inv_fx_a and inv_fx_b
    assert.equal(res.invalidTargets.length, 2);
    assert.equal(res.allDocumentsReconciled, false); // False because invalidTargets were surfaced

    const rows = db.entries('paymentAllocations').map(e => e.data);
    const rowA = rows.find(r => r.documentId === 'inv_fx_a')!;
    const rowB = rows.find(r => r.documentId === 'inv_fx_b')!;
    // Thread 7 worked figures:
    // Inv A: cleared €100 @ 1.10 = 11000c, settled @ 1.20 = 12000c -> +1000c realized FX gain
    assert.equal(rowA.documentRate, 1.1);
    assert.equal(rowA.baseClearedCents, 11000);
    assert.equal(rowA.baseSettledCents, 12000);
    assert.equal(rowA.realizedFxCents, 1000);
    // Inv B: cleared €100 @ 1.25 = 12500c, settled @ 1.20 = 12000c -> -500c realized FX loss
    assert.equal(rowB.documentRate, 1.25);
    assert.equal(rowB.baseClearedCents, 12500);
    assert.equal(rowB.baseSettledCents, 12000);
    assert.equal(rowB.realizedFxCents, -500);
  });
});

describe('PR #1097 Review Fixes — Domain C (RPT-1 Worked Figures: Budget, Tax, As-Of Inventory, As-Of Aging, IssueDate)', () => {
  test('enforces zero out-of-period budgets, legacy taxCents + exempt exclusion, historical asOf inventory & aging reconstruction, and issueDate fallback', async () => {
    const db = new ReviewTestDb();
    seedWorkspace(db, workspaceId, { uid: owner.uid, currency: 'USD', timezone: 'UTC' });

    await db.collection('chartAccounts').doc('acc_inv').set({
      workspaceId,
      name: 'Inventory Asset',
      code: '1400',
      type: 'asset',
      subtype: 'inventory',
    });
    await db.collection('chartAccounts').doc('acc_cash').set({
      workspaceId,
      name: 'Cash',
      code: '1000',
      type: 'asset',
    });
    await db.collection('chartAccounts').doc('acc_exp').set({
      workspaceId,
      name: 'Marketing Expense',
      code: '6100',
      type: 'expense',
    });

    // Thread 9: Budget strictly for 2026-10 ($800.00) -> must be 0 in 2026-11
    await db.collection('budgets').doc('bud_oct_only').set({
      workspaceId,
      targetType: 'account',
      targetId: 'acc_exp',
      period: '2026-10',
      amountCents: 80000,
      createdAt: '2026-10-01T00:00:00.000Z',
    });

    // Threads 10 & 11:
    //  - Legacy `taxCents` invoice: $117.00 gross ($100.00 net + $17.00 tax via `taxCents`)
    //  - Mixed taxable + exempt invoice: $1,060.00 gross ($600.00 taxable @ 10% = $60.00 tax + $400.00 exempt)
    //  - Purely exempt bill: $500.00 with taxTreatment: 'exempt' -> excluded from taxable base
    await db.collection('invoices').doc('inv_legacy_taxcents').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-10-10',
      dueDate: '2026-10-25',
      status: 'paid', // Paid later on 2026-11-15 -> MUST still appear open on 2026-10-31 aging!
      currency: 'USD',
      amountCents: 11700,
      amountPaidCents: 11700,
      settledByRecordsCents: 11700,
      taxCents: 1700,
      taxRateName: 'Legacy VAT',
    });
    await db.collection('paymentAllocations').doc('pay_nov_15').set({
      workspaceId,
      date: '2026-11-15',
      kind: 'payment',
      side: 'receivable',
      partyId: 'cust_1',
      documentType: 'invoice',
      documentId: 'inv_legacy_taxcents',
      sourceType: 'payment',
      sourceId: 'p_nov',
      currency: 'USD',
      amountCents: 11700,
      baseClearedCents: 11700,
      baseSettledCents: 11700,
      realizedFxCents: 0,
    });

    // Post-cutoff invoice issued 2026-11-20 -> MUST be excluded from 2026-10-31 aging (Thread 13)
    await db.collection('invoices').doc('inv_after_cutoff').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-11-20',
      dueDate: '2026-12-20',
      status: 'sent',
      currency: 'USD',
      amountCents: 30000,
      taxAmountCents: 6000,
      taxRate: 10,
      exemptAmountCents: 0,
      taxRateName: 'Mixed Tax',
    });

    await db.collection('invoices').doc('inv_mixed_exempt').set({
      workspaceId,
      customerId: 'cust_1',
      date: '2026-10-12',
      dueDate: '2026-11-12',
      status: 'sent',
      currency: 'USD',
      amountCents: 106000,
      taxAmountCents: 6000,
      taxRate: 10,
      exemptAmountCents: 40000,
      taxRateName: 'State Sales Tax',
    });

    // Thread 15: Bill with ONLY `issueDate` (no `date` field) + purely exempt treatment
    await db.collection('bills').doc('bill_issuedate_only').set({
      workspaceId,
      vendorId: 'vend_legacy',
      vendorName: 'Legacy Paper Co',
      issueDate: '2026-10-18',
      dueDate: '2026-11-18',
      status: 'pending',
      currency: 'USD',
      amountCents: 25000,
      taxTreatment: 'exempt',
    });

    // Thread 12: Historical inventory valuation at 2026-06-30
    //  - 2026-06-01 purchase: 10 units @ $50 = $500 (GL +50000)
    //  - 2026-09-15 purchase:  4 units @ $50 = $200 (GL +20000)
    //  - Current item quantityAtHand today (2026-11-29) is 14 ($700)
    await db.collection('inventory').doc('item_sensor').set({
      workspaceId,
      sku: 'SNS-1',
      name: 'Optical Sensor',
      category: 'Sensors',
      quantityAtHand: 14,
      unitCostCents: 5000,
    });
    await db.collection('stockMoves').doc('sm_1').set({
      workspaceId,
      itemId: 'item_sensor',
      itemName: 'Optical Sensor',
      date: '2026-06-01',
      kind: 'purchase',
      quantity: 10,
      quantityBefore: 0,
      quantityAfter: 10,
      unitCostCents: 5000,
      valueCents: 50000,
      seq: '2026-06-01T10:00:00.000Z-0001',
      uid: owner.uid,
      createdAt: '2026-06-01T10:00:00.000Z',
    });
    await db.collection('stockMoves').doc('sm_2').set({
      workspaceId,
      itemId: 'item_sensor',
      itemName: 'Optical Sensor',
      date: '2026-09-15',
      kind: 'purchase',
      quantity: 4,
      quantityBefore: 10,
      quantityAfter: 14,
      unitCostCents: 5000,
      valueCents: 20000,
      seq: '2026-09-15T10:00:00.000Z-0001',
      uid: owner.uid,
      createdAt: '2026-09-15T10:00:00.000Z',
    });
    await db.collection('transactions').doc('tx_inv_jun').set({
      workspaceId,
      date: '2026-06-01',
      description: 'June stock receipt',
      currency: 'USD',
      totalAmountCents: 50000,
      status: 'completed',
      lines: [
        { accountId: 'acc_inv', amountCents: 50000 },
        { accountId: 'acc_cash', amountCents: -50000 },
      ],
    });
    await db.collection('transactions').doc('tx_inv_sep').set({
      workspaceId,
      date: '2026-09-15',
      description: 'September stock receipt',
      currency: 'USD',
      totalAmountCents: 20000,
      status: 'completed',
      lines: [
        { accountId: 'acc_inv', amountCents: 20000 },
        { accountId: 'acc_cash', amountCents: -20000 },
      ],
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
      const seenQueries: string[] = [];
      const client = new LedgerFlowClient({
        apiKey: 'lf_test.secret',
        baseUrl: `http://127.0.0.1:${port}`,
        fetch: async (url, init) => {
          seenQueries.push(String(url));
          return originalFetch(url, init);
        },
      });

      // Thread 1: params cannot override workspaceId or format
      const safeRun = await client.runReport(workspaceId, 'budget-vs-actual', {
        workspaceId: 'attacker_ws',
        format: 'xlsx',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      assert.ok(seenQueries.at(-1)?.includes(`workspaceId=${workspaceId}`));
      assert.ok(!seenQueries.at(-1)?.includes('attacker_ws'));
      assert.ok(!seenQueries.at(-1)?.includes('format=xlsx'));

      // Thread 9: 2026-10 budget queried in 2026-11 keeps budgetCents = 0 & utilizationBps = null
      assert.equal(safeRun.totals?.budgetCents, 0);
      assert.equal(safeRun.totals?.utilizationBps, null);

      const safeXlsx = await client.exportReportXlsx(workspaceId, 'budget-vs-actual', {
        workspaceId: 'attacker_ws',
        format: 'csv',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      assert.ok(seenQueries.at(-1)?.includes(`workspaceId=${workspaceId}`));
      assert.ok(seenQueries.at(-1)?.includes('format=xlsx'));
      assert.equal(safeXlsx[0], 0x50); // PK zip header

      // Threads 10 & 11: Tax Summary in Oct 2026
      const taxOct = await client.runReport(workspaceId, 'tax-summary', {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      const legacyRow = taxOct.rows.find(r => r.cells.taxName === 'Legacy VAT');
      assert.ok(legacyRow, 'Expected Legacy VAT row from taxCents fallback');
      assert.equal(legacyRow.cells.taxableBaseCents, 10000);
      assert.equal(legacyRow.cells.taxCents, 1700);

      const mixedRow = taxOct.rows.find(r => r.cells.taxName === 'State Sales Tax');
      assert.ok(mixedRow, 'Expected State Sales Tax row');
      assert.equal(mixedRow.cells.taxableBaseCents, 60000); // $400 exempt excluded!
      assert.equal(mixedRow.cells.taxCents, 6000);
      assert.equal(taxOct.rows.length, 2); // Purely exempt bill_issuedate_only NOT counted as taxable!

      // Threads 13 & 14: AR Aging as of 2026-10-31 includes inv_legacy_taxcents ($117 paid Nov 15) + inv_mixed_exempt ($1,060) = $1,177 (117700c),
      //                  and excludes inv_after_cutoff (issued Nov 20)!
      const agingOct = await client.runReport(workspaceId, 'ar-aging-summary', {
        asOfDate: '2026-10-31',
      });
      assert.equal(agingOct.totals?.totalCents, 117700);
      assert.equal(agingOct.totals?.d1_30Cents, 11700); // due 2026-10-25 -> 6 days overdue on Oct 31
      assert.equal(agingOct.totals?.currentCents, 106000); // due 2026-11-12 -> current on Oct 31

      // Thread 15: Expenses by Vendor uses issueDate fallback when date is absent
      const expOct = await client.runReport(workspaceId, 'expenses-by-vendor', {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      assert.equal(expOct.totals?.netExpensesCents, 25000);

      // Thread 12: Inventory Valuation as of 2026-06-30 reconstructs 10 units = $500.00 matching June 30 GL ($500.00 -> diff 0)
      const invJun = await client.runReport(workspaceId, 'inventory-valuation', {
        asOfDate: '2026-06-30',
      });
      assert.equal(invJun.totals?.quantity, 10);
      assert.equal(invJun.totals?.valueCents, 50000);
      assert.equal((invJun.metadata as { differenceCents?: number | null })?.differenceCents, 0);
      assert.equal((invJun.metadata as { comparable?: boolean })?.comparable, true);

      // Thread 12b: If an item has stock on hand today with NO stockMoves history, historical asOf valuation
      // marks comparable=false and differenceCents=null instead of comparing today's stock to June's GL!
      await db.collection('inventory').doc('item_untracked_hist').set({
        workspaceId,
        sku: 'UNT-9',
        name: 'Legacy Widget',
        category: 'Hardware',
        quantityAtHand: 5,
        unitCostCents: 3000,
      });
      const invJunIncomplete = await client.runReport(workspaceId, 'inventory-valuation', {
        asOfDate: '2026-06-29',
      });
      assert.equal(invJunIncomplete.totals?.valueCents, null);
      assert.equal((invJunIncomplete.metadata as { comparable?: boolean })?.comparable, false);
      assert.equal((invJunIncomplete.metadata as { differenceCents?: number | null })?.differenceCents, null);

      // Invalid calendar date (2026-02-31) rejected with 400
      await assert.rejects(
        () => client.runReport(workspaceId, 'inventory-valuation', { asOfDate: '2026-02-31' }),
        (err: unknown) => (err as { status?: number })?.status === 400,
      );

      // Thread 3: RegisteredReportExplorer mounts RegisteredReportView and wires onDownloadXlsx to format=xlsx
      useAuthStore.setState({
        user: { uid: owner.uid, email: owner.email, isAnonymous: false } as never,
        currentWorkspaceId: workspaceId,
        isGuest: false,
      });
      let xlsxEndpointCalled = false;
      const clickedDownloads: string[] = [];
      const prevCreateObjectURL = URL.createObjectURL;
      const prevRevokeObjectURL = URL.revokeObjectURL;
      const prevAnchorClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = () => 'blob:test-xlsx';
      URL.revokeObjectURL = () => undefined;
      HTMLAnchorElement.prototype.click = function () {
        clickedDownloads.push(this.download);
      };
      globalThis.fetch = async (input, init) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (raw.includes('format=xlsx')) xlsxEndpointCalled = true;
        const target = raw.startsWith('/') ? `http://127.0.0.1:${port}${raw}` : raw;
        return originalFetch(target, init);
      };
      try {
        render(
          <RegisteredReportExplorer
            activeTab="tax-liability"
            startDate="2026-10-01"
            endDate="2026-10-31"
            onClose={() => undefined}
          />,
        );
        await waitFor(() => {
          assert.ok(screen.getByText('Legacy VAT'));
        });
        fireEvent.click(screen.getByRole('button', { name: /Excel/i }));
        await waitFor(() => {
          assert.equal(xlsxEndpointCalled, true);
          assert.ok(clickedDownloads.some(name => /^tax-summary-.*\.xlsx$/.test(name)));
        });
      } finally {
        URL.createObjectURL = prevCreateObjectURL;
        URL.revokeObjectURL = prevRevokeObjectURL;
        HTMLAnchorElement.prototype.click = prevAnchorClick;
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('PR #1097 Review Fixes — Domain D (#945 Trusted Failed-Login Producer & Session Boundary Reset)', () => {
  test('POST /api/v1/auth/password-sign-in records server-attributed failed_login events and fires S-13 burst alerts without account enumeration', async () => {
    const db = new ReviewTestDb();
    const targetUid = 'user_target_s13';
    seedWorkspace(db, workspaceId, {
      uid: owner.uid,
      members: [owner.uid, targetUid],
      roles: { [owner.uid]: 'owner', [targetUid]: 'bookkeeper' },
      currency: 'USD',
    });
    await db.collection('users').doc(targetUid).set({
      uid: targetUid,
      email: 'target@example.test',
    });

    setPasswordSignInProviderForTests(async (email, password) => {
      if (email === 'target@example.test' && password === 'correct-horse-battery-staple') {
        return {
          ok: true,
          status: 200,
          accessToken: 'jwt_access_ok',
          refreshToken: 'jwt_refresh_ok',
          user: { id: targetUid, email },
        };
      }
      return { ok: false, status: 400, errorMessage: 'Invalid login credentials' };
    });

    const app = express();
    app.use(express.json());
    registerAuthRoutes(app, { db: db as unknown as Firestore });
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const postSignIn = async (email: string, password: string) =>
        originalFetch(`http://127.0.0.1:${port}/api/v1/auth/password-sign-in`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'ReviewTest/1.0' },
          body: JSON.stringify({ email, password }),
        });

      // Unknown email returns identical 401 response and writes 0 loginAudits
      const unknownRes = await postSignIn('nobody@example.test', 'wrong');
      assert.equal(unknownRes.status, 401);
      const unknownBody = (await unknownRes.json()) as { code?: string };
      assert.equal(unknownBody.code, 'invalid-credential');
      assert.equal(db.entries('loginAudits').length, 0);

      // 5 wrong-password attempts against target@example.test return uniform 401 AND trigger S-13 burst alerts
      for (let i = 0; i < 5; i++) {
        const wrongRes = await postSignIn('target@example.test', `wrong-${i}`);
        assert.equal(wrongRes.status, 401);
        const wrongBody = (await wrongRes.json()) as { code?: string };
        assert.equal(wrongBody.code, 'invalid-credential');
      }
      const failedAudits = db
        .entries('loginAudits')
        .filter(e => e.data.uid === targetUid && e.data.event === 'failed_login');
      assert.equal(failedAudits.length, 5);
      const burstNotifs = db
        .entries('notifications')
        .filter(n => String(n.data.title || '').toLowerCase().includes('failed'));
      assert.ok(burstNotifs.length >= 1, 'Expected S-13 failed-login burst notification');

      // Correct password succeeds with 200 and returns tokens
      const okRes = await postSignIn('target@example.test', 'correct-horse-battery-staple');
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { access_token?: string };
      assert.equal(okBody.access_token, 'jwt_access_ok');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('ActiveSessionsSection resets state immediately when switching accounts', async () => {
    useAuthStore.setState({
      user: { uid: 'user_alice', email: 'alice@example.test', isAnonymous: false } as never,
      currentWorkspaceId: 'ws_alice',
      isGuest: false,
    });

    globalThis.fetch = async () => {
      const currentUid = useAuthStore.getState().user?.uid;
      const sessions =
        currentUid === 'user_alice'
          ? [
              {
                id: '11111111-1111-4111-8111-111111111111',
                createdAt: '2026-11-29T10:00:00.000Z',
                lastActiveAt: '2026-11-29T11:00:00.000Z',
                ip: '198.51.100.1',
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
                aal: 'aal2',
                current: true,
              },
            ]
          : [
              {
                id: '22222222-2222-4222-8222-222222222222',
                createdAt: '2026-11-29T12:00:00.000Z',
                lastActiveAt: '2026-11-29T12:30:00.000Z',
                ip: '203.0.113.9',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/132.0',
                aal: 'aal2',
                current: true,
              },
            ];
      return new Response(JSON.stringify({ status: 'success', sessions }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    render(<ActiveSessionsSection />);
    await waitFor(() => {
      assert.ok(screen.getByText(/Safari on iOS/i));
      assert.ok(screen.getByText(/198\.51\.100\.1/));
    });

    act(() => {
      useAuthStore.setState({
        user: { uid: 'user_bob', email: 'bob@example.test', isAnonymous: false } as never,
        currentWorkspaceId: 'ws_bob',
        isGuest: false,
      });
    });

    await waitFor(() => {
      assert.equal(screen.queryByText(/198\.51\.100\.1/), null);
      assert.ok(screen.getByText(/Firefox on Windows/i));
      assert.ok(screen.getByText(/203\.0\.113\.9/));
    });
  });
});
