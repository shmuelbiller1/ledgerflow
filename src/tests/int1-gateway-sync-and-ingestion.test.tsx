import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApiHubIntegrations } from '../components/platform/ApiHubIntegrations';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import {
  integrationDismissExceptionCommand,
  integrationRetryExceptionCommand,
  integrationSyncCommand,
} from '../server/commands/integrations';
import type { Firestore } from '../server/db/firestore';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { ingestExternalRecordViaCommand } from '../server/integrations/commandIngestion';
import {
  getIntegrationCredentials,
  upsertIntegrationConnection,
} from '../server/integrations/connectionVault';
import {
  claimExternalEntityLinkInTx,
  externalEntityLinkDocId,
  resolveInternalIdForExternalEntity,
} from '../server/integrations/externalLinks';
import {
  handleInboundProviderWebhook,
  registerInboundWebhookProcessor,
  signInboundWebhookPayload,
  signShopifyWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import {
  registerIntegrationSyncAdapter,
  runIntegrationConnectionSync,
  sweepScheduledIntegrationSyncs,
} from '../server/integrations/syncEngine';
import { listSyncExceptions, quarantineSyncException } from '../server/integrations/syncQuarantine';
import { mergeContacts } from '../server/services/contactMergeService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { layersViolationsForSource } from './layers-guard.test';

const viewerUser = { uid: 'u-viewer', email: 'viewer@example.com', email_verified: true };

const originalFetch = globalThis.fetch;

class IntegrationTestDb extends MemoryDb {
  private readonly knownTables = new Set([
    'integrationConnections',
    'externalEntityLinks',
    'integrationSyncRuns',
    'syncExceptions',
    'integrationInboxEvents',
  ]);

  async tables(): Promise<Set<string>> {
    return new Set(this.knownTables);
  }
}

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await flushScheduledOutboxDrains();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('#1073 §3 (INT-1): Inbound Webhook Gateway, Leased Sync Runner & Command Ingestion', () => {
  test('layers-guard forbids server/integrations/ from importing ledgerDoor or direct accounting write services', () => {
    assert.deepEqual(
      layersViolationsForSource(
        'src/server/integrations/badShopifySync.ts',
        "import { ledgerCreate } from '../services/ledgerDoor';\n",
      ),
      ['src/server/integrations/badShopifySync.ts:1 — server/integrations/ must route accounting writes through registered commands, not ../services/ledgerDoor'],
    );
    assert.deepEqual(
      layersViolationsForSource(
        'src/server/integrations/badStripeSync.ts',
        "import { commitLedgerBulk } from '../services/ledgerBulkCommit';\n",
      ),
      ['src/server/integrations/badStripeSync.ts:1 — server/integrations/ must route accounting writes through registered commands, not ../services/ledgerBulkCommit'],
    );
  });

  test('inboundWebhookGateway verifies HMAC + timestamp window, deduplicates replays in integrationInboxEvents, and dispatches processor once', async () => {
    const db = new IntegrationTestDb();
    seedWorkspace(db);
    const now = new Date('2026-11-29T15:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);
    const secret = 'whsec_shopify_live_secret_998877';

    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'shopify',
      displayName: 'Shopify US Store',
      externalAccountId: 'shop_us_1',
      credentials: { webhookSecret: secret, accessToken: 'shpat_live_1234' },
      now: () => now,
    });

    const processedEvents: string[] = [];
    const unregister = registerInboundWebhookProcessor('shopify', async (ctx) => {
      processedEvents.push(`${ctx.eventType}:${ctx.externalEventId}`);
    });

    try {
      const rawBody = Buffer.from(JSON.stringify({ id: 987654321, total: 4500 }), 'utf8');
      const validSig = signShopifyWebhookPayload(secret, rawBody);
      const shopifyHeaders = {
        'x-shopify-hmac-sha256': validSig,
        'x-shopify-webhook-id': 'evt_shop_1001',
        'x-shopify-topic': 'orders/paid',
        'x-shopify-triggered-at': now.toISOString(),
      };

      // 1. Tampered body or stale timestamp or generic non-Shopify header is refused with uniform 401:
      const tampered = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'shopify',
        connectionId: conn.id,
        rawBody: Buffer.from(JSON.stringify({ id: 987654321, total: 999999 }), 'utf8'),
        headers: shopifyHeaders,
        now: () => now,
      });
      assert.equal(tampered.httpStatus, 401);

      const expired = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'shopify',
        connectionId: conn.id,
        rawBody,
        headers: {
          ...shopifyHeaders,
          'x-shopify-triggered-at': new Date((nowSec - 600) * 1000).toISOString(),
        },
        now: () => now,
      });
      assert.equal(expired.httpStatus, 401);
      assert.equal(processedEvents.length, 0);

      // 2. Authentic Shopify delivery processes once and persists processed inbox record:
      const first = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'shopify',
        connectionId: conn.id,
        rawBody,
        headers: shopifyHeaders,
        now: () => now,
      });
      assert.equal(first.httpStatus, 200);
      assert.deepEqual(first.body, {
        ok: true,
        inboxEventId: first.body.ok ? first.body.inboxEventId : '',
        deduplicated: false,
      });
      // #1316 L2: the event id comes from the signed body + topic, never from the unsigned x-shopify-webhook-id header.
      assert.equal(processedEvents.length, 1);
      assert.match(processedEvents[0], /^orders\/paid:sha256_[0-9a-f]{64}$/);
      assert.ok(!processedEvents[0].includes('evt_shop_1001'));

      // 3. Duplicate Shopify webhook delivery returns 200 deduplicated without re-running processor:
      const replay = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'shopify',
        connectionId: conn.id,
        rawBody,
        headers: { ...shopifyHeaders, 'x-shopify-webhook-id': 'evt_shop_forged_2' },
        now: () => now,
      });
      assert.equal(replay.httpStatus, 200);
      assert.equal(replay.body.ok && 'deduplicated' in replay.body ? replay.body.deduplicated : null, true);
      assert.equal(processedEvents.length, 1, 'processor must not run twice on duplicate webhook delivery');
    } finally {
      unregister();
    }
  });

  test('ingestExternalRecordViaCommand & runIntegrationConnectionSync route imports through registered commands, quarantine invalid rows, and handle reauth', async () => {
    const db = new IntegrationTestDb();
    seedWorkspace(db, workspaceId, { lockDate: '2026-06-30' });
    await db.collection('chartAccounts').doc('acct_ar').set({ id: 'acct_ar', workspaceId, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' });
    await db.collection('chartAccounts').doc('acct_rev').set({ id: 'acct_rev', workspaceId, name: 'Sales Revenue', type: 'revenue', category: 'Revenue', code: '4000' });

    const now = new Date('2026-11-29T16:00:00.000Z');
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'xero',
      displayName: 'Xero UK Org',
      credentials: { accessToken: 'xero_tok_valid_1122', expiresAt: '2026-12-15T00:00:00.000Z' },
      now: () => now,
    });

    const unregisterAdapter = registerIntegrationSyncAdapter('xero', {
      async pullPage({ cursor }) {
        if (!cursor) {
          return {
            records: [
              {
                entityType: 'customer',
                externalId: 'xero_contact_1',
                externalVersion: 'v1',
                commandName: 'customer.create',
                input: { customer: { name: 'Britannia Design Ltd', email: 'accounts@britannia.example' } },
              },
              {
                // Invalid customer payload (empty name) -> quarantined via command validation refusal, with secret scrubbed!
                entityType: 'customer',
                externalId: 'xero_contact_bad',
                externalVersion: 'v1',
                commandName: 'customer.create',
                input: { customer: { name: '' } },
                diagnosticPayload: { externalId: 'xero_contact_bad', apiKey: 'should_be_redacted_999', reason: 'missing_name' },
              },
            ],
            nextCursor: 'cur_page_1',
            hasMore: false,
          };
        }
        return { records: [], nextCursor: cursor, hasMore: false };
      },
    });

    try {
      const syncOut = await runIntegrationConnectionSync(db as unknown as Firestore, {
        workspaceId,
        connectionId: conn.id,
        actorUser: owner,
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      });
      assert.equal(syncOut.kind, 'completed');
      if (syncOut.kind === 'completed') {
        assert.equal(syncOut.run.status, 'partial');
        assert.equal(syncOut.run.importedCount, 1);
        assert.equal(syncOut.run.quarantinedCount, 1);
        assert.equal(syncOut.run.cursorAfter, 'cur_page_1');
      }

      // Canonical external link points to real committed customer record (audited + outbox staged):
      const linked = await resolveInternalIdForExternalEntity(db as unknown as Firestore, {
        workspaceId,
        provider: 'xero',
        connectionId: conn.id,
        entityType: 'customer',
        externalId: 'xero_contact_1',
      });
      assert.ok(linked?.internalId);
      const savedCustomer = (await db.collection('customers').doc(linked!.internalId).get()).data();
      assert.equal(savedCustomer?.name, 'Britannia Design Ltd');
      assert.ok(db.entries('auditLogs').some(a => a.data.entityId === linked!.internalId));

      // Re-ingesting the same externalVersion is skipped idempotently:
      const replayIngest = await ingestExternalRecordViaCommand({
        db: db as unknown as Firestore,
        workspaceId,
        actorUser: owner,
        connectionId: conn.id,
        provider: 'xero',
        entityType: 'customer',
        externalId: 'xero_contact_1',
        externalVersion: 'v1',
        commandName: 'customer.create',
        input: { customer: { name: 'Britannia Design Ltd' } },
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      });
      assert.equal(replayIngest.status, 'skipped_unchanged');

      // A prior successful import can leave its exception open if the separate resolution write failed.
      // An unchanged replay retries that resolution, but must not touch another connection's same external ID.
      const stranded = await quarantineSyncException(db as unknown as Firestore, {
        workspaceId, connectionId: conn.id, provider: 'xero', entityType: 'customer', externalId: 'xero_contact_1',
        reasonCode: 'VALIDATION_REFUSED', message: 'Resolution write previously failed', payload: { externalId: 'xero_contact_1' }, now: () => now,
      });
      const otherConnection = await quarantineSyncException(db as unknown as Firestore, {
        workspaceId, connectionId: 'other-xero-connection', provider: 'xero', entityType: 'customer', externalId: 'xero_contact_1',
        reasonCode: 'VALIDATION_REFUSED', message: 'Other connection exception', payload: { externalId: 'xero_contact_1' }, now: () => now,
      });
      const unchangedRetry = await ingestExternalRecordViaCommand({
        db: db as unknown as Firestore, workspaceId, actorUser: owner, connectionId: conn.id,
        provider: 'xero', entityType: 'customer', externalId: 'xero_contact_1', externalVersion: 'v1',
        commandName: 'customer.create', input: { customer: { name: 'Britannia Design Ltd' } },
        runnerDependencies: { checkCapacity: async () => {} }, now: () => now,
      });
      assert.equal(unchangedRetry.status, 'skipped_unchanged');
      assert.equal((await db.collection('syncExceptions').doc(stranded.id).get()).data()?.status, 'resolved');
      assert.equal((await db.collection('syncExceptions').doc(otherConnection.id).get()).data()?.status, 'open');

      // Quarantined record is scrubbed and auto-resolves once corrected & re-ingested:
      const openBefore = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      assert.equal(openBefore.length, 1);
      assert.equal(openBefore[0].sanitizedPayload.apiKey, '[REDACTED]');

      const fixedIngest = await ingestExternalRecordViaCommand({
        db: db as unknown as Firestore,
        workspaceId,
        actorUser: owner,
        connectionId: conn.id,
        provider: 'xero',
        entityType: 'customer',
        externalId: 'xero_contact_bad',
        externalVersion: 'v2',
        commandName: 'customer.create',
        input: { customer: { name: 'Fixed Contact Ltd' } },
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      });
      assert.equal(fixedIngest.status, 'imported');
      const openAfter = await listSyncExceptions(db as unknown as Firestore, workspaceId, { status: 'open' });
      assert.equal(openAfter.length, 0, 'quarantine row auto-resolved once command ingestion succeeded');

      // Expired OAuth credentials transition connection to reauth_required:
      const expiredConn = await upsertIntegrationConnection(db as unknown as Firestore, {
        workspaceId,
        actorUid: owner.uid,
        provider: 'xero',
        displayName: 'Xero Expired Org',
        credentials: { accessToken: 'xero_tok_old', expiresAt: '2026-11-01T00:00:00.000Z' },
        now: () => now,
      });
      const expiredOut = await runIntegrationConnectionSync(db as unknown as Firestore, {
        workspaceId,
        connectionId: expiredConn.id,
        actorUser: owner,
        now: () => now,
      });
      assert.equal(expiredOut.kind, 'reauth_required');
    } finally {
      unregisterAdapter();
    }
  });

  test('mergeContacts remaps externalEntityLinks for merged customers and vendors while preserving deterministic link IDs', async () => {
    const db = new IntegrationTestDb();
    seedWorkspace(db);
    await db.collection('customers').doc('cust_keep').set({
      id: 'cust_keep',
      workspaceId,
      name: 'Acme Studio',
      email: 'billing@acme.example',
    });
    await db.collection('customers').doc('cust_dup').set({
      id: 'cust_dup',
      workspaceId,
      name: 'Acme Studio Duplicate',
      email: 'billing@acme.example',
    });

    const expectedLinkId = externalEntityLinkDocId({
      workspaceId,
      provider: 'quickbooks',
      connectionId: 'intconn_qbo_1',
      entityType: 'customer',
      externalId: 'qbo_cust_42',
    });
    await db.runTransaction(async tx => {
      await claimExternalEntityLinkInTx(db as unknown as Firestore, tx as never, {
        workspaceId,
        provider: 'quickbooks',
        connectionId: 'intconn_qbo_1',
        entityType: 'customer',
        externalId: 'qbo_cust_42',
        proposedInternalId: 'cust_dup',
        externalVersion: 'v1',
      });
    });

    const merged = await mergeContacts(db as unknown as Firestore, {
      workspaceId,
      uid: owner.uid,
      side: 'customer',
      keepId: 'cust_keep',
      mergeId: 'cust_dup',
    });
    assert.equal(merged.kept, 'cust_keep');
    assert.equal(merged.moved.externalEntityLinks, 1);

    const remapped = await resolveInternalIdForExternalEntity(db as unknown as Firestore, {
      workspaceId,
      provider: 'quickbooks',
      connectionId: 'intconn_qbo_1',
      entityType: 'customer',
      externalId: 'qbo_cust_42',
    });
    assert.equal(remapped?.id, expectedLinkId);
    assert.equal(remapped?.internalId, 'cust_keep');
  });

  test('integration.* commands enforce peopleOnly + owner/accountant roles and ApiHubIntegrations resolves & dismisses quarantined records', async () => {
    const db = new IntegrationTestDb();
    seedWorkspace(db, workspaceId, {
      members: [owner.uid, viewerUser.uid],
      roles: { [owner.uid]: 'owner', [viewerUser.uid]: 'viewer' },
    });
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'shopify',
      displayName: 'Shopify Flagship',
      credentials: { accessToken: 'shpat_abc1234' },
    });
    await db.collection('syncExceptions').doc('syncexc_1').set({
      id: 'syncexc_1',
      workspaceId,
      connectionId: conn.id,
      provider: 'shopify',
      entityType: 'invoice',
      externalId: 'ord_901',
      reasonCode: 'UNMAPPED_ACCOUNT',
      message: 'Account code 4990 is not mapped in Chart of Accounts',
      sanitizedPayload: { externalId: 'ord_901', accountCode: '4990' },
      status: 'open',
      occurrences: 2,
      firstSeenAt: '2026-11-29T10:00:00.000Z',
      lastSeenAt: '2026-11-29T11:00:00.000Z',
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    });

    const deps = { getDb: () => db as unknown as Firestore, checkCapacity: async () => {} };

    // Viewer is refused by integration.dismissexception:
    const viewerAttempt = await runRegisteredCommand(
      fakeRequest(viewerUser, { id: 'syncexc_1' }),
      { definition: integrationDismissExceptionCommand, workspaceId, input: { id: 'syncexc_1' } },
      deps,
    );
    assert.equal(viewerAttempt.ok, false);
    if (!viewerAttempt.ok) assert.equal(viewerAttempt.status, 403);

    // Owner can trigger integration.sync, integration.retryexception, and integration.dismissexception:
    const syncRes = await runRegisteredCommand(
      fakeRequest(owner, { connectionId: conn.id }),
      { definition: integrationSyncCommand, workspaceId, input: { connectionId: conn.id } },
      deps,
    );
    assert.equal(syncRes.ok, true);

    const dismissRes = await runRegisteredCommand(
      fakeRequest(owner, { id: 'syncexc_1', resolutionNote: 'Test sandbox order' }),
      {
        definition: integrationDismissExceptionCommand,
        workspaceId,
        input: { id: 'syncexc_1', resolutionNote: 'Test sandbox order' },
      },
      deps,
    );
    assert.equal(dismissRes.ok, true);
    assert.equal((await db.collection('syncExceptions').doc('syncexc_1').get()).data()?.status, 'ignored');

    // UI test for ApiHubIntegrations:
    const dispatchedCommands: Array<{ path: string; body: unknown }> = [];
    const prevAuth = useAuthStore.getState();
    const supabase = getSupabase();
    const origGetSession = supabase.auth.getSession.bind(supabase.auth);
    supabase.auth.getSession = async () => ({
      data: { session: { access_token: 'test-jwt' } as never },
      error: null,
    });

    let openQueue = [
      {
        id: 'syncexc_ui_1',
        workspaceId: 'ws-int',
        connectionId: conn.id,
        provider: 'shopify',
        entityType: 'invoice',
        externalId: 'ord_777',
        reasonCode: 'UNMAPPED_ACCOUNT',
        message: 'Unmapped revenue account 4150',
        sanitizedPayload: { externalId: 'ord_777', accountCode: '4150' },
        status: 'open' as const,
        occurrences: 1,
        firstSeenAt: '2026-11-29T12:00:00.000Z',
        lastSeenAt: '2026-11-29T12:00:00.000Z',
      },
    ];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method || 'GET').toUpperCase() === 'POST') {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        dispatchedCommands.push({ path: url, body: parsed });
        openQueue = [];
        return new Response(JSON.stringify({ ok: true, data: { triggered: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          connections: [{
            id: conn.id,
            workspaceId: 'ws-int',
            provider: 'shopify',
            displayName: 'Shopify Flagship',
            externalAccountId: 'shop_1',
            status: 'connected',
            scopes: ['read_orders'],
            credentialLastFour: '1234',
            syncCursor: 'cur_5',
            lastSyncedAt: '2026-11-29T12:00:00.000Z',
            lastError: null,
            updatedAt: '2026-11-29T12:00:00.000Z',
          }],
          openExceptions: openQueue,
          recentRuns: [{
            id: 'syncrun_1',
            connectionId: conn.id,
            provider: 'shopify',
            status: 'partial',
            importedCount: 4,
            updatedCount: 1,
            skippedCount: 2,
            quarantinedCount: 1,
            errorSummary: null,
            startedAt: '2026-11-29T12:00:00.000Z',
            durationMs: 180,
          }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      useAuthStore.setState({
        user: { uid: 'u-owner', email: 'owner@example.com' } as never,
        workspaces: [{ id: 'ws-int', uid: 'u-owner', name: 'Books', currency: 'USD', members: ['u-owner'], roles: { 'u-owner': 'owner' } }] as never,
        currentWorkspaceId: 'ws-int',
      });

      render(<ApiHubIntegrations workspaceId="ws-int" />);
      await screen.findByText('Shopify Flagship');
      assert.ok(screen.getByText('UNMAPPED_ACCOUNT'));

      const noteInput = screen.getByLabelText('Resolution note for ord_777');
      fireEvent.change(noteInput, { target: { value: 'Mapped 4150 to Sales' } });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Retry & Resolve/i }));
        await new Promise(resolve => setTimeout(resolve, 0));
      });

      assert.equal(dispatchedCommands.length, 1);
      assert.match(dispatchedCommands[0].path, /\/api\/v1\/commands\/integration\.retryexception$/);
      assert.deepEqual(dispatchedCommands[0].body, {
        workspaceId: 'ws-int',
        input: { id: 'syncexc_ui_1', resolutionNote: 'Mapped 4150 to Sales' },
      });
      assert.ok(screen.getByText(/zero quarantined external records waiting for review/i));
      assert.ok(integrationRetryExceptionCommand.apiKeyScope === 'write:workspaces');
    } finally {
      useAuthStore.setState(prevAuth);
      supabase.auth.getSession = origGetSession;
    }
  });

  test('review regressions: processor-less webhook 503 retry, OAuth credential rotation persistence, concurrent entity serialization, paginated sweep, and truthful retryexception', async () => {
    const db = new IntegrationTestDb();
    seedWorkspace(db, workspaceId);
    const now = new Date('2026-11-29T20:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);
    const deps = { getDb: () => db as unknown as Firestore, checkCapacity: async () => {} };

    // 1. Webhook without registered processor returns 503 without marking event processed:
    const whSecret = 'whsec_unregistered_test_888';
    const stripeConn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'stripe',
      displayName: 'Stripe Live',
      credentials: { webhookSecret: whSecret, accessToken: 'sk_live_test_1111' },
      now: () => now,
    });
    const rawWh = Buffer.from(JSON.stringify({ id: 'evt_stripe_503', type: 'invoice.paid' }), 'utf8');
    const sigWh = signInboundWebhookPayload(whSecret, rawWh, nowSec);
    const noProc = await handleInboundProviderWebhook({
      db: db as unknown as Firestore,
      provider: 'stripe',
      connectionId: stripeConn.id,
      rawBody: rawWh,
      headers: { 'x-webhook-timestamp': String(nowSec), 'x-webhook-signature': sigWh },
      now: () => now,
    });
    assert.equal(noProc.httpStatus, 503);
    assert.equal(db.entries('integrationInboxEvents').length, 0);

    let stripeDeliveries = 0;
    const unregStripeWh = registerInboundWebhookProcessor('stripe', async () => {
      stripeDeliveries++;
    });
    try {
      const recoveredWh = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'stripe',
        connectionId: stripeConn.id,
        rawBody: rawWh,
        headers: { 'x-webhook-timestamp': String(nowSec), 'x-webhook-signature': sigWh },
        now: () => now,
      });
      assert.equal(recoveredWh.httpStatus, 200);
      assert.equal(stripeDeliveries, 1);
    } finally {
      unregStripeWh();
    }

    // 2. OAuth credential refresh persists rotated tokens & expiry into the encrypted vault:
    const qboConn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      actorUid: owner.uid,
      provider: 'quickbooks',
      displayName: 'QBO US',
      credentials: {
        accessToken: 'qbo_expired_tok_0000',
        refreshToken: 'qbo_refresh_v1_0000',
        expiresAt: '2026-11-29T19:00:00.000Z',
      },
      now: () => now,
    });
    const unregQbo = registerIntegrationSyncAdapter('quickbooks', {
      async refreshCredentials() {
        return {
          accessToken: 'qbo_fresh_tok_9999',
          refreshToken: 'qbo_refresh_v2_9999',
          expiresAt: '2026-12-31T00:00:00.000Z',
        };
      },
      async pullPage({ credentials }) {
        assert.equal(credentials.accessToken, 'qbo_fresh_tok_9999');
        return { records: [], nextCursor: 'qbo_cur_1', hasMore: false };
      },
    });
    try {
      const refreshedSync = await runIntegrationConnectionSync(db as unknown as Firestore, {
        workspaceId,
        connectionId: qboConn.id,
        actorUser: owner,
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      });
      assert.equal(refreshedSync.kind, 'completed');
      const unsealedAfter = await getIntegrationCredentials(db as unknown as Firestore, workspaceId, qboConn.id);
      assert.equal(unsealedAfter.expired, false);
      assert.equal(unsealedAfter.credentials.accessToken, 'qbo_fresh_tok_9999');
      assert.equal(unsealedAfter.credentials.refreshToken, 'qbo_refresh_v2_9999');
      assert.equal(unsealedAfter.connection.credentialLastFour, '9999');
    } finally {
      unregQbo();
    }

    // 3. Concurrent v1 + v2 ingestion of a previously unseen external customer creates only 1 record:
    const [concurrentA, concurrentB] = await Promise.all([
      ingestExternalRecordViaCommand({
        db: db as unknown as Firestore,
        workspaceId,
        actorUser: owner,
        connectionId: qboConn.id,
        provider: 'quickbooks',
        entityType: 'customer',
        externalId: 'qbo_race_cust_1',
        externalVersion: 'v1',
        commandName: 'customer.create',
        input: { customer: { name: 'Race Condition Ltd', email: 'v1@race.example' } },
        onExistingLink: existing => ({
          commandName: 'customer.update',
          input: { id: existing.internalId, data: { email: 'v1@race.example' } },
        }),
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      }),
      ingestExternalRecordViaCommand({
        db: db as unknown as Firestore,
        workspaceId,
        actorUser: owner,
        connectionId: qboConn.id,
        provider: 'quickbooks',
        entityType: 'customer',
        externalId: 'qbo_race_cust_1',
        externalVersion: 'v2',
        commandName: 'customer.create',
        input: { customer: { name: 'Race Condition Ltd', email: 'v2@race.example' } },
        onExistingLink: existing => ({
          commandName: 'customer.update',
          input: { id: existing.internalId, data: { email: 'v2@race.example' } },
        }),
        runnerDependencies: { checkCapacity: async () => {} },
        now: () => now,
      }),
    ]);
    assert.deepEqual([concurrentA.status, concurrentB.status], ['imported', 'updated']);
    assert.equal(db.entries('customers').length, 1, 'serialized ingestion must never orphan a duplicate customer');

    // 4. integration.retryexception keeps exception open until specific entity succeeds:
    const quarantinedRes = await ingestExternalRecordViaCommand({
      db: db as unknown as Firestore,
      workspaceId,
      actorUser: owner,
      connectionId: stripeConn.id,
      provider: 'stripe',
      entityType: 'customer',
      externalId: 'stripe_cust_retry_1',
      externalVersion: 'v1',
      commandName: 'customer.create',
      input: { customer: { name: '' } },
      runnerDependencies: { checkCapacity: async () => {} },
      now: () => now,
    });
    assert.equal(quarantinedRes.status, 'quarantined');
    const excId = quarantinedRes.status === 'quarantined' ? quarantinedRes.exception.id : '';

    // Retrying while still invalid refuses (422) and leaves exception 'open':
    const failedRetry = await runRegisteredCommand(
      fakeRequest(owner, { id: excId }),
      { definition: integrationRetryExceptionCommand, workspaceId, input: { id: excId } },
      deps,
    );
    assert.equal(failedRetry.ok, false);
    assert.equal((await db.collection('syncExceptions').doc(excId).get()).data()?.status, 'open');

    // Registering adapter.fetchEntity with fixed mapping imports the entity and resolves the exception:
    const unregStripeSync = registerIntegrationSyncAdapter('stripe', {
      async pullPage() { return { records: [], nextCursor: null, hasMore: false }; },
      async fetchEntity({ externalId }) {
        return { entityType: 'customer', externalId, externalVersion: 'v2', commandName: 'customer.create', input: { customer: { name: 'Stripe Re-Ingested Customer' } } };
      },
    });
    try {
      const okRetry = await runRegisteredCommand(
        fakeRequest(owner, { id: excId, resolutionNote: 'Fixed customer name mapping' }),
        { definition: integrationRetryExceptionCommand, workspaceId, input: { id: excId, resolutionNote: 'Fixed customer name mapping' } },
        deps,
      );
      assert.equal(okRetry.ok, true);
      assert.equal((await db.collection('syncExceptions').doc(excId).get()).data()?.status, 'resolved');

      // 5. Paginated sweepScheduledIntegrationSyncs visits all connected accounts across multiple pages:
      for (let idx = 1; idx <= 4; idx++) {
        await upsertIntegrationConnection(db as unknown as Firestore, {
          connectionId: `intconn_page_${idx}`, workspaceId, actorUid: owner.uid, provider: 'stripe',
          displayName: `Stripe Account ${idx}`, credentials: { accessToken: `sk_page_${idx}_0000` }, now: () => now,
        });
      }
      const sweepSummary = await sweepScheduledIntegrationSyncs(db as unknown as Firestore, {
        batchSize: 2,
        now: () => now,
      });
      assert.ok(sweepSummary.scanned >= 5, `expected paginated sweep to visit >=5 connections, got ${sweepSummary.scanned}`);
    } finally {
      unregStripeSync();
    }

    // 6. Metadata-free updates cycle Alpha -> Beta -> Alpha -> Beta and actually persist each transition:
    const runNoMeta = (name: string) =>
      ingestExternalRecordViaCommand({
        db: db as unknown as Firestore, workspaceId, actorUser: owner, connectionId: stripeConn.id,
        provider: 'stripe', entityType: 'customer', externalId: 'cus_no_meta_1',
        commandName: 'customer.create', input: { customer: { name } },
        onExistingLink: existing => ({ commandName: 'customer.update', input: { id: existing.internalId, data: { name } } }),
        now: () => now,
      });
    const stepStatuses: string[] = [];
    let lastInternalId = '';
    for (const name of ['Alpha Co', 'Beta Co', 'Alpha Co', 'Beta Co']) {
      const step = await runNoMeta(name);
      stepStatuses.push(step.status);
      if ('internalId' in step) lastInternalId = step.internalId;
    }
    assert.deepEqual(stepStatuses, ['imported', 'updated', 'updated', 'updated']);
    assert.equal((await db.collection('customers').doc(lastInternalId).get()).data()?.name, 'Beta Co');
    assert.equal((await runNoMeta('Beta Co')).status, 'skipped_unchanged');

    // 7. In-flight Shopify webhook returns 409 (not 202) while running, so provider retries after crash recover cleanly:
    const whConn = await upsertIntegrationConnection(db as unknown as Firestore, {
      connectionId: 'intconn_wh_inflight', workspaceId, actorUid: owner.uid, provider: 'shopify',
      displayName: 'Shopify Inflight Test', credentials: { webhookSecret: 'whsec_inflight_test_9999' }, now: () => now,
    });
    let releaseWh: (() => void) | undefined;
    const whBlocked = new Promise<void>(resolve => { releaseWh = resolve; });
    let whAttempt = 0;
    const unregInflightWh = registerInboundWebhookProcessor('shopify', async () => {
      if (++whAttempt === 1) { await whBlocked; throw new Error('Transient worker crash'); }
    });
    try {
      const rawBody = Buffer.from(JSON.stringify({ id: 444555, topic: 'orders/paid' }), 'utf8');
      const sig = signShopifyWebhookPayload('whsec_inflight_test_9999', rawBody);
      const sendWh = () => handleInboundProviderWebhook({
        db: db as unknown as Firestore, provider: 'shopify', connectionId: whConn.id, rawBody,
        headers: { 'x-shopify-hmac-sha256': sig, 'x-shopify-webhook-id': 'evt_inflight_409', 'x-shopify-topic': 'orders/paid' },
        now: () => now,
      });
      const firstDelivery = sendWh();
      await new Promise<void>(resolve => { setImmediate(resolve); });
      assert.equal((await sendWh()).httpStatus, 409, 'overlapping retry must receive retryable 409, never 2xx');
      releaseWh?.();
      assert.equal((await firstDelivery).httpStatus, 500);
      assert.equal((await sendWh()).httpStatus, 200);
    } finally {
      unregInflightWh();
    }

    // 8. integration.retryexception enforces target command capacity limits (no quota bypass):
    const quotaDb = new MemoryDb();
    seedWorkspace(quotaDb, workspaceId, { name: 'Quota Capped Books', plan: 'starter', customLimits: { maxTransactions: 1 } });
    await quotaDb.collection('transactions').doc('tx-existing-1').set({ workspaceId, description: 'Existing', amount: 10, date: '2026-11-01' });
    const quotaConn = await upsertIntegrationConnection(quotaDb as unknown as Firestore, {
      connectionId: 'intconn_quota_1', workspaceId, actorUid: owner.uid, provider: 'stripe',
      displayName: 'Stripe Quota', credentials: { accessToken: 'sk_quota_1111' }, now: () => now,
    });
    const quotaIngest = await ingestExternalRecordViaCommand({
      db: quotaDb as unknown as Firestore, workspaceId, actorUser: owner, connectionId: quotaConn.id,
      provider: 'stripe', entityType: 'transaction', externalId: 'jrn_over_quota_1', externalVersion: 'v1',
      commandName: 'journal.create',
      input: { transaction: { description: 'Over quota imported entry', amount: 25, type: 'income', category: 'Sales', date: '2026-11-29' } },
      now: () => now,
    });
    assert.equal(quotaIngest.status, 'quarantined');
    const quotaRetry = await runRegisteredCommand(
      fakeRequest(owner, { id: quotaIngest.exception.id }),
      { definition: integrationRetryExceptionCommand, workspaceId, input: { id: quotaIngest.exception.id } },
      { getDb: () => quotaDb as unknown as Firestore },
    );
    assert.equal(quotaRetry.ok, false, 'retryexception must not bypass maxTransactions quota');
    assert.equal((await quotaDb.collection('syncExceptions').doc(quotaIngest.exception.id).get()).data()?.status, 'open');

    // 9. Missing onExistingLink quarantines changed linked entities rather than creating a duplicate record:
    const noUpd1 = await ingestExternalRecordViaCommand({
      db: db as unknown as Firestore, workspaceId, actorUser: owner, connectionId: stripeConn.id,
      provider: 'stripe', entityType: 'customer', externalId: 'cus_create_only_1',
      commandName: 'customer.create', input: { customer: { name: 'First Only' } }, now: () => now,
    });
    assert.equal(noUpd1.status, 'imported');
    const noUpd2 = await ingestExternalRecordViaCommand({
      db: db as unknown as Firestore, workspaceId, actorUser: owner, connectionId: stripeConn.id,
      provider: 'stripe', entityType: 'customer', externalId: 'cus_create_only_1',
      commandName: 'customer.create', input: { customer: { name: 'Changed Without Update Handler' } }, now: () => now,
    });
    assert.equal(noUpd2.status, 'quarantined');

    // 10. Corrupted vault record in sweepScheduledIntegrationSyncs is isolated so healthy accounts still sync:
    const sweepDb = new IntegrationTestDb();
    seedWorkspace(sweepDb, workspaceId);
    await sweepDb.collection('integrationConnections').doc('intconn_000_broken').set({
      id: 'intconn_000_broken', workspaceId, provider: 'stripe', displayName: 'Broken Vault',
      status: 'connected', encryptedCredentials: 'not-valid-ciphertext', credentialLastFour: '0000',
      scopes: [], syncCursor: null, lastSyncedAt: null, lastError: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
    });
    await upsertIntegrationConnection(sweepDb as unknown as Firestore, {
      connectionId: 'intconn_999_healthy', workspaceId, actorUid: owner.uid, provider: 'stripe',
      displayName: 'Healthy Vault', credentials: { accessToken: 'sk_healthy_9999' }, now: () => now,
    });
    const unregSweep = registerIntegrationSyncAdapter('stripe', {
      async pullPage() { return { records: [], nextCursor: 'ok_cur', hasMore: false }; },
    });
    try {
      const isolated = await sweepScheduledIntegrationSyncs(sweepDb as unknown as Firestore, { now: () => now });
      assert.equal(isolated.scanned, 2);
      assert.equal(isolated.synced, 1, 'healthy connection still syncs after earlier connection throws');

      // 11. Quarantined update on a linked entity retries via stored retryTarget without fetchEntity:
      const updQuarantined = await ingestExternalRecordViaCommand({
        db: db as unknown as Firestore, workspaceId, actorUser: owner, connectionId: stripeConn.id,
        provider: 'stripe', entityType: 'customer', externalId: 'cus_no_meta_1',
        commandName: 'customer.create', input: { customer: { name: '' } },
        onExistingLink: existing => ({ commandName: 'customer.update', input: { id: existing.internalId, data: { name: '' } } }),
        now: () => now,
      });
      assert.equal(updQuarantined.status, 'quarantined');
      await db.collection('syncExceptions').doc(updQuarantined.exception.id).set({
        ...((await db.collection('syncExceptions').doc(updQuarantined.exception.id).get()).data() ?? {}),
        retryTarget: {
          commandName: 'customer.update',
          input: { id: lastInternalId, data: { name: 'Delta Stored Retry Co' } },
          contentHash: 'hash_delta_stored_retry',
          isExistingLinkUpdate: true,
        },
      });
      const storedUpdRetry = await runRegisteredCommand(
        fakeRequest(owner, { id: updQuarantined.exception.id }),
        { definition: integrationRetryExceptionCommand, workspaceId, input: { id: updQuarantined.exception.id } },
        deps,
      );
      assert.equal(storedUpdRetry.ok, true, 'stored update retryTarget succeeds without fetchEntity');
      assert.equal((await db.collection('customers').doc(lastInternalId).get()).data()?.name, 'Delta Stored Retry Co');
    } finally {
      unregSweep();
    }
  });
});

