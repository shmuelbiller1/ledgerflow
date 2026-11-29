import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { z } from 'zod';
import { ApiHubWebhooks } from '../components/platform/ApiHubWebhooks';
import { getSupabase } from '../lib/db/client';
import { commandRegistry } from '../server/commands/defaultRegistry';
import type { CommandDefinition } from '../server/commands/types';
import {
  setWebhookCommandRuntimeOverridesForTests,
  webhookCreateCommand,
  webhookDeleteCommand,
  webhookReplayCommand,
  webhookRotateSecretCommand,
  webhookTestCommand,
  webhookUpdateCommand,
} from '../server/commands/webhooks';
import type { Firestore } from '../server/db/firestore';
import { deriveCommandDomainEvents } from '../server/events/domainEvents';
import {
  clearWorkspaceEventWatermarks,
  getWorkspaceEventWatermark,
  registerInternalDomainSubscribers,
} from '../server/events/internalSubscribers';
import {
  DomainEventBus,
  domainEventBus,
  flushScheduledOutboxDrains,
  maybeScheduleOpportunisticOutboxSweep,
  resetOpportunisticOutboxSweepThrottle,
  stageDomainEventsInTx,
  type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import {
  disconnectIntegrationConnection,
  getIntegrationCredentials,
  listIntegrationConnections,
  markConnectionReauthRequired,
  upsertIntegrationConnection,
} from '../server/integrations/connectionVault';
import {
  claimExternalEntityLinkInTx,
  listExternalLinksForInternalEntity,
  resolveInternalIdForExternalEntity,
} from '../server/integrations/externalLinks';
import {
  completeIntegrationSyncRun,
  listSyncExceptions,
  quarantineSyncException,
  resolveSyncException,
  startIntegrationSyncRun,
} from '../server/integrations/syncQuarantine';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
const privateResolver = async () => [{ address: '10.0.0.42', family: 4 }];

afterEach(async () => {
  cleanup();
  setWebhookCommandRuntimeOverridesForTests({});
  resetOpportunisticOutboxSweepThrottle();
  clearWorkspaceEventWatermarks();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('P1 Event & Outbox Fixes (#1073 EVT-1)', () => {
  test('P1 #1: audit() => null accounting commands emit typed domain events while no-ops and meta commands stay silent', () => {
    const db = new MemoryDb() as unknown as Firestore;
    const ctx = {
      db,
      workspaceId,
      actor: owner.uid,
      occurredAt: '2026-11-29T12:00:00.000Z',
    };

    const cmd = (name: string) => {
      const def = commandRegistry.get(name);
      assert.ok(def, `missing command ${name}`);
      return def;
    };

    const cases: Array<[string, unknown, unknown, string | null, string?]> = [
      ['payment.apply', { paymentId: 'pay-1', allocations: [{ documentId: 'inv-1', amountCents: 5000 }] }, { ok: true }, 'payment.applied', 'pay-1'],
      ['payment.void', { paymentId: 'pay-9', reason: 'duplicate' }, { voided: true }, 'payment.voided', 'pay-9'],
      ['payment.creditsautoapply', { kind: 'customer', partyId: 'cust-1' }, { applications: [], totalCents: 0 }, null],
      ['payment.creditsautoapply', { kind: 'customer', partyId: 'cust-1' }, { applications: [{ creditId: 'cn-1', documentId: 'inv-1', amountCents: 1200 }], totalCents: 1200 }, 'payment.applied', 'cust-1'],
      ['period.close', { month: '2026-10', mode: 'hard' }, { month: '2026-10' }, 'period.closed', '2026-10'],
      ['period.reopen', { month: '2026-10', reason: 'late bill' }, { month: '2026-10' }, 'period.reopened', '2026-10'],
      ['period.depreciation', { month: '2026-10' }, { month: '2026-10', transactionId: null, totalCents: 0, assets: 0 }, null],
      ['period.depreciation', { month: '2026-10' }, { month: '2026-10', transactionId: 'tx-dep-1', totalCents: 4500, assets: 2 }, 'asset.depreciated', '2026-10'],
      ['period.fxrevaluation', { date: '2026-10-31' }, { posted: false, date: '2026-10-31' }, null],
      ['period.fxrevaluation', { date: '2026-10-31' }, { posted: true, date: '2026-10-31', transactionId: 'tx-fx-1' }, 'journal.posted', 'tx-fx-1'],
      ['asset.dispose', { assetId: 'asset-7', disposalDate: '2026-10-15' }, { transactionId: 'tx-disp-7' }, 'asset.disposed', 'asset-7'],
      ['invoice.writeoff', { invoiceId: 'inv-bad-debt', date: '2026-10-20' }, { transactionId: 'tx-wo-1' }, 'invoice.updated', 'inv-bad-debt'],
      ['bill.spread', { billId: 'bill-ins-1', months: 12 }, { scheduleId: 'sched-1' }, 'bill.updated', 'bill-ins-1'],
      ['payroll.run', { date: '2026-10-31' }, { awaitingApproval: true, payRunId: 'pr-draft' }, null],
      ['payroll.run', { date: '2026-10-31' }, { awaitingApproval: false, payRunId: 'pr-posted', grossCents: 500_000, netCents: 380_000 }, 'payroll.posted', 'pr-posted'],
      ['payroll.approve', { payRunId: 'pr-approved' }, { payRunId: 'pr-approved' }, 'payroll.posted', 'pr-approved'],
      ['tax.file', { startDate: '2026-07-01', endDate: '2026-09-30', registration: 'UK-VAT' }, { id: 'taxret-q3' }, 'tax_return.filed', 'taxret-q3'],
      ['journal.recategorize', { changes: [{ id: 'tx-44', category: 'Travel' }] }, { updated: 1 }, 'journal.edited', 'tx-44'],
      ['journal.batchupdate', { updates: [{ id: 'tx-55' }] }, { updated: 0 }, null],
      ['payroll.posting', { enabled: true }, { enabled: true }, null],
      ['webhook.create', { url: 'https://hooks.example.com/e', events: ['*'] }, { subscription: { id: 'whsub_1', url: 'https://hooks.example.com/e' } }, null],
    ];

    for (const [name, input, result, expectedType, expectedEntityId] of cases) {
      const derived = deriveCommandDomainEvents(cmd(name), ctx, input, result, []);
      if (expectedType === null) {
        assert.equal(derived.length, 0, `${name} expected 0 events`);
      } else {
        assert.equal(derived.length, 1, `${name} expected 1 event`);
        assert.equal(derived[0].type, expectedType, `${name} event type`);
        if (expectedEntityId) assert.equal(derived[0].entityId, expectedEntityId);
      }
    }
  });

  test('P1 #2: post-commit outbox drain is detached (non-blocking) and attaches serverless waitUntil', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;

    let releaseSlowSubscriber!: () => void;
    const slowBarrier = new Promise<void>(resolve => {
      releaseSlowSubscriber = resolve;
    });
    const unsubSlow = domainEventBus.subscribe('invoice.posted', 'test.slow_webhook_sim', async () => {
      await slowBarrier;
    });

    const waitUntilCaptured: Promise<unknown>[] = [];
    const ctxSym = Symbol.for('@vercel/request-context');
    (globalThis as Record<symbol, unknown>)[ctxSym] = {
      get: () => ({
        waitUntil(p: Promise<unknown>) {
          waitUntilCaptured.push(p);
        },
      }),
    };

    const quickInputSchema = z.object({ id: z.string() });
    const quickPostCommand: CommandDefinition<typeof quickInputSchema, { id: string }> = {
      name: 'invoice.create',
      input: quickInputSchema,
      roles: ['owner'],
      apiKeyScope: 'write:transactions',
      risk: 'normal',
      describe: { sentence: 'Create invoice.', example: { id: 'inv-fast' }, refusals: [] },
      preview: async () => ({ title: 'Create', lines: [] }),
      async handler(ctx, tx, input) {
        tx.set(ctx.db.collection('invoices').doc(input.id), { id: input.id, workspaceId: ctx.workspaceId });
        return { id: input.id };
      },
      audit: (input) => ({
        action: 'INVOICE_CREATED',
        entityType: 'invoice',
        entityId: input.id,
        description: 'Created',
      }),
    };

    try {
      const startedMs = Date.now();
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, { workspaceId, id: 'inv-nonblocking' }, 'op-nb-1'),
        { definition: quickPostCommand, workspaceId, input: { id: 'inv-nonblocking' } },
        { getDb: () => asFirestore, auditWriter: async () => 'aud-1', checkCapacity: async () => {} },
      );
      const elapsedMs = Date.now() - startedMs;

      assert.equal(outcome.ok, true, 'command response returned immediately while subscriber is still blocked');
      assert.ok(elapsedMs < 250, `command returned in ${elapsedMs}ms without awaiting blocked subscriber`);
      assert.ok(waitUntilCaptured.length >= 1, 'serverless waitUntil received background outbox task');

      releaseSlowSubscriber();
      await flushScheduledOutboxDrains();

      const rows = db.entries('outboxEvents');
      assert.equal(rows.length, 1);
      assert.equal((rows[0].data as unknown as OutboxEventRecord).status, 'delivered');

      const watermark = getWorkspaceEventWatermark(workspaceId);
      assert.ok(watermark, 'internal report-cache watermark subscriber observed ledger mutation');
      assert.equal(watermark?.lastEventType, 'invoice.created');
    } finally {
      unsubSlow();
      delete (globalThis as Record<symbol, unknown>)[ctxSym];
    }
  });

  test('P1 #3: opportunistic retry sweep processes due +30s retry rows on server activity without timers', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;

    const customBus = new DomainEventBus();
    registerInternalDomainSubscribers(customBus);
    let delivered = false;
    customBus.subscribe('*', 'test.retry_target', async () => {
      delivered = true;
    });

    const t0 = new Date('2026-11-29T10:00:00.000Z');
    await asFirestore.runTransaction(async tx => {
      stageDomainEventsInTx(asFirestore, tx, [{
        id: 'evt_due_retry_1',
        type: 'payment.received',
        version: 1,
        workspaceId,
        actorUid: owner.uid,
        commandName: 'payment.receive',
        entityType: 'payment',
        entityId: 'pay-retry-1',
        occurredAt: t0.toISOString(),
        payload: {},
      }], { now: t0 });
    });
    await asFirestore.runTransaction(async tx => {
      const ref = asFirestore.collection('outboxEvents').doc('evt_due_retry_1');
      const snap = await tx.get(ref);
      tx.set(ref, {
        ...(snap.data() as OutboxEventRecord),
        status: 'retry',
        attempts: 1,
        nextAttemptAt: new Date(t0.getTime() + 30_000).toISOString(),
      });
    });

    resetOpportunisticOutboxSweepThrottle();
    const afterBackoff = new Date(t0.getTime() + 31_000);
    maybeScheduleOpportunisticOutboxSweep(asFirestore, {
      bus: customBus,
      now: () => afterBackoff,
    });
    await flushScheduledOutboxDrains();

    assert.equal(delivered, true, 'due +30s retry event swept opportunistically without waiting 24h');
    const updated = db.read('outboxEvents/evt_due_retry_1') as unknown as OutboxEventRecord;
    assert.equal(updated.status, 'delivered');
  });
});

