/**
 * Regression suite for PR #1078 Codex & independent architectural review findings (#1–#14):
 * Covers workspace-switch secret wiping (#1), webhook.update MFA (#2), payroll.undo withdrawal (#3),
 * replayed/noop/unchanged event suppression (#4), active lease replay refusal (#5) & leaseToken worker
 * fencing (#12), account merge externalEntityLinks remapping (#6), sync run idempotency + cursor CAS (#7),
 * connection identity immutability (#8), bounded queries (#9), single-tx command+outbox atomicity (#10),
 * recursive quarantine payload scrubbing (#11), dedicated refund/deposit events (#13), and synchronous watermark (#14).
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApiHubWebhooks } from '../components/platform/ApiHubWebhooks';
import { describeChanges } from '../lib/accountMerge';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { paymentDepositCommand } from '../server/commands/payments';
import { payRunUndoCommand } from '../areas/payroll/commands/payroll';
import { setWebhookCommandRuntimeOverridesForTests, webhookReplayCommand, webhookUpdateCommand } from '../server/commands/webhooks';
import type { Firestore } from '../server/db/firestore';
import { DOMAIN_EVENT_TYPES, deriveCommandDomainEvents } from '../server/events/domainEvents';
import { clearWorkspaceEventWatermarks, getWorkspaceEventWatermark, recordWorkspaceEventWatermark } from '../server/events/internalSubscribers';
import {
  DomainEventBus, dispatchOutboxEventById, flushScheduledOutboxDrains, publishCommandOutbox,
  replayDeadLetterOutboxEvent, resetOpportunisticOutboxSweepThrottle, stageDomainEventsInTx,
  sweepPendingOutboxEvents, type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import { createWebhookSubscription, listWebhookDeliveries } from '../server/events/webhookDeliveryService';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import { claimExternalEntityLinkInTx, resolveInternalIdForExternalEntity } from '../server/integrations/externalLinks';
import { completeIntegrationSyncRun, listSyncExceptions, quarantineSyncException, startIntegrationSyncRun } from '../server/integrations/syncQuarantine';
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
  constructor(tables: string[]) { super(); this.knownTables = new Set(tables); }
  async tables(): Promise<Set<string>> { return new Set(this.knownTables); }
  tableSource(collectionId: string): string { return `public."${collectionId}"`; }
  async readRows<R>(sql: string, params: unknown[]): Promise<R[]> {
    const match = /from public\."([^"]+)"/.exec(sql);
    if (!match) return [];
    const [ws, needle] = [String(params[0] ?? ''), String(params[1] ?? '')];
    return this.entries(match[1])
      .filter(row => row.data.workspaceId === ws && JSON.stringify(row.data).includes(needle))
      .map(row => ({ id: row.id } as unknown as R));
  }
}

describe('PR #1078 Codex & Independent Review Regressions (#1–#14)', () => {
  test('#1 & #13: ApiHubWebhooks clears revealed signing secret and endpoint state synchronously on workspace switch and offers payment.refunded / payment.deposited', async () => {
    const issuedBannerToken = 'whsec_test_alpha_banner_preview_value';
    const alphaSubscription = {
      id: 'whsub_alpha_1', workspaceId: 'ws-alpha', url: 'https://hooks.alpha.example/events',
      description: 'Alpha ERP', events: ['invoice.posted'], enabled: true, secretLastFour: 'eeff',
      consecutiveFailures: 0, createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z',
    };
    const jsonResp = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if ((init?.method || 'GET').toUpperCase() === 'POST' && target.endsWith('/api/v1/commands/webhook.create')) {
        return jsonResp({ ok: true, data: { subscription: alphaSubscription, signingSecret: issuedBannerToken } });
      }
      if (target.includes('workspaceId=ws-alpha')) {
        return jsonResp({
          status: 'success',
          subscriptions: [alphaSubscription],
          deliveries: [{
            id: 'whd_alpha_1', subscriptionId: 'whsub_alpha_1', eventId: 'evt_alpha_1', eventType: 'invoice.posted',
            url: alphaSubscription.url, status: 'succeeded', attempts: 1, httpStatus: 200, durationMs: 42,
            responseSnippet: 'ok', lastError: null, createdAt: '2026-11-29T10:01:00.000Z',
          }],
          outboxCounts: { pending: 2, retry: 1, deadLetter: 3 },
        });
      }
      return jsonResp({ message: 'Forbidden' }, 403);
    }) as typeof fetch;

    const { rerender } = render(<ApiHubWebhooks workspaceId="ws-alpha" />);
    await screen.findByText(alphaSubscription.url);

    assert.ok(screen.getByRole('button', { name: 'payment.refunded' }));
    assert.ok(screen.getByRole('button', { name: 'payment.deposited' }));

    fireEvent.change(screen.getByLabelText('Destination URL (HTTPS)'), { target: { value: alphaSubscription.url } });
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: /Create Endpoint/i }).closest('form')!); });
    await screen.findByText(issuedBannerToken);

    rerender(<ApiHubWebhooks workspaceId="ws-beta" />);
    assert.equal(screen.queryByText(issuedBannerToken), null, 'signing secret wiped synchronously on workspace change');
    assert.equal(screen.queryByText(alphaSubscription.url), null, 'alpha endpoints wiped on workspace change');
    assert.equal(screen.queryByText('evt_alpha_1'), null, 'alpha deliveries wiped on workspace change');
  });

  test('#2: webhook.update enforces high-risk two-step MFA when workspace requires two-step login', async () => {
    assert.equal(webhookUpdateCommand.risk, 'high');
    setWebhookCommandRuntimeOverridesForTests({ resolver: publicResolver });

    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { requireTwoStep: true });
    const asFirestore = db as unknown as Firestore;
    const runnerDeps = { getDb: () => asFirestore, auditWriter: async () => 'aud-wh', checkCapacity: async () => {} };
    const created = await createWebhookSubscription(
      asFirestore,
      { workspaceId, actorUid: owner.uid, url: 'https://hooks.partner.example/original', events: ['invoice.posted'] },
      { resolver: publicResolver },
    );

    const unverified = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal1' }, { workspaceId }, 'idem-wh-upd-1'),
      { definition: webhookUpdateCommand, workspaceId, input: { subscriptionId: created.subscription.id, url: 'https://hooks.partner.example/hijack' } },
      runnerDeps,
    );
    assert.equal(unverified.ok, false);
    if (!unverified.ok) {
      assert.equal(unverified.status, 403);
      assert.equal(unverified.code, 'TWO_STEP_REQUIRED');
    }

    const verified = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal2' as const }, { workspaceId }, 'idem-wh-upd-2'),
      { definition: webhookUpdateCommand, workspaceId, input: { subscriptionId: created.subscription.id, url: 'https://hooks.partner.example/verified' } },
      runnerDeps,
    );
    assert.equal(verified.ok, true);
    if (verified.ok) assert.equal((verified.data as { subscription: { url: string } }).subscription.url, 'https://hooks.partner.example/verified');
  });

  test('#3 & #4: payroll.undo on awaiting_approval emits zero events (`withdrawn: true`), and replayed/noop/unchanged results stay silent', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('payRuns/pr_waiting_1', { id: 'pr_waiting_1', workspaceId, uid: owner.uid, date: '2026-11-15', status: 'awaiting_approval', employees: [] });
    const asFirestore = db as unknown as Firestore;

    const outcome = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-payroll-withdraw-1'),
      { definition: payRunUndoCommand, workspaceId, input: { payRunId: 'pr_waiting_1' } },
      { getDb: () => asFirestore, auditWriter: async () => 'aud-pr', checkCapacity: async () => {} },
    );
    await flushScheduledOutboxDrains();

    assert.equal(outcome.ok, true);
    if (outcome.ok) assert.deepEqual(outcome.data, { payRunId: 'pr_waiting_1', withdrawn: true, date: '2026-11-15' });
    assert.equal((db.read('payRuns/pr_waiting_1') as { status?: string })?.status, 'withdrawn');
    assert.equal(db.entries('outboxEvents').length, 0);

    const ctx = { db: asFirestore, workspaceId, actor: owner.uid, occurredAt: '2026-11-29T12:00:00.000Z' };
    const silentCases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['payment.apply', { paymentId: 'pay_1', allocations: [{ documentId: 'inv_1', documentType: 'invoice', amountCents: 500 }] }, { paymentId: 'pay_1', appliedCents: 500, unappliedCents: 0, transactionId: 'tx_1', replayed: true }],
      ['payment.creditapply', { kind: 'customer', creditId: 'cn_1', documentId: 'inv_1', amountCents: 500 }, { creditId: 'cn_1', documentId: 'inv_1', replayed: true }],
      ['period.depreciation', { month: '2026-10' }, { month: '2026-10', transactionId: 'tx_old', totalCents: 1000, assets: 1, noop: true }],
      ['period.fxrevaluation', { date: '2026-10-31' }, { posted: true, transactionId: 'tx_fx', unchanged: true }],
    ];
    for (const [cmdName, input, result] of silentCases) {
      assert.equal(deriveCommandDomainEvents(commandRegistry.get(cmdName)!, ctx, input, result, []).length, 0, `${cmdName} silent on replay/noop`);
    }
  });

  test('#5 & #12: webhook.replay refuses active processing leases (409 EVENT_IN_FLIGHT), and leaseToken fences off expired workers', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;
    const baseTime = new Date('2026-11-29T14:00:00.000Z');

    await asFirestore.runTransaction(async tx => {
      stageDomainEventsInTx(asFirestore, tx, [{
        id: 'evt_lease_test_1', type: 'invoice.posted', version: 1, workspaceId, actorUid: owner.uid,
        commandName: 'invoice.create', entityType: 'invoice', entityId: 'inv_99', occurredAt: baseTime.toISOString(), payload: {},
      }], { now: baseTime });
    });

    let releaseWorkerA!: () => void;
    const workerABarrier = new Promise<void>(resolve => { releaseWorkerA = resolve; });
    let workerAClaimed!: () => void;
    const workerAClaimedPromise = new Promise<void>(resolve => { workerAClaimed = resolve; });

    const busA = new DomainEventBus();
    busA.subscribe('invoice.posted', 'sub.slow', async () => {
      workerAClaimed();
      await workerABarrier;
      throw new Error('Worker A timed out after lease theft');
    });

    const workerAPromise = dispatchOutboxEventById(asFirestore, 'evt_lease_test_1', { bus: busA, now: () => baseTime });
    await workerAClaimedPromise;

    setWebhookCommandRuntimeOverridesForTests({ dispatchOptions: { now: () => new Date(baseTime.getTime() + 60_000) } });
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

    const busB = new DomainEventBus();
    let workerBDeliveries = 0;
    busB.subscribe('invoice.posted', 'sub.slow', () => { workerBDeliveries++; });
    const workerBOutcome = await dispatchOutboxEventById(asFirestore, 'evt_lease_test_1', {
      bus: busB,
      now: () => new Date(baseTime.getTime() + 6 * 60_000),
    });
    assert.equal(workerBOutcome, 'delivered');
    assert.equal(workerBDeliveries, 1);

    releaseWorkerA();
    assert.equal(await workerAPromise, 'skipped', 'expired worker fenced off by leaseToken CAS');

    const finalRecord = db.read('outboxEvents/evt_lease_test_1') as unknown as OutboxEventRecord;
    assert.equal(finalRecord.status, 'delivered');
    assert.equal(finalRecord.leaseToken, null);
    assert.equal(finalRecord.lastError, null);
  });

  test('#6: mergeAccounts remaps externalEntityLinks for chartAccount while preserving deterministic link IDs', async () => {
    const db = new MergeCapableMemoryDb(['workspaces', 'chartAccounts', 'transactions', 'externalEntityLinks', 'auditLogs']);
    const ws = 'ws_merge_ext';
    db.seed(`workspaces/${ws}`, { id: ws, uid: owner.uid, name: 'Merge Books', currency: 'USD', members: [owner.uid], roles: { [owner.uid]: 'owner' } });
    db.seed('chartAccounts/acc_old_exp', { id: 'acc_old_exp', workspaceId: ws, code: '6101', name: 'Duplicate Travel', type: 'expense', balanceCents: 2_500 });
    db.seed('chartAccounts/acc_kept_exp', { id: 'acc_kept_exp', workspaceId: ws, code: '6100', name: 'Travel', type: 'expense', balanceCents: 7_500 });

    const asFirestore = db as unknown as Firestore;
    for (const [entityType, externalId] of [['chartAccount', 'qb_acct_77'], ['invoice', 'qb_inv_77']] as const) {
      await asFirestore.runTransaction(tx => claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: ws, provider: 'quickbooks', connectionId: 'intconn_qb_1', entityType, externalId, proposedInternalId: 'acc_old_exp',
      }));
    }

    const preview = await previewAccountMerge(asFirestore, { workspaceId: ws, uid: owner.uid, fromId: 'acc_old_exp', intoId: 'acc_kept_exp' });
    assert.equal(preview.changes.externalEntityLinks, 1);
    assert.match(describeChanges(preview.changes), /1 external account link/);

    await mergeAccounts(asFirestore, { workspaceId: ws, uid: owner.uid, email: owner.email, fromId: 'acc_old_exp', intoId: 'acc_kept_exp' });

    const accountLink = await resolveInternalIdForExternalEntity(asFirestore, { workspaceId: ws, provider: 'quickbooks', connectionId: 'intconn_qb_1', entityType: 'chartAccount', externalId: 'qb_acct_77' });
    assert.equal(accountLink?.internalId, 'acc_kept_exp');
    const invoiceLink = await resolveInternalIdForExternalEntity(asFirestore, { workspaceId: ws, provider: 'quickbooks', connectionId: 'intconn_qb_1', entityType: 'invoice', externalId: 'qb_inv_77' });
    assert.equal(invoiceLink?.internalId, 'acc_old_exp');
  });

  test('#7, #8 & #11: sync run completion is idempotent + cursor-CAS safe, connection identity is immutable, and quarantine payloads redact secrets', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;
    const conn = await upsertIntegrationConnection(asFirestore, {
      workspaceId: 'ws-int-guard', connectionId: 'intconn_fixed_1', actorUid: owner.uid,
      provider: 'xero', displayName: 'Xero Org A', externalAccountId: 'tenant_org_a', credentials: { accessToken: 'xero_tok_1111' },
    });

    for (const [provider, externalAccountId] of [['quickbooks', 'tenant_org_a'], ['xero', 'tenant_org_b']] as const) {
      await assert.rejects(
        () => upsertIntegrationConnection(asFirestore, {
          workspaceId: 'ws-int-guard', connectionId: conn.id, actorUid: owner.uid,
          provider, displayName: 'Rebind Attempt', externalAccountId, credentials: { accessToken: 'tok_rebind' },
        }),
        (err: unknown) => (err as { status?: number; code?: string }).status === 409 && (err as { code?: string }).code === 'CONNECTION_IDENTITY_MISMATCH',
      );
    }

    const runA = await startIntegrationSyncRun(asFirestore, { workspaceId: 'ws-int-guard', connectionId: conn.id, now: () => new Date('2026-11-29T10:00:00.000Z') });
    const runB = await startIntegrationSyncRun(asFirestore, { workspaceId: 'ws-int-guard', connectionId: conn.id, now: () => new Date('2026-11-29T10:01:00.000Z') });
    await completeIntegrationSyncRun(asFirestore, { workspaceId: 'ws-int-guard', runId: runB.id, status: 'succeeded', nextCursor: 'cursor_v2', importedCount: 10, now: () => new Date('2026-11-29T10:02:00.000Z') });
    await completeIntegrationSyncRun(asFirestore, { workspaceId: 'ws-int-guard', runId: runA.id, status: 'succeeded', nextCursor: 'cursor_v1_stale', importedCount: 3, now: () => new Date('2026-11-29T10:03:00.000Z') });
    assert.equal((db.read(`integrationConnections/${conn.id}`) as { syncCursor: string }).syncCursor, 'cursor_v2');

    const duplicateCompletion = await completeIntegrationSyncRun(asFirestore, { workspaceId: 'ws-int-guard', runId: runB.id, status: 'failed', importedCount: 999, errorSummary: 'Ignored' });
    assert.equal(duplicateCompletion.status, 'succeeded');
    assert.equal(duplicateCompletion.importedCount, 10);

    const quarantined = await quarantineSyncException(asFirestore, {
      workspaceId: 'ws-int-guard', connectionId: conn.id, provider: 'xero', entityType: 'bill', externalId: 'xero_bill_501',
      reasonCode: 'UNMAPPED_ACCOUNT', message: 'Unmapped account for jane.doe@example.com',
      payload: {
        id: 'xero_bill_501', amountCents: 125_00, currency: 'USD', accessToken: 'Bearer super_live_tok_999',
        iban: 'GB29NWBK60161331926819', routingNumber: '021000021', ssn: '123-45-6789',
        rawVendorProfile: { homeAddress: '742 Evergreen Terrace', bankSecret: 'top-secret' },
      },
    });
    const serialized = JSON.stringify(quarantined.sanitizedPayload);
    assert.equal(quarantined.sanitizedPayload.id, 'xero_bill_501');
    assert.equal(quarantined.sanitizedPayload.amountCents, 125_00);
    for (const key of ['accessToken', 'iban', 'routingNumber', 'ssn']) assert.equal(quarantined.sanitizedPayload[key], '[REDACTED]');
    assert.equal(quarantined.sanitizedPayload.rawVendorProfile, '[OMITTED_OBJECT]');
    assert.ok(!serialized.includes('super_live_tok_999') && !serialized.includes('GB29NWBK60161331926819') && !serialized.includes('742 Evergreen Terrace'));
  });

  test('#9, #10, #13 & #14: single-tx command+outbox atomicity, dedicated deposit/refund event types, synchronous watermark, and bounded list queries', async () => {
    assert.ok(DOMAIN_EVENT_TYPES.includes('payment.deposited') && DOMAIN_EVENT_TYPES.includes('payment.refunded'));

    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/acc_uf', { id: 'acc_uf', workspaceId, code: '1050', name: 'Undeposited Funds', type: 'asset', subtype: 'undeposited_funds' });
    db.seed('chartAccounts/acc_checking', { id: 'acc_checking', workspaceId, code: '1000', name: 'Operating Checking', type: 'asset', subtype: 'bank' });
    db.seed('payments/pay_uf_1', { id: 'pay_uf_1', workspaceId, direction: 'received', amountCents: 15_000, currency: 'USD', date: '2026-11-20', cashAccountId: 'acc_uf', status: 'completed' });

    let txCount = 0;
    db.beforeTransaction = () => { txCount++; };
    const asFirestore = db as unknown as Firestore;

    const abortedDeposit = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-dep-rollback'),
      { definition: paymentDepositCommand, workspaceId, input: { bankAccountId: 'acc_checking', paymentIds: ['pay_uf_1'], date: '2026-11-21' } },
      { getDb: () => asFirestore, auditWriter: async () => 'aud-dep', checkCapacity: async () => {}, outboxWriter: () => { throw new Error('simulated outbox failure'); } },
    );
    assert.equal(abortedDeposit.ok, false);
    assert.equal(db.entries('transactions').length, 0);
    assert.equal((db.read('payments/pay_uf_1') as { depositTransactionId?: string }).depositTransactionId, undefined);
    assert.equal(txCount, 1);

    txCount = 0;
    let txCountAtOutboxStaging = 0;
    const okDeposit = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'idem-dep-commit'),
      { definition: paymentDepositCommand, workspaceId, input: { bankAccountId: 'acc_checking', paymentIds: ['pay_uf_1'], date: '2026-11-21' } },
      {
        getDb: () => asFirestore, auditWriter: async () => 'aud-dep', checkCapacity: async () => {},
        outboxWriter: (ctx, tx, envelopes) => { txCountAtOutboxStaging = txCount; return publishCommandOutbox(ctx, tx, envelopes); },
      },
    );
    assert.equal(txCountAtOutboxStaging, 1);
    assert.equal(okDeposit.ok, true);
    assert.equal(getWorkspaceEventWatermark(workspaceId)?.lastEventType, 'payment.deposited');
    await flushScheduledOutboxDrains();

    const stagedEvents = db.entries('outboxEvents');
    assert.equal(stagedEvents.length, 1);
    assert.equal(stagedEvents[0].data.type, 'payment.deposited');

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

    for (let i = 0; i < 6; i++) {
      db.seed(`webhookDeliveries/whd_${i}`, {
        id: `whd_${i}`, workspaceId, subscriptionId: 'whsub_1', eventId: `evt_${i}`, eventType: 'invoice.posted',
        url: 'https://hooks.example.com/a', status: 'succeeded', attempts: 1, httpStatus: 200, durationMs: 10,
        responseSnippet: null, lastError: null, createdAt: `2026-11-29T10:0${i}:00.000Z`, updatedAt: `2026-11-29T10:0${i}:00.000Z`,
      });
      await quarantineSyncException(asFirestore, {
        workspaceId, connectionId: 'intconn_1', provider: 'stripe', entityType: 'payment',
        externalId: `pi_${i}`, reasonCode: 'VALIDATION_REFUSED', message: `Problem ${i}`,
        now: () => new Date(`2026-11-29T11:0${i}:00.000Z`),
      });
    }
    const topDeliveries = await listWebhookDeliveries(asFirestore, workspaceId, undefined, 3);
    assert.equal(topDeliveries.length, 3);
    assert.equal(topDeliveries[0].id, 'whd_5');

    const topExceptions = await listSyncExceptions(asFirestore, workspaceId, { status: 'open', limit: 2 });
    assert.equal(topExceptions.length, 2);
    assert.equal(topExceptions[0].externalId, 'pi_5');
    assert.equal((await sweepPendingOutboxEvents(asFirestore, { workspaceId, limit: 2 })).scanned, 0);
  });

  test('#15: ApiHubWebhooks tracks pending endpoint actions independently and rejects duplicate activations', async () => {
    const origFetch = globalThis.fetch;
    const supabase = getSupabase();
    const origGetSession = supabase.auth.getSession;
    supabase.auth.getSession = (async () => ({ data: { session: { access_token: 'tok-owner' } }, error: null })) as unknown as typeof supabase.auth.getSession;

    let resolvePingA!: () => void;
    let resolvePingB!: () => void;
    const barrierA = new Promise<void>(r => { resolvePingA = r; });
    const barrierB = new Promise<void>(r => { resolvePingB = r; });
    const pingIds: string[] = [];

    const subs = [
      {
        id: 'whsub_a', workspaceId: 'ws-conc', url: 'https://hooks.example.com/a', description: 'Endpoint A',
        events: ['invoice.posted'], enabled: true, secretLastFour: '1111', consecutiveFailures: 0,
        createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z',
      },
      {
        id: 'whsub_b', workspaceId: 'ws-conc', url: 'https://hooks.example.com/b', description: 'Endpoint B',
        events: ['bill.posted'], enabled: true, secretLastFour: '2222', consecutiveFailures: 0,
        createdAt: '2026-11-29T10:01:00.000Z', updatedAt: '2026-11-29T10:01:00.000Z',
      },
    ];
    const jsonResp = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input.toString();
      if (target.startsWith('/api/v1/webhooks')) {
        return jsonResp({ subscriptions: subs, deliveries: [], outboxCounts: { pending: 0, retry: 0, deadLetter: 0 } });
      }
      if (target.endsWith('/api/v1/commands/webhook.test')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { input?: { id?: string } };
        const id = parsed.input?.id ?? '';
        pingIds.push(id);
        if (id === 'whsub_a') await barrierA;
        if (id === 'whsub_b') await barrierB;
        return jsonResp({ ok: true, data: { subscriptionId: id, ping: { delivered: true, httpStatus: 200, durationMs: 12, error: null } } });
      }
      return jsonResp({ ok: true, data: {} });
    }) as typeof fetch;

    try {
      render(<ApiHubWebhooks workspaceId="ws-conc" />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const testButtons = screen.getAllByRole('button', { name: /Test Ping/i });
      assert.equal(testButtons.length, 2);

      // Click A, then B, then attempt A again while both are still pending
      await act(async () => {
        fireEvent.click(testButtons[0]);
        fireEvent.click(testButtons[1]);
        fireEvent.click(testButtons[0]);
      });

      assert.deepEqual(pingIds, ['whsub_a', 'whsub_b'], 'duplicate activation on A rejected while A and B are concurrently pending');
      assert.equal((testButtons[0] as HTMLButtonElement).disabled, true, 'A remains disabled after B starts');
      assert.equal((testButtons[1] as HTMLButtonElement).disabled, true, 'B is disabled while pending');

      // Completing B re-enables only B while A stays disabled until A settles
      await act(async () => { resolvePingB(); await Promise.resolve(); });
      assert.equal((testButtons[0] as HTMLButtonElement).disabled, true, 'A still disabled after B finishes');
      assert.equal((testButtons[1] as HTMLButtonElement).disabled, false, 'B re-enabled once B finishes');

      await act(async () => { resolvePingA(); await Promise.resolve(); });
      assert.equal((testButtons[0] as HTMLButtonElement).disabled, false, 'A re-enabled once A finishes');
    } finally {
      globalThis.fetch = origFetch;
      supabase.auth.getSession = origGetSession;
    }
  });

  test('#16: ApiHubWebhooks edits URL and description in place via InlineEdit, retains failed drafts, and renders plain text for viewers', async () => {
    const origFetch = globalThis.fetch;
    const supabase = getSupabase();
    const origGetSession = supabase.auth.getSession;
    const prevAuthState = useAuthStore.getState();
    supabase.auth.getSession = (async () => ({ data: { session: { access_token: 'tok-owner' } }, error: null })) as unknown as typeof supabase.auth.getSession;

    let currentSub = {
      id: 'whsub_edit_1', workspaceId: 'ws-edit', url: 'https://hooks.example.com/v1', description: 'Initial bridge',
      events: ['invoice.posted'], enabled: true, secretLastFour: 'abcd', consecutiveFailures: 0,
      createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z',
    };
    const updates: Array<Record<string, unknown>> = [];
    let failNextUpdate = false;
    const jsonResp = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input.toString();
      if (target.startsWith('/api/v1/webhooks')) {
        return jsonResp({ subscriptions: [currentSub], deliveries: [], outboxCounts: { pending: 0, retry: 0, deadLetter: 0 } });
      }
      if (target.endsWith('/api/v1/commands/webhook.update')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { input: Record<string, unknown> };
        updates.push(parsed.input);
        if (failNextUpdate) {
          failNextUpdate = false;
          return jsonResp({ ok: false, error: 'Destination refused by SSRF check', code: 'UNSAFE_WEBHOOK_TARGET' }, 422);
        }
        currentSub = {
          ...currentSub,
          ...(typeof parsed.input.url === 'string' ? { url: parsed.input.url } : {}),
          ...(typeof parsed.input.description === 'string' ? { description: parsed.input.description } : {}),
        };
        return jsonResp({ ok: true, data: { subscription: currentSub } });
      }
      return jsonResp({ ok: true, data: {} });
    }) as typeof fetch;

    try {
      useAuthStore.setState({
        user: { uid: 'u-owner', email: 'owner@example.com' } as never,
        workspaces: [{ id: 'ws-edit', uid: 'u-owner', name: 'Books', currency: 'USD', members: ['u-owner'], roles: { 'u-owner': 'owner' } }] as never,
        currentWorkspaceId: 'ws-edit',
      });

      const view = render(<ApiHubWebhooks workspaceId="ws-edit" />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });

      // Edit URL in place via InlineEdit
      fireEvent.click(screen.getByText('https://hooks.example.com/v1'));
      const urlInput = screen.getByLabelText(/Webhook URL for/i) as HTMLInputElement;
      fireEvent.change(urlInput, { target: { value: 'https://hooks.example.com/v2' } });
      await act(async () => {
        fireEvent.keyDown(urlInput, { key: 'Enter' });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.deepEqual(updates[0], { subscriptionId: 'whsub_edit_1', url: 'https://hooks.example.com/v2' });
      assert.ok(screen.getByText('https://hooks.example.com/v2'));

      // Failed save reopens InlineEdit with typed description draft intact
      failNextUpdate = true;
      fireEvent.click(screen.getByText('Initial bridge'));
      const descInput = screen.getByLabelText(/Webhook description for/i) as HTMLInputElement;
      fireEvent.change(descInput, { target: { value: 'Draft kept on failure' } });
      await act(async () => {
        fireEvent.keyDown(descInput, { key: 'Enter' });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      const reopenedInput = screen.getByLabelText(/Webhook description for/i) as HTMLInputElement;
      assert.equal(reopenedInput.value, 'Draft kept on failure', 'InlineEdit retains typed draft when webhook.update fails');

      // Non-owner viewer sees plain text (no InlineEdit buttons)
      view.unmount();
      useAuthStore.setState({
        user: { uid: 'u-viewer', email: 'viewer@example.com' } as never,
        workspaces: [{ id: 'ws-edit', uid: 'u-owner', name: 'Books', currency: 'USD', members: ['u-owner', 'u-viewer'], roles: { 'u-owner': 'owner', 'u-viewer': 'viewer' } }] as never,
        currentWorkspaceId: 'ws-edit',
      });
      const viewerView = render(<ApiHubWebhooks workspaceId="ws-edit" />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      assert.ok(screen.getByText('https://hooks.example.com/v2'));
      assert.equal(viewerView.container.querySelectorAll('[data-inline-edit]').length, 0, 'viewers see plain text without InlineEdit triggers');
    } finally {
      useAuthStore.setState(prevAuthState);
      globalThis.fetch = origFetch;
      supabase.auth.getSession = origGetSession;
    }
  });
});
