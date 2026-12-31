/**
 * #1228 (2/4): the developer-API routes share one way to pick and check the workspace (`authorizedWorkspace`):
 * the query/body names it, else the API key's own workspace; none at all is a 400 with the route's message; a
 * key scoped to one workspace can never act on another, whatever the request names; a stranger is refused.
 */
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type express from 'express';

const dbUrl = process.env.LF_TEST_DATABASE_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;

function fakeRes() {
  const sent: { status?: number; body?: unknown } = {};
  const res = { status(code: number) { sent.status = code; return res; }, json(body: unknown) { sent.body = body; return res; } } as unknown as express.Response;
  return { res, sent };
}
const req = (user: Record<string, unknown>, query: Record<string, unknown> = {}, body: Record<string, unknown> = {}) =>
  ({ user, query, body } as unknown as express.Request);

describe('#1228: developer API workspace resolution', () => {
  test('no workspace named and no scoped key: 400 with the route\'s own message, nothing read', async () => {
    const { authorizedWorkspace } = await import('../server/routes/developerApiRoutes');
    const { res, sent } = fakeRes();
    assert.equal(await authorizedWorkspace(req({ uid: 'u1' }), res, 'query', 'Missing workspaceId query parameters'), null);
    assert.equal(sent.status, 400);
    assert.match(JSON.stringify(sent.body), /Missing workspaceId query parameters/);
  });

  test('a key scoped to workspace A is refused for workspace B, from the query or the body', async () => {
    const { authorizedWorkspace } = await import('../server/routes/developerApiRoutes');
    const key = { uid: 'u1', developerWorkspaceId: 'ws_a', usedApiKeyId: 'lf_id_ws_a_x' };
    await assert.rejects(authorizedWorkspace(req(key, { workspaceId: 'ws_b' }), fakeRes().res, 'query', 'x'), /scoped strictly to workspace ws_a/);
    await assert.rejects(authorizedWorkspace(req(key, {}, { workspaceId: 'ws_b' }), fakeRes().res, 'body', 'x'), /scoped strictly to workspace ws_a/);
  });

  describe('against the database', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
    const ws = `ws_1228_${crypto.randomBytes(4).toString('hex')}`;
    after(async () => {
      const { getDb } = await import('../server/db/firestore');
      await getDb().pool.query('delete from public."workspaces" where id = $1', [ws]);
      await getDb().terminate();
    });

    test('a scoped key that names nothing acts on its own workspace; a stranger naming it is refused', async () => {
      const { getDb } = await import('../server/db/firestore');
      const { authorizedWorkspace } = await import('../server/routes/developerApiRoutes');
      await getDb().collection('workspaces').doc(ws).set({ uid: 'owner-1', name: '1228', members: ['owner-1'], roles: {} });
      assert.equal(await authorizedWorkspace(req({ uid: 'owner-1', developerWorkspaceId: ws, usedApiKeyId: 'k' }), fakeRes().res, 'body', 'x'), ws);
      await assert.rejects(authorizedWorkspace(req({ uid: 'stranger' }, { workspaceId: ws }), fakeRes().res, 'query', 'x'), /not a member/);
    });
  });
});
