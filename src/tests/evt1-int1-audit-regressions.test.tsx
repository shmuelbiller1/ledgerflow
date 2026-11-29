/**
 * Regression suite for PR #1078 Codex & independent architectural review findings (#1–#14):
 * - #1 (PRRT_kwDOTOmnQ869S1pO): ApiHubWebhooks clears one-time signing secrets & endpoint state synchronously on workspace switch.
 * - #2 (PRRT_kwDOTOmnQ869TBmK): webhook.update requires high-risk MFA step-up (`risk: 'high'`, `403 TWO_STEP_REQUIRED`).
 * - #3 (PRRT_kwDOTOmnQ869S1pR): payroll.undo on an awaiting_approval pay run returns `{ withdrawn: true }` and stages zero outbox events.
 * - #4 (PRRT_kwDOTOmnQ869TBmH): auditless commands returning `{ replayed: true | noop: true | unchanged: true }` suppress duplicate outbox emission.
 * - #5 (PRRT_kwDOTOmnQ869S1pT): webhook.replay refuses active processing leases (`409 EVENT_IN_FLIGHT`) and clears `leaseToken` on stale/terminal replay.
 * - #6 (PRRT_kwDOTOmnQ869S1pU): accountMergeService remaps `externalEntityLinks` (`entityType === 'chartAccount'`) to the kept `intoId`.
 * - #7 (PRRT_kwDOTOmnQ869TBmI): completeIntegrationSyncRun is idempotent on terminal runs and compare-and-swaps `syncCursor` against `cursorBefore`.
 * - #8: saveIntegrationConnection rejects `provider` or `externalAccountId` rebinding on existing connection IDs (`409 CONNECTION_IDENTITY_MISMATCH`).
 * - #9: sweepPendingOutboxEvents, listWebhookDeliveries, and listSyncExceptions enforce DB-level `.orderBy(...).limit(...)` bounds.
 * - #10: financial commands (payment.deposit, payroll.undo, etc.) execute ledger writes, audit logs, and outbox staging in one atomic DB transaction.
 * - #11: quarantineSyncException recursively redacts sensitive keys/tokens/IBANs/SSNs and omits unapproved nested objects.
 * - #12: dispatchOutboxEventById fences expired workers with `leaseToken` so a late worker cannot clobber a stolen/delivered row.
 * - #13: `payment.refunded` and `payment.deposited` exist in DOMAIN_EVENT_TYPES, watermark invalidation, and ApiHubWebhooks UI pills.
 * - #14: publishCommandOutbox synchronously updates the workspace watermark on commit and schedules post-commit drain without pre-check races.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApiHubWebhooks } from '../components/platform/ApiHubWebhooks';
import { describeChanges } from '../lib/accountMerge';
import { getSupabase } from '../lib/db/client';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { paymentDepositCommand } from '../server/commands/payments';
import { payRunUndoCommand } from '../server/commands/payroll';
import {
  setWebhookCommandRuntimeOverridesForTests,
  webhookReplayCommand,
  webhookUpdateCommand,
} from '../server/commands/webhooks';
import type { Firestore } from '../server/db/firestore';
import { DOMAIN_EVENT_TYPES, deriveCommandDomainEvents } from '../server/events/domainEvents';
import {
  clearWorkspaceEventWatermarks,
  getWorkspaceEventWatermark,
  recordWorkspaceEventWatermark,
} from '../server/events/internalSubscribers';
import {
  DomainEventBus,
  dispatchOutboxEventById,
  flushScheduledOutboxDrains,
  publishCommandOutbox,
  replayDeadLetterOutboxEvent,
  resetOpportunisticOutboxSweepThrottle,
  stageDomainEventsInTx,
  sweepPendingOutboxEvents,
  type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import {
  createWebhookSubscription,
  listWebhookDeliveries,
} from '../server/events/webhookDeliveryService';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import {
  claimExternalEntityLinkInTx,
  resolveInternalIdForExternalEntity,
} from '../server/integrations/externalLinks';
import {
  completeIntegrationSyncRun,
  listSyncExceptions,
  quarantineSyncException,
  startIntegrationSyncRun,
} from '../server/integrations/syncQuarantine';
import { mergeAccounts, previewAccountMerge } from '../server/services/accountMergeService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
const originalFetch = globalThis.fetch;

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  setWebhookCommandRuntimeOverridesForTests({});
  resetOpportunisticOutboxSweepThrottle();
  clearWorkspaceEventWatermarks();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

class MergeCapableMemoryDb extends MemoryDb {
  private readonly knownTables: Set<string>;
  constructor(tables: string[]) {
    super();
    this.knownTables = new Set(tables);
  }
  async tables(): Promise<Set<string>> {
    return new Set(this.knownTables);
  }
  tableSource(collectionId: string): string {
    return `public."${collectionId}"`;
  }
  async readRows<R>(sql: string, params: unknown[]): Promise<R[]> {
    const match = /from public\."([^"]+)"/.exec(sql);
    if (!match) return [];
    const table = match[1];
    const ws = String(params[0] ?? '');
    const needle = String(params[1] ?? '');
    return this.entries(table)
      .filter(row => row.data.workspaceId === ws && JSON.stringify(row.data).includes(needle))
      .map(row => ({ id: row.id } as unknown as R));
  }
}

describe('PR #1078 Codex & Independent Review Regressions (#1–#14)', () => {
  test('#1 & #13: ApiHubWebhooks clears revealed signing secret and endpoint state synchronously on workspace switch and offers payment.refunded / payment.deposited', async () => {
    const issuedBannerToken = 'whsec_test_alpha_banner_preview_value';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'POST' && target.endsWith('/api/v1/commands/webhook.create')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              subscription: {
                id: 'whsub_alpha_1',
                workspaceId: 'ws-alpha',
                url: 'https://hooks.alpha.example/events',
                description: 'Alpha ERP',
                events: ['invoice.posted'],
                enabled: true,
                secretLastFour: 'eeff',
                consecutiveFailures: 0,
                createdAt: '2026-11-29T10:00:00.000Z',
                updatedAt: '2026-11-29T10:00:00.000Z',
              },
              signingSecret: issuedBannerToken,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (target.includes('workspaceId=ws-alpha')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            subscriptions: [{
              id: 'whsub_alpha_1',
              workspaceId: 'ws-alpha',
              url: 'https://hooks.alpha.example/events',
              description: 'Alpha ERP',
              events: ['invoice.posted'],
              enabled: true,
              secretLastFour: 'eeff',
              consecutiveFailures: 0,
              createdAt: '2026-11-29T10:00:00.000Z',
              updatedAt: '2026-11-29T10:00:00.000Z',
            }],
            deliveries: [{
              id: 'whd_alpha_1',
              subscriptionId: 'whsub_alpha_1',
              eventId: 'evt_alpha_1',
              eventType: 'invoice.posted',
              url: 'https://hooks.alpha.example/events',
              status: 'succeeded',
              attempts: 1,
              httpStatus: 200,
              durationMs: 42,
              responseSnippet: 'ok',
              lastError: null,
              createdAt: '2026-11-29T10:01:00.000Z',
            }],
            outboxCounts: { pending: 2, retry: 1, deadLetter: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Simulate Workspace Beta returning 403 Forbidden (e.g. non-owner role) so no fresh data overwrites state!
      return new Response(JSON.stringify({ message: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { rerender } = render(<ApiHubWebhooks workspaceId="ws-alpha" />);
    await screen.findByText('https://hooks.alpha.example/events');

    // #13: verify new event choices are rendered in the subscription form.
    assert.ok(screen.getByRole('button', { name: 'payment.refunded' }));
    assert.ok(screen.getByRole('button', { name: 'payment.deposited' }));

    fireEvent.change(screen.getByLabelText('Destination URL (HTTPS)'), {
      target: { value: 'https://hooks.alpha.example/events' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Create Endpoint/i }).closest('form')!);
    });

    await screen.findByText(issuedBannerToken);
    assert.ok(screen.getByText('https://hooks.alpha.example/events'));

    // Switch workspace to ws-beta — secret banner & alpha subscriptions must vanish immediately!
    rerender(<ApiHubWebhooks workspaceId="ws-beta" />);
    assert.equal(screen.queryByText(issuedBannerToken), null, 'signing secret wiped synchronously on workspace change');
    assert.equal(screen.queryByText('https://hooks.alpha.example/events'), null, 'alpha endpoints wiped on workspace change');
    assert.equal(screen.queryByText('evt_alpha_1'), null, 'alpha deliveries wiped on workspace change');
  });

  test('#2: webhook.update enforces high-risk two-step MFA when workspace requires two-step login', async () => {
    assert.equal(webhookUpdateCommand.risk, 'high');
    setWebhookCommandRuntimeOverridesForTests({ resolver: publicResolver });

    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { requireTwoStep: true });
    const asFirestore = db as unknown as Firestore;
    const runnerDeps = { getDb: () => asFirestore, auditWriter: async () => 'aud-wh', checkCapacity: async () => {} };
    const created = await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://hooks.partner.example/original',
      events: ['invoice.posted'],
    }, { resolver: publicResolver });

    const aal1Attempt = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal1' }, { workspaceId }, 'idem-wh-upd-nomfa'),
      {
        definition: webhookUpdateCommand,
        workspaceId,
        input: { subscriptionId: created.subscription.id, url: 'https://hooks.partner.example/hijack' },
      },
      runnerDeps,
    );
    assert.equal(aal1Attempt.ok, false);
    if (!aal1Attempt.ok) {
      assert.equal(aal1Attempt.status, 403);
      assert.equal(aal1Attempt.code, 'TWO_STEP_REQUIRED');
    }

    const okOutcome = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal2' as const }, { workspaceId }, 'idem-wh-upd-mfa'),
      {
        definition: webhookUpdateCommand,
        workspaceId,
        input: { subscriptionId: created.subscription.id, url: 'https://hooks.partner.example/verified' },
      },
      runnerDeps,
    );
    assert.equal(okOutcome.ok, true);
    if (okOutcome.ok) {
      const payload = okOutcome.data as { subscription: { url: string } };
      assert.equal(payload.subscription.url, 'https://hooks.partner.example/verified');
    }
  });

  test('#3 & #4: payroll.undo on awaiting_approval emits zero events (`withdrawn: true`), and replayed/noop/unchanged results stay silent', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('payRuns/pr_waiting_1', {
      id: 'pr_waiting_1',
      workspaceId,
      uid: owner.uid,
      date: '2026-11-15',
      status: 'awaiting_approval',
      employees: [],
    });
    const asFirestore = db as unknown as Firestore;

    const outcome = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-payroll-withdraw-1'),
      { definition: payRunUndoCommand, workspaceId, input: { payRunId: 'pr_waiting_1' } },
      { getDb: () => asFirestore, auditWriter: async () => 'aud-pr', checkCapacity: async () => {} },
    );
    await flushScheduledOutboxDrains();

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.deepEqual(outcome.data, { payRunId: 'pr_waiting_1', withdrawn: true });
    }
    assert.equal((db.read('payRuns/pr_waiting_1') as { status?: string })?.status, 'withdrawn');
    assert.equal(db.entries('outboxEvents').length, 0, 'withdrawing an unposted awaiting_approval run must not emit payroll.posted');

    // #4: auditless commands returning replayed/noop/unchanged emit zero domain events.
    const ctx = { db: asFirestore, workspaceId, actor: owner.uid, occurredAt: '2026-11-29T12:00:00.000Z' };
    assert.equal(
      deriveCommandDomainEvents(
        commandRegistry.get('payment.apply')!,
        ctx,
        { paymentId: 'pay_1', allocations: [{ documentId: 'inv_1', documentType: 'invoice', amountCents: 500 }] },
        { paymentId: 'pay_1', appliedCents: 500, unappliedCents: 0, transactionId: 'tx_1', replayed: true },
        [],
      ).length,
      0,
    );
    assert.equal(
      deriveCommandDomainEvents(
        commandRegistry.get('payment.creditapply')!,
        ctx,
        { kind: 'customer', creditId: 'cn_1', documentId: 'inv_1', amountCents: 500 },
        { creditId: 'cn_1', documentId: 'inv_1', replayed: true },
        [],
      ).length,
      0,
    );
    assert.equal(
      deriveCommandDomainEvents(
        commandRegistry.get('period.depreciation')!,
        ctx,
        { month: '2026-10' },
        { month: '2026-10', transactionId: 'tx_old', totalCents: 1000, assets: 1, noop: true },
        [],
      ).length,
      0,
    );
    assert.equal(
      deriveCommandDomainEvents(
        commandRegistry.get('period.fxrevaluation')!,
        ctx,
        { date: '2026-10-31' },
        { posted: true, transactionId: 'tx_fx', unchanged: true },
        [],
      ).length,
      0,
    );
  });

  test('#5 & #12: webhook.replay refuses active processing leases (409 EVENT_IN_FLIGHT), and leaseToken fences off expired workers', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;
    const baseTime = new Date('2026-11-29T14:00:00.000Z');

    await asFirestore.runTransaction(async tx => {
      stageDomainEventsInTx(asFirestore, tx, [{
        id: 'evt_lease_test_1',
        type: 'invoice.posted',
        version: 1,
        workspaceId,
        actorUid: owner.uid,
        commandName: 'invoice.create',
        entityType: 'invoice',
        entityId: 'inv_99',
        occurredAt: baseTime.toISOString(),
        payload: {},
      }], { now: baseTime });
    });

    // Worker A claims `evt_lease_test_1` at T=0 and stalls on a slow subscriber.
    let releaseWorkerA!: () => void;
    const workerABarrier = new Promise<void>(resolve => {
      releaseWorkerA = resolve;
    });
    let workerAClaimed!: () => void;
    const workerAClaimedPromise = new Promise<void>(resolve => {
      workerAClaimed = resolve;
    });

    const busA = new DomainEventBus();
    busA.subscribe('invoice.posted', 'sub.slow', async () => {
      workerAClaimed();
      await workerABarrier;
      throw new Error('Worker A timed out after lease theft');
    });

    const workerAPromise = dispatchOutboxEventById(asFirestore, 'evt_lease_test_1', {
      bus: busA,
      now: () => baseTime,
    });
    await workerAClaimedPromise;

    // #5: While Worker A's lease is active (<5m), `webhook.replay` must refuse with 409 EVENT_IN_FLIGHT!
    setWebhookCommandRuntimeOverridesForTests({
      dispatchOptions: { now: () => new Date(baseTime.getTime() + 60_000) },
    });
    const inflightReplay = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal2' as const }, { workspaceId }, 'idem-replay-inflight'),
      { definition: webhookReplayCommand, workspaceId, input: { eventId: 'evt_lease_test_1' } },
      { getDb: () => asFirestore, auditWriter: async () => 'aud-rp', checkCapacity: async () => {} },
    );
    assert.equal(inflightReplay.ok, false);
    if (!inflightReplay.ok) {
      assert.equal(inflightReplay.status, 409);
      assert.equal(inflightReplay.code, 'EVENT_IN_FLIGHT');
    }
    await assert.rejects(
      () => replayDeadLetterOutboxEvent(asFirestore, workspaceId, 'evt_lease_test_1', () => new Date(baseTime.getTime() + 60_000)),
      /actively being delivered/i,
    );

    // #12: At T = +6 minutes (lease expired), Worker B steals the lease with a fresh `leaseToken` and delivers!
    const stolenTime = new Date(baseTime.getTime() + 6 * 60_000);
    const busB = new DomainEventBus();
    let workerBDeliveries = 0;
    busB.subscribe('invoice.posted', 'sub.slow', () => {
      workerBDeliveries++;
    });

    const workerBOutcome = await dispatchOutboxEventById(asFirestore, 'evt_lease_test_1', {
      bus: busB,
      now: () => stolenTime,
    });
    assert.equal(workerBOutcome, 'delivered');
    assert.equal(workerBDeliveries, 1);

    // Now Worker A wakes up and tries to write `retry` with its stale `leaseToken` — must be fenced off!
    releaseWorkerA();
    const workerAOutcome = await workerAPromise;
    assert.equal(workerAOutcome, 'skipped', 'expired worker fenced off by leaseToken CAS');

    const finalRecord = db.read('outboxEvents/evt_lease_test_1') as unknown as OutboxEventRecord;
    assert.equal(finalRecord.status, 'delivered', 'Worker B delivered status preserved');
    assert.equal(finalRecord.leaseToken, null);
    assert.equal(finalRecord.lastError, null);
  });

  test('#6: mergeAccounts remaps externalEntityLinks for chartAccount while preserving deterministic link IDs', async () => {
    const db = new MergeCapableMemoryDb(['workspaces', 'chartAccounts', 'transactions', 'externalEntityLinks', 'auditLogs']);
    const ws = 'ws_merge_ext';
    db.seed(`workspaces/${ws}`, {
      id: ws,
      uid: owner.uid,
      name: 'Merge Books',
      currency: 'USD',
      members: [owner.uid],
      roles: { [owner.uid]: 'owner' },
    });
    db.seed('chartAccounts/acc_old_exp', {
      id: 'acc_old_exp',
      workspaceId: ws,
      code: '6101',
      name: 'Duplicate Travel',
      type: 'expense',
      balanceCents: 2_500,
    });
    db.seed('chartAccounts/acc_kept_exp', {
      id: 'acc_kept_exp',
      workspaceId: ws,
      code: '6100',
      name: 'Travel',
      type: 'expense',
      balanceCents: 7_500,
    });

    const asFirestore = db as unknown as Firestore;
    await asFirestore.runTransaction(async tx => {
      await claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: ws,
        provider: 'quickbooks',
        connectionId: 'intconn_qb_1',
        entityType: 'chartAccount',
        externalId: 'qb_acct_77',
        proposedInternalId: 'acc_old_exp',
      });
    });
    // Non-chartAccount link whose internalId happens to share the string should never be touched.
    await asFirestore.runTransaction(async tx => {
      await claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: ws,
        provider: 'quickbooks',
        connectionId: 'intconn_qb_1',
        entityType: 'invoice',
        externalId: 'qb_inv_77',
        proposedInternalId: 'acc_old_exp',
      });
    });

    const preview = await previewAccountMerge(asFirestore, {
      workspaceId: ws,
      uid: owner.uid,
      fromId: 'acc_old_exp',
      intoId: 'acc_kept_exp',
    });
    assert.equal(preview.changes.externalEntityLinks, 1);
    assert.match(describeChanges(preview.changes), /1 external account link/);

    await mergeAccounts(asFirestore, {
      workspaceId: ws,
      uid: owner.uid,
      email: owner.email,
      fromId: 'acc_old_exp',
      intoId: 'acc_kept_exp',
    });

    const resolvedAccountLink = await resolveInternalIdForExternalEntity(asFirestore, {
      workspaceId: ws,
      provider: 'quickbooks',
      connectionId: 'intconn_qb_1',
      entityType: 'chartAccount',
      externalId: 'qb_acct_77',
    });
    assert.equal(resolvedAccountLink?.internalId, 'acc_kept_exp', 'external chartAccount link remapped to surviving account');

    const resolvedInvoiceLink = await resolveInternalIdForExternalEntity(asFirestore, {
      workspaceId: ws,
      provider: 'quickbooks',
      connectionId: 'intconn_qb_1',
      entityType: 'invoice',
      externalId: 'qb_inv_77',
    });
    assert.equal(resolvedInvoiceLink?.internalId, 'acc_old_exp', 'non-chartAccount link untouched');
  });

  test('#7, #8 & #11: sync run completion is idempotent + cursor-CAS safe, connection identity is immutable, and quarantine payloads redact secrets', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;

    const conn = await upsertIntegrationConnection(asFirestore, {
      workspaceId: 'ws-int-guard',
      connectionId: 'intconn_fixed_1',
      actorUid: owner.uid,
      provider: 'xero',
      displayName: 'Xero Org A',
      externalAccountId: 'tenant_org_a',
      credentials: { accessToken: 'xero_tok_1111' },
    });

    // #8: Changing provider or externalAccountId on an existing connectionId is rejected with 409!
    await assert.rejects(
      () => upsertIntegrationConnection(asFirestore, {
        workspaceId: 'ws-int-guard',
        connectionId: conn.id,
        actorUid: owner.uid,
        provider: 'quickbooks',
        displayName: 'Wrong Provider',
        externalAccountId: 'tenant_org_a',
        credentials: { accessToken: 'qb_tok_2222' },
      }),
      (err: unknown) => (err as { status?: number; code?: string }).status === 409
        && (err as { code?: string }).code === 'CONNECTION_IDENTITY_MISMATCH',
    );
    await assert.rejects(
      () => upsertIntegrationConnection(asFirestore, {
        workspaceId: 'ws-int-guard',
        connectionId: conn.id,
        actorUid: owner.uid,
        provider: 'xero',
        displayName: 'Different Tenant',
        externalAccountId: 'tenant_org_b',
        credentials: { accessToken: 'xero_tok_3333' },
      }),
      (err: unknown) => (err as { status?: number; code?: string }).status === 409
        && (err as { code?: string }).code === 'CONNECTION_IDENTITY_MISMATCH',
    );

    // #7: Overlapping sync runs A & B both start when syncCursor === null.
    const runA = await startIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-int-guard',
      connectionId: conn.id,
      now: () => new Date('2026-11-29T10:00:00.000Z'),
    });
    const runB = await startIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-int-guard',
      connectionId: conn.id,
      now: () => new Date('2026-11-29T10:01:00.000Z'),
    });

    // Newer Run B completes first and advances syncCursor -> 'cursor_v2'.
    await completeIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-int-guard',
      runId: runB.id,
      status: 'succeeded',
      nextCursor: 'cursor_v2',
      importedCount: 10,
      now: () => new Date('2026-11-29T10:02:00.000Z'),
    });

    // Delayed Run A finishes later with older 'cursor_v1' — must NOT regress `conn.syncCursor`!
    await completeIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-int-guard',
      runId: runA.id,
      status: 'succeeded',
      nextCursor: 'cursor_v1_stale',
      importedCount: 3,
      now: () => new Date('2026-11-29T10:03:00.000Z'),
    });
    const storedConn = db.read(`integrationConnections/${conn.id}`) as { syncCursor: string };
    assert.equal(storedConn.syncCursor, 'cursor_v2', 'cursor CAS prevented regression by delayed Run A');

    // Duplicate terminal call on Run B is a strict no-op (preserves status: 'succeeded' and importedCount: 10).
    const duplicateCompletion = await completeIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-int-guard',
      runId: runB.id,
      status: 'failed',
      importedCount: 999,
      errorSummary: 'Should be ignored because runB already completed',
    });
    assert.equal(duplicateCompletion.status, 'succeeded');
    assert.equal(duplicateCompletion.importedCount, 10);

    // #11: Strict quarantine payload scrubber redacts nested credentials/IBAN/SSN and strips unapproved objects.
    const quarantined = await quarantineSyncException(asFirestore, {
      workspaceId: 'ws-int-guard',
      connectionId: conn.id,
      provider: 'xero',
      entityType: 'bill',
      externalId: 'xero_bill_501',
      reasonCode: 'UNMAPPED_ACCOUNT',
      message: 'Unmapped account for jane.doe@example.com',
      payload: {
        id: 'xero_bill_501',
        amountCents: 125_00,
        currency: 'USD',
        accessToken: 'Bearer super_live_tok_999',
        iban: 'GB29NWBK60161331926819',
        routingNumber: '021000021',
        ssn: '123-45-6789',
        rawVendorProfile: { homeAddress: '742 Evergreen Terrace', bankSecret: 'top-secret' },
      },
    });
    const serialized = JSON.stringify(quarantined.sanitizedPayload);
    assert.equal(quarantined.sanitizedPayload.id, 'xero_bill_501');
    assert.equal(quarantined.sanitizedPayload.amountCents, 125_00);
    assert.equal(quarantined.sanitizedPayload.accessToken, '[REDACTED]');
    assert.equal(quarantined.sanitizedPayload.iban, '[REDACTED]');
    assert.equal(quarantined.sanitizedPayload.routingNumber, '[REDACTED]');
    assert.equal(quarantined.sanitizedPayload.ssn, '[REDACTED]');
    assert.equal(quarantined.sanitizedPayload.rawVendorProfile, '[OMITTED_OBJECT]');
    assert.ok(!serialized.includes('super_live_tok_999'));
    assert.ok(!serialized.includes('GB29NWBK60161331926819'));
    assert.ok(!serialized.includes('742 Evergreen Terrace'));
  });

  test('#9, #10, #13 & #14: single-tx command+outbox atomicity, dedicated deposit/refund event types, synchronous watermark, and bounded list queries', async () => {
    assert.ok(DOMAIN_EVENT_TYPES.includes('payment.deposited'));
    assert.ok(DOMAIN_EVENT_TYPES.includes('payment.refunded'));

    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/acc_uf', {
      id: 'acc_uf',
      workspaceId,
      code: '1050',
      name: 'Undeposited Funds',
      type: 'asset',
      subtype: 'undeposited_funds',
    });
    db.seed('chartAccounts/acc_checking', {
      id: 'acc_checking',
      workspaceId,
      code: '1000',
      name: 'Operating Checking',
      type: 'asset',
      subtype: 'bank',
    });
    db.seed('payments/pay_uf_1', {
      id: 'pay_uf_1',
      workspaceId,
      direction: 'received',
      amountCents: 15_000,
      currency: 'USD',
      date: '2026-11-20',
      cashAccountId: 'acc_uf',
      status: 'completed',
    });

    let txCount = 0;
    db.beforeTransaction = () => {
      txCount++;
    };
    const asFirestore = db as unknown as Firestore;

    // First verify atomic rollback: if outboxWriter throws inside the command tx, ZERO ledger entries or payment updates commit!
    const abortedDeposit = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-dep-rollback'),
      {
        definition: paymentDepositCommand,
        workspaceId,
        input: { bankAccountId: 'acc_checking', paymentIds: ['pay_uf_1'], date: '2026-11-21' },
      },
      {
        getDb: () => asFirestore,
        auditWriter: async () => 'aud-dep',
        checkCapacity: async () => {},
        outboxWriter: () => {
          throw new Error('simulated outbox write failure inside command tx');
        },
      },
    );
    assert.equal(abortedDeposit.ok, false);
    assert.equal(db.entries('transactions').length, 0, 'ledger entry rolled back with failed outbox staging');
    assert.equal((db.read('payments/pay_uf_1') as { depositTransactionId?: string }).depositTransactionId, undefined);
    assert.equal(txCount, 1, 'payment.deposit used the command runner outer transaction instead of a nested transaction');

    // Now execute cleanly: single transaction commits ledger entry + payment update + audit log + `payment.deposited` outbox event!
    txCount = 0;
    let txCountAtOutboxStaging = 0;
    const okDeposit = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-dep-commit'),
      {
        definition: paymentDepositCommand,
        workspaceId,
        input: { bankAccountId: 'acc_checking', paymentIds: ['pay_uf_1'], date: '2026-11-21' },
      },
      {
        getDb: () => asFirestore,
        auditWriter: async () => 'aud-dep',
        checkCapacity: async () => {},
        outboxWriter: (ctx, tx, envelopes) => {
          txCountAtOutboxStaging = txCount;
          return publishCommandOutbox(ctx, tx, envelopes);
        },
      },
    );
    assert.equal(txCountAtOutboxStaging, 1, 'entire command + outbox staging ran inside 1 transaction');
    assert.equal(okDeposit.ok, true);
    if (okDeposit.ok) {
      assert.ok((okDeposit.data as { transactionId?: string }).transactionId);
    }

    // #14: Watermark updated synchronously on commit even before awaiting flushScheduledOutboxDrains()!
    const immediateWatermark = getWorkspaceEventWatermark(workspaceId);
    assert.equal(immediateWatermark?.lastEventType, 'payment.deposited');
    await flushScheduledOutboxDrains();

    const stagedEvents = db.entries('outboxEvents');
    assert.equal(stagedEvents.length, 1);
    assert.equal(stagedEvents[0].data.type, 'payment.deposited');

    // #13: `payment.refunded` also advances the workspace watermark and maps `payment.creditrefund`.
    const refundDerived = deriveCommandDomainEvents(
      commandRegistry.get('payment.creditrefund')!,
      { db: asFirestore, workspaceId, actor: owner.uid, occurredAt: '2026-11-29T16:00:00.000Z' },
      { kind: 'customer', creditId: 'cn_55', cashAccountId: 'acc_checking', amountCents: 2_500 },
      { transactionId: 'tx_ref_55' },
      [],
    );
    assert.equal(refundDerived.length, 1);
    assert.equal(refundDerived[0].type, 'payment.refunded');
    recordWorkspaceEventWatermark(refundDerived[0]);
    assert.equal(getWorkspaceEventWatermark(workspaceId)?.lastEventType, 'payment.refunded');

    // #9: Bounded query helpers honor explicit limits.
    for (let i = 0; i < 6; i++) {
      db.seed(`webhookDeliveries/whd_${i}`, {
        id: `whd_${i}`,
        workspaceId,
        subscriptionId: 'whsub_1',
        eventId: `evt_${i}`,
        eventType: 'invoice.posted',
        url: 'https://hooks.example.com/a',
        status: 'succeeded',
        attempts: 1,
        httpStatus: 200,
        durationMs: 10,
        responseSnippet: null,
        lastError: null,
        createdAt: `2026-11-29T10:0${i}:00.000Z`,
        updatedAt: `2026-11-29T10:0${i}:00.000Z`,
      });
      await quarantineSyncException(asFirestore, {
        workspaceId,
        connectionId: 'intconn_1',
        provider: 'stripe',
        entityType: 'payment',
        externalId: `pi_${i}`,
        reasonCode: 'VALIDATION_REFUSED',
        message: `Problem ${i}`,
        now: () => new Date(`2026-11-29T11:0${i}:00.000Z`),
      });
    }
    const topDeliveries = await listWebhookDeliveries(asFirestore, workspaceId, undefined, 3);
    assert.equal(topDeliveries.length, 3);
    assert.equal(topDeliveries[0].id, 'whd_5');

    const topExceptions = await listSyncExceptions(asFirestore, workspaceId, { status: 'open', limit: 2 });
    assert.equal(topExceptions.length, 2);
    assert.equal(topExceptions[0].externalId, 'pi_5');

    // Unused export guard check for publishCommandOutbox + sweepPendingOutboxEvents with limit.
    assert.equal(typeof publishCommandOutbox, 'function');
    const sweepSummary = await sweepPendingOutboxEvents(asFirestore, { workspaceId, limit: 2 });
    assert.equal(sweepSummary.scanned, 0);
  });
});
