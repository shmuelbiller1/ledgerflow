/**
 * Access given to an address before its account exists (owner, 24 Dec), on the real server: it waits, gives nothing while it
 * waits, and is the person's at the first sign-in with a confirmed address. Thirty days count from that sign-in.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { workspaceBillingBypassed } from '../server/services/platformGrantService';
import { claimWaitingGrant } from '../server/services/waitingGrants';

type Row = Record<string, unknown>;
const GRANTS = '/api/v1/admin/platform-grants';

describe('access that waits for an account', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex'), admin = crypto.randomUUID(), people: string[] = [admin];
  const at = (name: string) => `${name}.${tag}@example.test`;
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let server: Server | undefined, base = '', adminToken = '', env: Record<string, string | undefined> = {};
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const answer = await callApi(base, method, path, { token, body });
    return { status: answer.status, data: (answer.json as { data?: Row })?.data as Row, message: String((answer.json as Row)?.message ?? '') };
  };
  const newAccount = async (email: string, confirmed = true) => {
    const uid = crypto.randomUUID();
    people.push(uid);
    await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, $3, '{"provider":"password"}'::jsonb)`, [uid, email, confirmed ? new Date() : null]);
    return { uid, token: await signTestJwt({ uid, email, aal: 'aal2', appMetadata: {} }) };
  };
  const run = (name: string, token: string, input: Row) => call('POST', `/api/v1/commands/${name}`, token, { input });
  const give = async (email: string, more: Row = {}) => {
    const body = { email, kind: 'tester', scope: 'all_owned_workspaces', ...more };
    const preview = await call('POST', `${GRANTS}/preview`, adminToken, body);
    assert.equal(preview.status, 200, preview.message);
    return { preview: preview.data, answer: await call('POST', GRANTS, adminToken, { ...body, reason: 'Asked to try the program', previewId: preview.data.previewId }) };
  };
  const stored = async (email: string) => (await db.collection('platformGrants').where('email', '==', email).get()).docs.map(d => d.data() as Row);

  before(async () => {
    env = useLiveApiEnv('waiting-access');
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{"admin":true,"role":"admin"}'::jsonb)`, [admin, at('admin')]);
    await db.collection('admins').doc(admin).set({ uid: admin, email: at('admin'), isAdmin: true });
    adminToken = await signTestJwt({ uid: admin, email: at('admin'), aal: 'aal2', authTimeOffsetSec: 0, appMetadata: { admin: true, role: 'admin' } });
    ({ server, base } = await listenOnRandomPort(await createApp()));
  });
  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query(`delete from public."platformGrants" where data->>'email' like $1`, [`%.${tag}@example.test`]);
      for (const [table, field] of [['workspaces', "data->>'uid'"], ['users', 'id'], ['admins', 'id']]) await db.pool.query(`delete from public."${table}" where ${field} = any($1::text[])`, [people]);
      await db.pool.query(`delete from public."auditLogs" where data->>'uid' = any($1::text[])`, [people]);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [people]);
      await db.terminate();
    }
    restoreEnv(env);
  });

  test('it starts by itself at the first sign-in, and covers the first business', async () => {
    const email = at('new.tester');
    const { preview, answer } = await give(email.toUpperCase(), { durationDays: 30 });
    assert.deepEqual([preview.ok, preview.noAccountYet], [true, true]);
    assert.equal(answer.status, 200, answer.message);
    assert.deepEqual((await stored(email)).map(g => [g.status, g.uid, g.durationDays, g.expiresAt]), [['waiting', '', 30, null]]);
    const list = (await call('GET', GRANTS, adminToken)).data as unknown as Row[];
    assert.ok(list.some(g => g.email === email && g.status === 'waiting'), 'the administrator sees it waiting');

    const person = await newAccount(email);
    assert.equal((await run('user.provision', person.token, {})).status, 200);
    const [grant, ...others] = await stored(email);
    assert.deepEqual([others.length, grant.status, grant.uid, (grant.grantedBy as Row).uid], [0, 'active', person.uid, admin]);
    const days = (Date.parse(String(grant.expiresAt)) - Date.parse(String(grant.grantedAt))) / 86_400_000;
    assert.ok(Math.abs(days - 30) < 0.01, `30 days from the first sign-in, not from the button: ${days}`);

    const made = await run('workspace.create', person.token, { name: 'Fern Studio', currency: 'EUR', personal: true });
    assert.equal(made.status, 200, made.message);
    const [ws] = (await db.collection('workspaces').where('uid', '==', person.uid).get()).docs;
    assert.equal(await workspaceBillingBypassed(db, ws.data(), ws.id), true);
    await run('user.provision', person.token, {});
    assert.equal((await stored(email)).length, 1, 'signing in again gives nothing twice');
  });

  test('an address nobody confirmed gets nothing, and the access goes on waiting', async () => {
    const email = at('unconfirmed');
    assert.equal((await give(email)).answer.status, 200);
    const person = await newAccount(email, false);
    await run('user.provision', person.token, {});
    await db.runTransaction(t => claimWaitingGrant(db, t, { uid: person.uid, email, emailConfirmed: false }));
    assert.deepEqual((await stored(email)).map(g => [g.status, g.uid]), [['waiting', '']]);
  });

  test('one waits for an address; it can be cancelled, and then gives nothing', async () => {
    const email = at('cancelled');
    assert.equal((await give(email)).answer.status, 200);
    assert.equal((await give(email)).answer.status, 409, 'a second one is refused');
    const [row] = await stored(email);
    assert.equal((await call('POST', `${GRANTS}/${String(row.id)}/revoke`, adminToken, { reason: 'Wrong address typed' })).status, 200);
    const person = await newAccount(email);
    await run('user.provision', person.token, {});
    assert.deepEqual((await stored(email)).map(g => [g.status, g.uid]), [['revoked', '']]);
  });

  test('a fixed end that passed while it waited gives nothing', async () => {
    const email = at('late');
    assert.equal((await give(email, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() })).answer.status, 200);
    const person = await newAccount(email);
    await db.runTransaction(t => claimWaitingGrant(db, t, { uid: person.uid, email, emailConfirmed: true }, new Date(Date.now() + 2 * 86_400_000)));
    assert.deepEqual((await stored(email)).map(g => [g.status, g.uid]), [['expired', '']]);
  });

  test('credits given with it are in the first business', async () => {
    const email = at('credits'), { assistantUsage } = await import('../server/middleware/planCapacity');
    assert.equal((await give(email, { aiCredits: 5_000 })).answer.status, 200);
    const person = await newAccount(email);
    await run('user.provision', person.token, {});
    await run('workspace.create', person.token, { name: 'Moss Studio', currency: 'EUR', personal: true });
    const [ws] = (await db.collection('workspaces').where('uid', '==', person.uid).get()).docs;
    const usage = await assistantUsage(db, ws.id, ws.data());
    assert.deepEqual([usage?.credits?.included, usage?.credits?.granted], [250, 5_000]);
  });

  test('the same request twice is one; a different or cancelled one does not come back', async () => {
    const email = at('retry'), operationId = `retry-${tag}-0001`;
    const body = { email, kind: 'tester', scope: 'all_owned_workspaces', durationDays: 7 };
    const previewId = async (input: Row) => (await call('POST', `${GRANTS}/preview`, adminToken, input)).data.previewId;
    const send = async (input: Row, id?: string) => (await call('POST', GRANTS, adminToken, { ...input, reason: 'Asked to try the program', operationId, previewId: id ?? await previewId(input) })).status;
    assert.deepEqual([await send(body), await send(body)], [200, 200]);
    assert.equal(await send({ email, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces' }), 409);
    const id = String((await stored(email))[0].id), cancel = () => call('POST', `${GRANTS}/${id}/revoke`, adminToken, { reason: 'Wrong address typed', operationId: `cancel-${tag}-0001` });
    assert.deepEqual([(await cancel()).status, (await cancel()).status], [200, 200]);
    assert.equal(await send(body), 409);
    assert.deepEqual((await stored(email)).map(g => g.status), ['revoked']);
    // an id that already made another grant does not stand in for a preview
    assert.equal(await send({ ...body, email: at('retry2') }, 'garbage'), 409);
    assert.equal((await stored(at('retry2'))).length, 0);
  });

  test('a sign-in from before a change of address does not get what waits for the old address', async () => {
    const email = at('moved');
    assert.equal((await give(email)).answer.status, 200);
    const person = await newAccount(at('moved.away'));
    const old = await signTestJwt({ uid: person.uid, email, aal: 'aal2', appMetadata: {} });
    await run('user.provision', old, {});
    assert.deepEqual((await stored(email)).map(g => [g.status, g.uid]), [['waiting', '']]);
  });

  test('access given directly later leaves nothing waiting', async () => {
    const email = at('direct');
    assert.equal((await give(email)).answer.status, 200);
    const person = await newAccount(email);
    assert.equal((await give(email)).answer.status, 200);
    await run('user.provision', person.token, {});
    assert.deepEqual((await stored(email)).filter(g => g.status !== 'revoked').map(g => [g.status, g.uid]), [['active', person.uid]]);
  });

  test('only an administrator gives it', async () => {
    const person = await newAccount(at('curious'));
    assert.equal((await call('POST', `${GRANTS}/preview`, person.token, { email: at('friend'), kind: 'tester', scope: 'all_owned_workspaces' })).status, 403);
  });
});
