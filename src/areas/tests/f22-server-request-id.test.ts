import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { errorReference } from '../lib/utils';
import type { RequestUser } from '../server/auth/requestUser';
import { requestContext } from '../server/http/requestContext';
import { handleApiError, responseRequestId, sendError } from '../server/http/serverKit';
import { executeCommand } from '../server/utils/commandExecutor';
import { executeLegacyCommand } from '../areas/accounting/server/legacyCommand';
import { MemoryDb, recordingCommand, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';

const testCommand = recordingCommand({ runs: 0, previews: 0, afterCommit: 0, audits: 0 }, 'demo.f22');

describe('F-22 server half: requestId echoed in JSON error bodies and surfaced by runCommand', () => {
  let server: Server;
  let origin = '';
  const db = new MemoryDb();

  before(async () => {
    seedWorkspace(db, 'ws-owner', {
      uid: 'u-owner',
      members: ['u-owner'],
      roles: { 'u-owner': 'owner' },
    });

    const app = express();
    app.use(requestContext());
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-test-uid') || 'u-owner';
      const user: RequestUser = { uid, email: `${uid}@example.test`, emailVerified: true };
      Object.assign(req, { user });
      next();
    });

    app.post('/kit-validation', (_req, res) => {
      sendError(res, 'Tax rate is missing', 422, { field: 'taxRate' });
    });

    app.post('/kit-refusal', (_req, res) => {
      sendError(res, 'Internal failure', 500, 'Unauthorized: You are not a member of this workspace.');
    });

    app.post('/kit-credits', (_req, res) => {
      sendError(res, 'PAYMENT_REQUIRED: compute credits exhausted', 500);
    });

    app.post('/kit-api-error', (_req, res) => {
      handleApiError(res, Object.assign(new Error('ALREADY_EXISTS: invoice number'), { code: 6 }));
    });

    app.post('/cmd-registered', async (req, res) => {
      await executeCommand(
        req,
        res,
        {
          definition: testCommand,
          workspaceId: String(req.body?.workspaceId || 'ws-owner'),
          input: req.body?.input,
          ...(req.body?.legacy ? {
            legacyRoute: true,
            formatResponse: outcome => (outcome.ok ? { status: 200, body: outcome.data } : { status: outcome.status, body: { error: outcome.message } }),
          } : {}),
        },
        runnerDependencies(db),
      );
    });

    app.post('/cmd-legacy-missing-ws', async (req, res) => {
      await executeLegacyCommand(req, res, '', 'TEST_LEGACY', async () => ({ ok: true }));
    });

    const frozenFailure = Object.freeze({ status: 'error', message: 'Could not read the balances' });
    app.get('/raw-500-frozen', (_req, res) => {
      res.status(500).json(frozenFailure);
    });

    app.get('/raw-500-explicit', (_req, res) => {
      res.status(500).json({ error: 'Upstream failed', requestId: 'explicit-upstream-id' });
    });

    app.get('/raw-400-array', (_req, res) => {
      res.status(400).json(['issue-1', 'issue-2']);
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('sendError and handleApiError echo x-request-id in JSON error bodies across direct, mapped, and refusal statuses', async () => {
    const cases: Array<{ path: string; headerId?: string; expectedStatus: number; expectedMessage: RegExp }> = [
      { path: '/kit-validation', headerId: 'req-client-trace-01', expectedStatus: 422, expectedMessage: /Tax rate is missing/ },
      { path: '/kit-refusal', headerId: 'req-refusal-403', expectedStatus: 403, expectedMessage: /^Forbidden$/ },
      { path: '/kit-credits', headerId: 'req-credits-402', expectedStatus: 402, expectedMessage: /Payment required/ },
      { path: '/kit-api-error', expectedStatus: 409, expectedMessage: /Conflict:/ },
      { path: '/kit-validation', headerId: 'unsafe space!@#', expectedStatus: 422, expectedMessage: /Tax rate is missing/ },
    ];

    for (const c of cases) {
      const res = await fetch(`${origin}${c.path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(c.headerId ? { 'x-request-id': c.headerId } : {}),
        },
        body: '{}',
      });
      assert.equal(res.status, c.expectedStatus, c.path);
      const headerRequestId = res.headers.get('x-request-id');
      assert.ok(headerRequestId && headerRequestId.trim().length > 0, 'x-request-id header emitted');
      if (c.headerId && !c.headerId.includes(' ')) {
        assert.equal(headerRequestId, c.headerId);
      } else {
        assert.match(headerRequestId, /^[0-9a-f-]{36}$/i, 'missing or unsafe inbound header mints a fresh UUID requestId');
      }
      const body = (await res.json()) as { status: string; message: string; requestId?: string };
      assert.equal(body.status, 'error');
      assert.match(body.message, c.expectedMessage);
      assert.equal(body.requestId, headerRequestId, `${c.path} JSON body carries matching requestId`);
    }
  });

  test('executeCommand and executeLegacyCommand attach requestId to validation, authorization, legacy-formatted, and workspace errors', async () => {
    const checks: Array<{ path: string; uid?: string; body: Record<string, unknown>; reqId: string; status: number }> = [
      { path: '/cmd-registered', body: { workspaceId: 'ws-owner', input: { workspaceId: 'ws-owner', value: 123 } }, reqId: 'req-zod-400', status: 400 },
      { path: '/cmd-registered', uid: 'u-stranger', body: { workspaceId: 'ws-owner', input: { workspaceId: 'ws-owner', value: 'ok' } }, reqId: 'req-authz-403', status: 403 },
      { path: '/cmd-registered', uid: 'u-stranger', body: { workspaceId: 'ws-owner', input: { workspaceId: 'ws-owner', value: 'ok' }, legacy: true }, reqId: 'req-legacy-fmt-403', status: 403 },
      { path: '/cmd-legacy-missing-ws', body: {}, reqId: 'req-legacy-ws-400', status: 400 },
    ];

    for (const item of checks) {
      const res = await fetch(`${origin}${item.path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': item.reqId,
          ...(item.uid ? { 'x-test-uid': item.uid } : {}),
        },
        body: JSON.stringify(item.body),
      });
      assert.equal(res.status, item.status, item.reqId);
      const json = (await res.json()) as Record<string, unknown>;
      assert.equal(json.requestId, item.reqId, `${item.reqId} echoed in JSON error payload`);
    }

    // Successful command responses stay untouched (no extraneous error fields)
    const okRes = await fetch(`${origin}/cmd-registered`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-ok-200' },
      body: JSON.stringify({ workspaceId: 'ws-owner', input: { workspaceId: 'ws-owner', value: 'clean' } }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as Record<string, unknown>;
    assert.equal(okJson.status, 'success');
    assert.equal(okJson.requestId, undefined);
  });

  test('responseRequestId normalizes array/blank headers and errorReference reads echoed body requestId', async () => {
    const res = await fetch(`${origin}/kit-validation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-live-e2e-77' },
      body: '{}',
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { message: string; requestId?: string };
    assert.equal(body.requestId, 'req-live-e2e-77');
    assert.equal(errorReference(Object.assign(new Error(body.message), { requestId: body.requestId })), 'req-live-e2e-77');

    assert.equal(responseRequestId(null), undefined);
    assert.equal(responseRequestId({ getHeader: () => ['req-array-01', 'req-array-02'] }), 'req-array-01');
    assert.equal(responseRequestId({ getHeader: () => '   ' }), undefined);
  });

  test('requestContext attaches requestId to raw res.status(>=400).json object payloads without mutating frozen inputs, arrays, or explicit requestId', async () => {
    const rawRes = await fetch(`${origin}/raw-500-frozen`, {
      headers: { 'x-request-id': 'req-raw-balance-500' },
    });
    assert.equal(rawRes.status, 500);
    assert.equal(rawRes.headers.get('x-request-id'), 'req-raw-balance-500');
    const rawBody = (await rawRes.json()) as { status: string; message: string; requestId?: string };
    assert.equal(rawBody.message, 'Could not read the balances');
    assert.equal(rawBody.requestId, 'req-raw-balance-500');

    const explicitRes = await fetch(`${origin}/raw-500-explicit`, {
      headers: { 'x-request-id': 'req-outer-trace-01' },
    });
    assert.equal(explicitRes.status, 500);
    const explicitBody = (await explicitRes.json()) as { error: string; requestId?: string };
    assert.equal(explicitBody.requestId, 'explicit-upstream-id', 'existing requestId in body is preserved');

    const arrRes = await fetch(`${origin}/raw-400-array`, {
      headers: { 'x-request-id': 'req-arr-400' },
    });
    assert.equal(arrRes.status, 400);
    assert.deepEqual(await arrRes.json(), ['issue-1', 'issue-2']);
  });
});