describe('EVT-1 Registered Webhook Commands & API Hub UI (#1073)', () => {
  test('webhook.* commands enforce owner + peopleOnly, omit raw secrets from idempotencyKeys, guard SSRF, test-ping, and replay', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, {
      members: [owner.uid, 'acct-1'],
      roles: { [owner.uid]: 'owner', 'acct-1': 'accountant' },
    });
    const asFirestore = db as unknown as Firestore;
    const runnerDeps = {
      getDb: () => asFirestore,
      auditWriter: async () => 'aud-wh',
      checkCapacity: async () => {},
    };

    // 1. Non-owner is refused with ROLE_REQUIRED; API key is refused with PEOPLE_ONLY.
    const nonOwnerAttempt = await runRegisteredCommand(
      fakeRequest({ uid: 'acct-1' }, { workspaceId }, 'op-wh-role'),
      {
        definition: webhookCreateCommand,
        workspaceId,
        input: { url: 'https://hooks.example.com/events', events: ['invoice.posted'] },
      },
      runnerDeps,
    );
    assert.equal(nonOwnerAttempt.ok, false);
    if (!nonOwnerAttempt.ok) assert.equal(nonOwnerAttempt.code, 'ROLE_REQUIRED');

    const apiKeyReq = fakeRequest(
      { ...owner, usedApiKeyId: 'lf_id_test_1', developerWorkspaceId: workspaceId } as unknown as typeof owner,
      { workspaceId },
      'op-wh-apikey',
    );
    const apiKeyAttempt = await runRegisteredCommand(
      apiKeyReq,
      {
        definition: webhookCreateCommand,
        workspaceId,
        input: { url: 'https://hooks.example.com/events', events: ['invoice.posted'] },
      },
      runnerDeps,
    );
    assert.equal(apiKeyAttempt.ok, false);
    if (!apiKeyAttempt.ok) assert.equal(apiKeyAttempt.code, 'PERSON_ONLY');

    // 1b. High-risk webhook.create without two-step verification (aal1) returns TWO_STEP_REQUIRED.
    const aal1Attempt = await runRegisteredCommand(
      fakeRequest({ ...owner, aal: 'aal1' }, { workspaceId }, 'op-wh-aal1'),
      {
        definition: webhookCreateCommand,
        workspaceId,
        input: { url: 'https://hooks.example.com/events', events: ['invoice.posted'] },
      },
      runnerDeps,
    );
    assert.equal(aal1Attempt.ok, false);
    if (!aal1Attempt.ok) assert.equal(aal1Attempt.code, 'TWO_STEP_REQUIRED');

    const owner2fa = { ...owner, aal: 'aal2' as const };

    // 2. Private IP SSRF target is refused in prepare before opening any transaction.
    setWebhookCommandRuntimeOverridesForTests({ resolver: privateResolver });
    const ssrfAttempt = await runRegisteredCommand(
      fakeRequest(owner2fa, { workspaceId }, 'op-wh-ssrf'),
      {
        definition: webhookCreateCommand,
        workspaceId,
        input: { url: 'https://internal.example.com/hook', events: ['*'] },
      },
      runnerDeps,
    );
    assert.equal(ssrfAttempt.ok, false);
    if (!ssrfAttempt.ok) assert.equal(ssrfAttempt.code, 'UNSAFE_WEBHOOK_TARGET');
    assert.equal(db.entries('webhookSubscriptions').length, 0);

    // 3. Valid HTTPS creation returns signingSecret ONCE via afterCommit, never persisting plaintext in idempotencyKeys.
    let pingHits = 0;
    setWebhookCommandRuntimeOverridesForTests({
      resolver: publicResolver,
      deliveryDeps: {
        resolver: publicResolver,
        fetchImpl: async () => {
          pingHits++;
          return new Response('pong', { status: 200 });
        },
      },
      dispatchOptions: {
        webhookDeps: {
          resolver: publicResolver,
          fetchImpl: async () => {
            pingHits++;
            return new Response('replayed-ok', { status: 200 });
          },
        },
      },
    });

    const created = await runRegisteredCommand(
      fakeRequest(owner2fa, { workspaceId }, 'op-wh-create-1'),
      {
        definition: webhookCreateCommand,
        workspaceId,
        input: {
          url: 'https://hooks.example.com/accounting',
          description: 'Primary ERP hook',
          events: ['invoice.posted'],
        },
      },
      runnerDeps,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const createdData = created.data as { subscription: { id: string; secretLastFour: string }; signingSecret: string };
    assert.match(createdData.signingSecret, /^whsec_[0-9a-f]{48}$/);
    assert.equal(createdData.subscription.secretLastFour, createdData.signingSecret.slice(-4));

    const idemSerialized = JSON.stringify(db.entries('idempotencyKeys'));
    assert.ok(!idemSerialized.includes(createdData.signingSecret), 'plaintext secret never stored in idempotencyKeys');

    const subId = createdData.subscription.id;

    // 4. Test ping records diagnostic delivery and returns HTTP 200.
    const tested = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'op-wh-test-1'),
      { definition: webhookTestCommand, workspaceId, input: { subscriptionId: subId } },
      runnerDeps,
    );
    assert.equal(tested.ok, true);
    if (tested.ok) {
      const ping = (tested.data as { ping: { delivered: boolean; httpStatus: number } }).ping;
      assert.equal(ping.delivered, true);
      assert.equal(ping.httpStatus, 200);
    }
    assert.equal(pingHits, 1);

    // 5. Dead-lettered event replay resets webhooks.outbound while keeping internal subscriber checkpoint intact.
    await asFirestore.runTransaction(async tx => {
      tx.set(asFirestore.collection('outboxEvents').doc('evt_dead_99'), {
        id: 'evt_dead_99',
        workspaceId,
        type: 'invoice.posted',
        status: 'dead_letter',
        attempts: 5,
        maxAttempts: 5,
        nextAttemptAt: '2026-11-29T00:00:00.000Z',
        processingStartedAt: null,
        completedSubscribers: ['internal.report_cache_watermark', 'webhooks.outbound'],
        lastError: 'HTTP 503',
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
        deliveredAt: null,
        deadLetteredAt: '2026-11-29T01:00:00.000Z',
        envelope: {
          id: 'evt_dead_99',
          type: 'invoice.posted',
          version: 1,
          workspaceId,
          actorUid: owner.uid,
          commandName: 'invoice.create',
          entityType: 'invoice',
          entityId: 'inv-99',
          occurredAt: '2026-11-29T00:00:00.000Z',
          payload: {},
        },
      } satisfies OutboxEventRecord);
    });

    const replayed = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'op-wh-replay-1'),
      { definition: webhookReplayCommand, workspaceId, input: { eventId: 'evt_dead_99' } },
      runnerDeps,
    );
    assert.equal(replayed.ok, true);
    const afterReplay = db.read('outboxEvents/evt_dead_99') as unknown as OutboxEventRecord;
    assert.equal(afterReplay.status, 'delivered');
    assert.equal(pingHits, 2);

    // 6. Update, rotate secret, and delete lifecycle.
    const paused = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId }, 'op-wh-pause'),
      { definition: webhookUpdateCommand, workspaceId, input: { subscriptionId: subId, enabled: false } },
      runnerDeps,
    );
    assert.equal(paused.ok, true);

    const rotated = await runRegisteredCommand(
      fakeRequest(owner2fa, { workspaceId }, 'op-wh-rot'),
      { definition: webhookRotateSecretCommand, workspaceId, input: { subscriptionId: subId } },
      runnerDeps,
    );
    assert.equal(rotated.ok, true);
    if (rotated.ok) {
      const nextSec = (rotated.data as { signingSecret: string }).signingSecret;
      assert.notEqual(nextSec, createdData.signingSecret);
    }

    const deleted = await runRegisteredCommand(
      fakeRequest(owner2fa, { workspaceId }, 'op-wh-del'),
      { definition: webhookDeleteCommand, workspaceId, input: { subscriptionId: subId } },
      runnerDeps,
    );
    assert.equal(deleted.ok, true);
    assert.equal(db.entries('webhookSubscriptions').length, 0);
  });

  test('ApiHubWebhooks renders masked subscriptions, outbox health counters, and dispatches replay on failed deliveries', async () => {
    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string; body?: string }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.startsWith('/api/v1/webhooks')) {
        return new Response(JSON.stringify({
          status: 'success',
          subscriptions: [{
            id: 'whsub_ui_1',
            workspaceId: 'ws-ui',
            url: 'https://hooks.example.com/erp',
            description: 'Nightly ERP bridge',
            events: ['invoice.posted', 'payment.received'],
            enabled: true,
            secretLastFour: '9f2a',
            consecutiveFailures: 1,
            createdAt: '2026-11-29T10:00:00.000Z',
            updatedAt: '2026-11-29T10:00:00.000Z',
          }],
          deliveries: [{
            id: 'whd_ui_1',
            subscriptionId: 'whsub_ui_1',
            eventId: 'evt_failed_42',
            eventType: 'invoice.posted',
            url: 'https://hooks.example.com/erp',
            status: 'failed',
            attempts: 2,
            httpStatus: 502,
            durationMs: 145,
            responseSnippet: null,
            lastError: 'HTTP 502',
            createdAt: '2026-11-29T10:05:00.000Z',
          }],
          outboxCounts: { pending: 1, retry: 2, deadLetter: 1 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (url.includes('/api/v1/commands/webhook.replay')) {
        return new Response(JSON.stringify({
          ok: true,
          command: 'webhook.replay',
          data: { mode: 'event', eventId: 'evt_failed_42' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    try {
      render(<ApiHubWebhooks workspaceId="ws-ui" />);

      await waitFor(() => {
        assert.ok(screen.getByText('https://hooks.example.com/erp'));
      });
      assert.ok(screen.getByText(/secret ••••9f2a/));
      assert.ok(screen.getAllByText('HTTP 502').length >= 1);

      const replayButton = screen.getByRole('button', { name: /Replay/i });
      fireEvent.click(replayButton);

      await waitFor(() => {
        assert.ok(calls.some(c => c.url.includes('/api/v1/commands/webhook.replay')));
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('INT-1 Integration Vault, Canonical Entity Links & Sync Quarantine (#1073)', () => {
  test('connectionVault encrypts OAuth/API credentials at rest, enforces workspace isolation, and wipes secrets on disconnect', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;

    const conn = await upsertIntegrationConnection(asFirestore, {
      workspaceId: 'ws-int-a',
      actorUid: owner.uid,
      provider: 'quickbooks',
      displayName: 'QuickBooks Online US',
      externalAccountId: 'realm_91303',
      scopes: ['com.intuit.quickbooks.accounting'],
      credentials: {
        accessToken: 'qb_access_super_secret_abcd',
        refreshToken: 'qb_refresh_super_secret_9876',
        expiresAt: '2026-11-29T12:00:00.000Z',
      },
    });

    assert.equal(conn.credentialLastFour, 'abcd');
    assert.equal('credentialsEncrypted' in (conn as unknown as Record<string, unknown>), false);

    const rawStored = JSON.stringify(db.read(`integrationConnections/${conn.id}`));
    assert.ok(!rawStored.includes('qb_access_super_secret_abcd'), 'access token encrypted at rest');
    assert.ok(!rawStored.includes('qb_refresh_super_secret_9876'), 'refresh token encrypted at rest');

    // Cross-workspace read is refused.
    await assert.rejects(
      () => getIntegrationCredentials(asFirestore, 'ws-other', conn.id),
      /not found/i,
    );

    const unsealed = await getIntegrationCredentials(asFirestore, 'ws-int-a', conn.id);
    assert.equal(unsealed.credentials.accessToken, 'qb_access_super_secret_abcd');
    assert.equal(unsealed.credentials.refreshToken, 'qb_refresh_super_secret_9876');

    const reauth = await markConnectionReauthRequired(asFirestore, 'ws-int-a', conn.id, 'Refresh token expired for admin@acme.com');
    assert.equal(reauth.status, 'reauth_required');
    assert.ok(!reauth.lastError?.includes('admin@acme.com'), 'PII scrubbed from connection error');

    const listed = await listIntegrationConnections(asFirestore, 'ws-int-a');
    assert.equal(listed.length, 1);
    assert.equal('credentialsEncrypted' in (listed[0] as unknown as Record<string, unknown>), false);

    const disconnected = await disconnectIntegrationConnection(asFirestore, 'ws-int-a', conn.id);
    assert.equal(disconnected.status, 'disconnected');
    await assert.rejects(
      () => getIntegrationCredentials(asFirestore, 'ws-int-a', conn.id),
      /disconnected/i,
    );
  });

  test('externalEntityLinks enforces canonical 1-to-1 idempotency across retries and tracks version updates', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;

    const first = await asFirestore.runTransaction(tx =>
      claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: 'ws-int-a',
        provider: 'stripe',
        connectionId: 'intconn_stripe_1',
        entityType: 'invoice',
        externalId: 'in_1QabcXYZ',
        proposedInternalId: 'inv_local_100',
        externalVersion: 'v1',
        contentHash: 'hash_a',
      }),
    );
    assert.equal(first.status, 'claimed_new');
    assert.equal(first.link.internalId, 'inv_local_100');

    // Duplicate webhook / sync replay with a DIFFERENT proposedInternalId returns the original canonical internalId!
    const duplicate = await asFirestore.runTransaction(tx =>
      claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: 'ws-int-a',
        provider: 'stripe',
        connectionId: 'intconn_stripe_1',
        entityType: 'invoice',
        externalId: 'in_1QabcXYZ',
        proposedInternalId: 'inv_local_999_would_duplicate',
        externalVersion: 'v1',
        contentHash: 'hash_a',
      }),
    );
    assert.equal(duplicate.status, 'linked_existing');
    assert.equal(duplicate.changed, false);
    assert.equal(duplicate.link.internalId, 'inv_local_100', 'prevents duplicate ledger import');

    // Upstream version bump marks changed: true while keeping canonical internalId.
    const updated = await asFirestore.runTransaction(tx =>
      claimExternalEntityLinkInTx(asFirestore, tx, {
        workspaceId: 'ws-int-a',
        provider: 'stripe',
        connectionId: 'intconn_stripe_1',
        entityType: 'invoice',
        externalId: 'in_1QabcXYZ',
        proposedInternalId: 'inv_local_100',
        externalVersion: 'v2',
        contentHash: 'hash_b',
      }),
    );
    assert.equal(updated.status, 'linked_existing');
    assert.equal(updated.changed, true);
    assert.equal(updated.link.externalVersion, 'v2');

    const resolved = await resolveInternalIdForExternalEntity(asFirestore, {
      workspaceId: 'ws-int-a',
      provider: 'stripe',
      connectionId: 'intconn_stripe_1',
      entityType: 'invoice',
      externalId: 'in_1QabcXYZ',
    });
    assert.equal(resolved?.internalId, 'inv_local_100');

    const reverse = await listExternalLinksForInternalEntity(asFirestore, 'ws-int-a', 'invoice', 'inv_local_100');
    assert.equal(reverse.length, 1);
    assert.equal(reverse[0].externalId, 'in_1QabcXYZ');
  });

  test('syncQuarantine advances cursor only on non-failed runs, deduplicates open exceptions, and scrubs PII', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;

    const conn = await upsertIntegrationConnection(asFirestore, {
      workspaceId: 'ws-sync',
      actorUid: owner.uid,
      provider: 'xero',
      displayName: 'Xero UK',
      credentials: { accessToken: 'xero_tok_1234' },
    });

    // Successful run advances syncCursor to cursor_1.
    const run1 = await startIntegrationSyncRun(asFirestore, { workspaceId: 'ws-sync', connectionId: conn.id });
    const done1 = await completeIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-sync',
      runId: run1.id,
      status: 'succeeded',
      nextCursor: 'cursor_1',
      importedCount: 12,
    });
    assert.equal(done1.cursorAfter, 'cursor_1');

    // Failed run preserves cursor_1 even if nextCursor was passed.
    const run2 = await startIntegrationSyncRun(asFirestore, { workspaceId: 'ws-sync', connectionId: conn.id });
    assert.equal(run2.cursorBefore, 'cursor_1');
    const done2 = await completeIntegrationSyncRun(asFirestore, {
      workspaceId: 'ws-sync',
      runId: run2.id,
      status: 'failed',
      nextCursor: 'cursor_2_corrupt',
      errorSummary: 'Upstream 502 while fetching invoices',
    });
    assert.equal(done2.cursorAfter, 'cursor_1', 'failed sync run must never advance cursor past unread items');

    // Quarantine deduplicates repeated open encounters and scrubs PII.
    const exc1 = await quarantineSyncException(asFirestore, {
      workspaceId: 'ws-sync',
      connectionId: conn.id,
      provider: 'xero',
      entityType: 'bill',
      externalId: 'XERO-BILL-77',
      reasonCode: 'UNMAPPED_ACCOUNT',
      message: 'Unmapped expense code 499 for vendor jane@vendor.example.com',
      payload: { accountCode: '499', contactEmail: 'jane@vendor.example.com' },
    });
    assert.equal(exc1.occurrences, 1);
    assert.ok(!exc1.message.includes('jane@vendor.example.com'), 'PII scrubbed from quarantine message');
    assert.ok(!JSON.stringify(exc1.sanitizedPayload).includes('jane@vendor.example.com'), 'PII scrubbed from payload');

    const exc2 = await quarantineSyncException(asFirestore, {
      workspaceId: 'ws-sync',
      connectionId: conn.id,
      provider: 'xero',
      entityType: 'bill',
      externalId: 'XERO-BILL-77',
      reasonCode: 'UNMAPPED_ACCOUNT',
      message: 'Unmapped expense code 499',
      payload: { accountCode: '499' },
    });
    assert.equal(exc2.id, exc1.id);
    assert.equal(exc2.occurrences, 2, 'duplicate open quarantine item increments occurrences instead of flooding rows');

    const resolved = await resolveSyncException(asFirestore, {
      workspaceId: 'ws-sync',
      exceptionId: exc1.id,
      actorUid: owner.uid,
      status: 'resolved',
      resolutionNote: 'Mapped Xero code 499 to Office Expense (6100)',
    });
    assert.equal(resolved.status, 'resolved');

    const openRemaining = await listSyncExceptions(asFirestore, 'ws-sync', { status: 'open' });
    assert.equal(openRemaining.length, 0);
  });
});
