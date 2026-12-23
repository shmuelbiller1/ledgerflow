/** #1470 F09: the named-workspace freeze/approve routes refuse bad input and non-person callers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createNamedApprovalRouter } from '../server/routes/namedApprovalRoutes';

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const uid = req.header('x-test-uid');
    if (uid) (req as unknown as { user: Record<string, unknown> }).user = uid === 'api-key'
      ? { uid: 'u1', email: 'u@example.test', developerWorkspaceId: 'w1', usedApiKeyId: 'key-1' }
      : { uid, email: `${uid}@example.test` };
    next();
  });
  app.use('/api/v1/named-approvals', createNamedApprovalRouter({} as never));
  const server = app.listen(0);
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('F09 routes validate the body, require a signed-in person and refuse API keys', async () => {
  await withServer(async base => {
    const post = (path: string, body: unknown, uid?: string) => fetch(`${base}/api/v1/named-approvals${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(uid ? { 'x-test-uid': uid } : {}) }, body: JSON.stringify(body),
    });
    const freezeBody = { workspaces: [{ workspaceId: 'w1', sandboxId: 's1' }] };
    const approveBody = { decisions: [{ workspaceId: 'w1', manifestId: 'm1', groupId: 'g1' }], confirmNamedWorkspaces: ['w1'] };

    const malformed = await post('/freeze', { workspaces: [] });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json() as { code?: string }).code, 'INVALID_INPUT');

    const anonymous = await post('/freeze', freezeBody);
    assert.equal(anonymous.status, 403);
    assert.equal((await anonymous.json() as { code?: string }).code, 'PERSON_REQUIRED');

    const key = await post('/approve', approveBody, 'api-key');
    assert.equal(key.status, 403);
    assert.equal((await key.json() as { code?: string }).code, 'PERSON_REQUIRED');

    const malformedApprove = await post('/approve', { decisions: [], confirmNamedWorkspaces: [] });
    assert.equal(malformedApprove.status, 400);
  });
});
