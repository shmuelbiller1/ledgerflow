/**
 * SEC-13 server follow-up (AI #4, from AI #2's #1212 report):
 *   - GET /api/v1/status (`apiStatusRoutes.ts`)
 *   - POST /api/v1/ledger/match (`ledgerMatchRoutes.ts`)
 *   - POST /api/v1/forensics/anomaly-scan (`labelingRoutes.ts`)
 *
 * Verifies over real Express HTTP (real `apiAuthenticate`, `authenticate`, `authorizeWorkspace`):
 *   1. Cross-workspace caller receives 403 (never 500)
 *   2. Non-existent workspaceId receives 403 (never 500, no workspace-existence oracle)
 *   3. Read-only viewer on POST mutation routes receives 403 (never 500)
 *   4. Unexpected internal database error returns generic 500 without echoing internal error strings (#827 / SEC-0c)
 *   5. Authorized workspace callers succeed with 200
 */
import test, { after, before, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { TestSignIn } from './helpers/testSignIn';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13followup.supabase.co';
process.env.SESSION_SECRET ||= 'sec13followup-session-secret-32chars!!';

import { Firestore } from '../server/db/firestore';
import { registerApiStatusRoutes } from '../server/routes/apiStatusRoutes';
import { registerLedgerMatchRoutes } from '../server/routes/ledgerMatchRoutes';
import { registerLabelingRoutes } from '../server/routes/labelingRoutes';
import type { ServerContext } from '../server/http/serverKit';

async function mintAnonJwt(uid: string): Promise<string> {
  const configuredDbUrl = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (configuredDbUrl.startsWith('postgres')) {
    try {
      const { getDb } = await import('../server/db/firestore');
      await getDb().pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do update set email_confirmed_at = now()`,
        [uid, `${uid}@sec13.test`],
      );
    } catch { /* no usable database: the claims fast path is the only path */ }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return new TestSignIn({
    is_anonymous: true,
    email_verified: true,
    aal: 'aal2',
    role: 'authenticated',
    auth_time: nowSec,
    amr: [{ method: 'password', timestamp: nowSec }],
    app_metadata: { provider: 'anonymous' },
  })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign();
}

describe('SEC-13 follow-up: workspace authz refusals answer 403 and 500s do not leak internals', () => {
  const ownerA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  let tokOwnerA = '';
  let tokViewerA = '';
  let throwDbFault = false;
  let server: Server;
  let baseUrl = '';
  let restoreCollection: (() => void) | undefined;

  const workspaces: Record<string, Record<string, unknown>> = {
    ws_alpha: {
      id: 'ws_alpha',
      uid: ownerA,
      name: 'Alpha Books',
      currency: 'USD',
      members: [ownerA, viewerA],
      roles: { [ownerA]: 'owner', [viewerA]: 'viewer' },
    },
    ws_bravo: {
      id: 'ws_bravo',
      uid: ownerB,
      name: 'Bravo Secret Workspace',
      currency: 'JPY',
      members: [ownerB],
      roles: { [ownerB]: 'owner' },
    },
  };

  function makeQuery(collectionName: string) {
    const q = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      get: async () => {
        if (throwDbFault && collectionName !== 'workspaces') {
          throw new Error('PG_INTERNAL_SECRET_CONNECTION_STRING_LEAK_5432');
        }
        return { docs: [] };
      },
    };
    return q;
  }

  before(async () => {
    tokOwnerA = await mintAnonJwt(ownerA);
    tokViewerA = await mintAnonJwt(viewerA);

    const tracker = mock.method(
      Firestore.prototype,
      'collection',
      function stubCollection(name: string) {
        return {
          ...makeQuery(name),
          doc(id: string) {
            return {
              async get() {
                if (throwDbFault && name !== 'workspaces') {
                  throw new Error('PG_INTERNAL_SECRET_CONNECTION_STRING_LEAK_5432');
                }
                const row = name === 'workspaces' ? workspaces[id] : undefined;
                return {
                  id,
                  exists: Boolean(row),
                  data: () => row,
                };
              },
            };
          },
        } as unknown as ReturnType<Firestore['collection']>;
      },
    );
    restoreCollection = () => tracker.mock.restore();

    const app = express();
    app.use(express.json());
    const passLimiter = ((_req: express.Request, _res: express.Response, next: express.NextFunction) => next()) as unknown as ServerContext['matchLimiter'];
    const ctx = { matchLimiter: passLimiter } as ServerContext;
    registerApiStatusRoutes(app, ctx);
    registerLedgerMatchRoutes(app, ctx);
    registerLabelingRoutes(app, ctx);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    restoreCollection?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  async function call(method: 'GET' | 'POST', path: string, token?: string, body?: Record<string, unknown>) {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
      headers['X-LedgerFlow-Request'] = '1';
    }
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
  }

  test('GET /api/v1/status answers 403 for cross-workspace and missing workspace, 200 for member', async () => {
    assert.equal((await call('GET', '/api/v1/status?workspaceId=ws_alpha')).status, 401);

    const cross = await call('GET', '/api/v1/status?workspaceId=ws_bravo', tokOwnerA);
    assert.equal(cross.status, 403);
    assert.equal(cross.text.includes('Bravo Secret'), false);

    const missing = await call('GET', '/api/v1/status?workspaceId=ws_does_not_exist', tokOwnerA);
    assert.equal(missing.status, 403);

    const allowed = await call('GET', '/api/v1/status?workspaceId=ws_alpha', tokViewerA);
    assert.equal(allowed.status, 200);
    assert.equal((allowed.json.metadata as { name?: string })?.name, 'Alpha Books');
  });

  test('POST /api/v1/ledger/match answers 403 for cross-workspace, missing workspace, and read-only viewer; 200 for owner; sanitized 500 on fault', async () => {
    assert.equal((await call('POST', '/api/v1/ledger/match', undefined, { workspaceId: 'ws_alpha', descriptions: ['Coffee'] })).status, 401);
    assert.equal((await call('POST', '/api/v1/ledger/match', tokOwnerA, { workspaceId: 'ws_bravo', descriptions: ['Coffee'] })).status, 403);
    assert.equal((await call('POST', '/api/v1/ledger/match', tokOwnerA, { workspaceId: 'ws_missing', descriptions: ['Coffee'] })).status, 403);
    assert.equal((await call('POST', '/api/v1/ledger/match', tokViewerA, { workspaceId: 'ws_alpha', descriptions: ['Coffee'] })).status, 403);

    const ok = await call('POST', '/api/v1/ledger/match', tokOwnerA, { workspaceId: 'ws_alpha', descriptions: ['Coffee'] });
    assert.equal(ok.status, 200);

    throwDbFault = true;
    try {
      const fault = await call('POST', '/api/v1/ledger/match', tokOwnerA, { workspaceId: 'ws_alpha', descriptions: ['Coffee'] });
      assert.equal(fault.status, 500);
      assert.equal(fault.text.includes('PG_INTERNAL_SECRET'), false, 'internal error message must never echo to caller');
    } finally {
      throwDbFault = false;
    }
  });

  test('POST /api/v1/forensics/anomaly-scan answers 403 for cross-workspace, missing workspace, and read-only viewer; 200 for owner; sanitized 500 on fault', async () => {
    assert.equal((await call('POST', '/api/v1/forensics/anomaly-scan', undefined, { workspaceId: 'ws_alpha' })).status, 401);
    assert.equal((await call('POST', '/api/v1/forensics/anomaly-scan', tokOwnerA, { workspaceId: 'ws_bravo' })).status, 403);
    assert.equal((await call('POST', '/api/v1/forensics/anomaly-scan', tokOwnerA, { workspaceId: 'ws_missing' })).status, 403);
    assert.equal((await call('POST', '/api/v1/forensics/anomaly-scan', tokViewerA, { workspaceId: 'ws_alpha' })).status, 403);

    const ok = await call('POST', '/api/v1/forensics/anomaly-scan', tokOwnerA, { workspaceId: 'ws_alpha' });
    assert.equal(ok.status, 200);

    throwDbFault = true;
    try {
      const fault = await call('POST', '/api/v1/forensics/anomaly-scan', tokOwnerA, { workspaceId: 'ws_alpha' });
      assert.equal(fault.status, 500);
      assert.equal(fault.text.includes('PG_INTERNAL_SECRET'), false, 'internal error message must never echo to caller');
    } finally {
      throwDbFault = false;
    }
  });
});
