process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';

/**
 * #1319 Phase 0 (the trust defects from the #1316 audit), each proved here against the code that had the defect:
 * - L4: a staged `FIELD_ENCRYPTION_KEY_V3_PENDING` no longer becomes "v3"; a missing current key is a clear error.
 * - L2: the inbound-webhook dedupe key comes from the signed body, never from an unsigned header id.
 * - L5: the Gmail sign-in return address must be this app's own origin (localhost only outside production).
 * - M2 (server half): `dateOrder=auto` reads month-first evidence too, so 03/14/2026 is not called ambiguous.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { currentEncryptKey, currentKeyVersion } from '../services/encryptionKeyring';
import { SecurityService } from '../services/securityService';
import type { Firestore } from '../server/db/firestore';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import {
  handleInboundProviderWebhook,
  registerInboundWebhookProcessor,
  signInboundWebhookPayload,
  signShopifyWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import { assertSafeCallbackUrl } from '../server/integrations/gmailComposioService';
import { detectDateOrder } from '../server/routes/logsUploadRoutes';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const saved = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const KEY = 'k'.repeat(48);

describe('#1316 L4: only an exact FIELD_ENCRYPTION_KEY_V<N> name is a key version', () => {
  test('a staged _PENDING variable does not make v3 current, and writes keep working on v2', () => {
    withEnv({ FIELD_ENCRYPTION_KEY: KEY, FIELD_ENCRYPTION_KEY_V3: undefined, FIELD_ENCRYPTION_KEY_V3_PENDING: 'p'.repeat(48) }, () => {
      assert.equal(currentKeyVersion(), 2);
      const blob = SecurityService.encryptSensitiveField('bank-token');
      assert.ok(blob.startsWith('enc:v2:'), blob.slice(0, 8));
      assert.equal(SecurityService.decryptSensitiveField(blob), 'bank-token');
    });
  });

  test('other look-alike names are ignored too', () => {
    withEnv({ FIELD_ENCRYPTION_KEY: KEY, FIELD_ENCRYPTION_KEY_V4_OLD: 'x'.repeat(48), FIELD_ENCRYPTION_KEY_V5X: 'y'.repeat(48) }, () => {
      assert.equal(currentKeyVersion(), 2);
    });
  });

  test('a real V3 still wins', () => {
    withEnv({ FIELD_ENCRYPTION_KEY: KEY, FIELD_ENCRYPTION_KEY_V3: 'm'.repeat(48) }, () => {
      assert.equal(currentKeyVersion(), 3);
      assert.equal(currentEncryptKey().version, 3);
    });
  });

  test('a current version whose secret is missing is a clear configuration error, not a cipher crash', () => {
    // v2 is read from FIELD_ENCRYPTION_KEY, so a lone FIELD_ENCRYPTION_KEY_V2 names a version with no secret
    withEnv({ FIELD_ENCRYPTION_KEY: undefined, FIELD_ENCRYPTION_KEY_V2: KEY, FIELD_ENCRYPTION_KEY_V3: undefined }, () => {
      assert.throws(() => currentEncryptKey(), /misconfigured: key version v2 .* FIELD_ENCRYPTION_KEY is not set/);
    });
  });
});

class WebhookDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set(['integrationConnections', 'integrationInboxEvents', 'outboxEvents', 'externalEntityLinks', 'syncExceptions']);
  }
}

describe('#1316 L2: a validly signed body replayed with a new header id is the same event', () => {
  const now = new Date('2026-12-10T12:00:00.000Z');

  test('Stripe Connect routes by signed account without a URL ID and never falls back on signature failure', async () => {
    const db = new WebhookDb();
    seedWorkspace(db);
    const secret = 'whsec_platform_test';
    const legacy = 'whsec_connection_test';
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId, provider: 'stripe', displayName: 'Stripe', status: 'connected', externalAccountId: 'acct_test',
      credentials: { webhookSecret: legacy }, actorUid: owner.uid,
    });
    const previous = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    const unregister = registerInboundWebhookProcessor('stripe', async () => {});
    try {
      process.env.STRIPE_CONNECT_WEBHOOK_SECRET = secret;
      const send = (account: string, key: string, connectionId: string) => {
        const rawBody = Buffer.from(JSON.stringify({ account, id: 'evt_platform', type: 'account.updated' }));
        const ts = Math.floor(now.getTime() / 1000);
        return handleInboundProviderWebhook({
          db: db as unknown as Firestore, provider: 'stripe', connectionId, rawBody, now: () => now,
          headers: { 'x-webhook-timestamp': String(ts), 'x-webhook-signature': signInboundWebhookPayload(key, rawBody, ts) },
        });
      };
      assert.equal((await send('acct_test', legacy, conn.id)).httpStatus, 401);
      assert.equal((await send('acct_unknown', secret, conn.id)).httpStatus, 401);
      assert.equal((await send('acct_test', secret, '')).httpStatus, 200);
    } finally {
      unregister();
      if (previous === undefined) delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
      else process.env.STRIPE_CONNECT_WEBHOOK_SECRET = previous;
    }
  });

  test('generic signed webhook: a fresh x-webhook-id does not run the processor again', async () => {
    const db = new WebhookDb();
    seedWorkspace(db);
    const secret = 'whsec_generic_1234567890';
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId, provider: 'custom', displayName: 'Stripe', status: 'connected', credentials: { webhookSecret: secret }, actorUid: owner.uid,
    });
    let runs = 0;
    const unregister = registerInboundWebhookProcessor('custom', async () => { runs += 1; });
    try {
      const rawBody = Buffer.from(JSON.stringify({ type: 'payout.paid', data: { amount: 100 } }), 'utf8');
      const ts = Math.floor(now.getTime() / 1000);
      const send = (headerId: string) => handleInboundProviderWebhook({
        db: db as unknown as Firestore, provider: 'custom', connectionId: conn.id, rawBody,
        headers: { 'x-webhook-timestamp': String(ts), 'x-webhook-signature': signInboundWebhookPayload(secret, rawBody, ts), 'x-webhook-id': headerId },
        now: () => now,
      });
      assert.equal((await send('delivery-1')).httpStatus, 200);
      const replay = await send('delivery-2-forged');
      assert.equal(replay.httpStatus, 200);
      assert.equal(runs, 1, 'the replay is deduplicated by the signed body, not keyed by the unsigned header');
    } finally {
      unregister();
    }
  });

  test('Shopify: a fresh x-shopify-webhook-id is the same event; the same body under another topic is a different one', async () => {
    const db = new WebhookDb();
    seedWorkspace(db);
    const secret = 'shpss_live_secret_123456';
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId, provider: 'shopify', displayName: 'Shop', status: 'connected', credentials: { webhookSecret: secret }, actorUid: owner.uid,
    });
    const topics: string[] = [];
    const unregister = registerInboundWebhookProcessor('shopify', async (event) => { topics.push(event.eventType); });
    try {
      const rawBody = Buffer.from(JSON.stringify({ id: 'ord_7', total_price: '42.00' }), 'utf8');
      const hmac = signShopifyWebhookPayload(secret, rawBody);
      const send = (webhookId: string, topic: string) => handleInboundProviderWebhook({
        db: db as unknown as Firestore, provider: 'shopify', connectionId: conn.id, rawBody,
        headers: { 'x-shopify-hmac-sha256': hmac, 'x-shopify-webhook-id': webhookId, 'x-shopify-topic': topic, 'x-shopify-triggered-at': now.toISOString() },
        now: () => now,
      });
      await send('wh_1', 'orders/paid');
      await send('wh_forged', 'orders/paid');
      assert.equal(topics.length, 1, 'a new header id on the same signed body does not run again');
      await send('wh_2', 'orders/updated');
      assert.equal(topics.length, 2, 'Shopify sends one order body under several topics; each topic is its own event');
    } finally {
      unregister();
    }
  });
});

describe('#1316 L5: the Gmail sign-in return address is this app only', () => {
  const refused = (url: string) => assert.throws(() => assertSafeCallbackUrl(url), (err: { code?: string }) => err.code === 'INVALID_INPUT', url);

  test('the trusted origin is accepted; another HTTPS site is refused', () => {
    withEnv({ APP_URL: 'https://books.example.com', NODE_ENV: 'test' }, () => {
      assert.equal(assertSafeCallbackUrl('https://books.example.com/api-hub?gmail=return'), 'https://books.example.com/api-hub?gmail=return');
      refused('https://evil.example/api-hub');
      refused('https://books.example.com.evil.example/');
      refused('http://books.example.com/api-hub');
      refused('not a url');
    });
  });

  test('localhost is a development address only', () => {
    withEnv({ APP_URL: 'https://books.example.com', NODE_ENV: 'test' }, () => {
      assert.equal(assertSafeCallbackUrl('http://localhost:5173/api-hub'), 'http://localhost:5173/api-hub');
    });
    withEnv({ APP_URL: 'https://books.example.com', NODE_ENV: 'production' }, () => {
      refused('http://localhost:5173/api-hub');
      refused('http://127.0.0.1:3000/');
      assert.ok(assertSafeCallbackUrl('https://books.example.com/api-hub'));
    });
  });
});

describe('#1316 M2: working out the date order from the file', () => {
  test('a first part above 12 is day-first; a second part above 12 is month-first', () => {
    assert.equal(detectDateOrder(['03/04/2026', '25/04/2026']), 'day');
    assert.equal(detectDateOrder(['03/04/2026', '03/14/2026']), 'us', '14 cannot be a month, so the file is month-first');
    assert.equal(detectDateOrder([' 3-14-26 ']), 'us');
  });
  test('only both parts at or below 12 is ambiguous; no d/m dates is none', () => {
    assert.equal(detectDateOrder(['03/04/2026', '11/12/2026']), 'ambiguous');
    assert.equal(detectDateOrder(['2026-04-03', 'Mar 1 2026', '']), 'none');
    assert.equal(detectDateOrder([]), 'none');
  });
  test('day-first evidence still wins when both kinds appear, as before (the month-first rows are then refused by name)', () => {
    assert.equal(detectDateOrder(['03/14/2026', '25/04/2026']), 'day');
  });
});
