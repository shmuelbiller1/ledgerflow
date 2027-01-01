/** #1335 A4: free access covers books opened later or not, as the administrator chooses, and the answer can be changed. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { useLiveApiEnv } from './helpers/liveApiServer';
import { grantScopeFor, setGrantLaterBooks } from '../areas/platform/server';
import { createPlatformGrant, extendPlatformGrant, revokePlatformGrant, workspaceBillingBypassed } from '../server/services/platformGrantService';
import { GrantExtendBody } from '../server/routes/adminDirectoryRoutes';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
type Db = Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

describe('free access and books opened later (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const actor = { uid: `admin_${tag}`, email: `admin.${tag}@example.test` };
  const uid = `later_${tag}`; const email = `later.${tag}@example.test`;
  const ids = ['one', 'two', 'three', 'four'].map(name => `ws_later_${name}_${tag}`);
  let db: Db; let env: Record<string, string | undefined> = {};

  const open = (id: string, more: object = {}) => db.collection('workspaces').doc(id).set({ currency: 'USD', uid, name: id, plan: 'free', members: [uid], createdAt: new Date().toISOString(), ...more });
  const books = async (id: string) => (await db.collection('workspaces').doc(id).get()).data() as Record<string, unknown>;
  const free = async (id: string) => workspaceBillingBypassed(db, await books(id), id);

  before(async () => {
    env = useLiveApiEnv('grant-later-books'); db = (await import('../server/db/firestore')).getDb();
    const now = new Date().toISOString();
    await db.collection('users').doc(actor.uid).set({ uid: actor.uid, email: actor.email, role: 'admin', updatedAt: now });
    await db.collection('admins').doc(actor.uid).set({ uid: actor.uid, email: actor.email, isAdmin: true, updatedAt: now });
    await open(ids[0]); await open(ids[1]);
  });
  after(async () => {
    if (db) {
      await db.pool.query('delete from public.workspaces where id = any($1::text[])', [ids]);
      await db.pool.query('delete from public.admins where id = $1', [actor.uid]);
      await db.pool.query('delete from public.users where id = $1', [actor.uid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1`, [uid]);
      await db.pool.query(`delete from public."auditLogs" where data->>'uid' = $1`, [actor.uid]);
      await db.pool.query(`delete from public."idempotencyKeys" where id like $1`, [`%${tag}%`]);
      await db.terminate();
    }
    for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });

  it('No covers the books of today only; Yes later covers every one, and No again keeps those', async () => {
    const scope = await grantScopeFor(db, uid, { scope: 'all_owned_workspaces', laterBooks: false });
    assert.deepEqual(scope, { scope: 'selected_workspaces', workspaceIds: [ids[0], ids[1]].sort((a, b) => a.localeCompare(b)) });
    const { grant } = await createPlatformGrant(db, actor, { uid, email, kind: 'complimentary', level: 'pro', aiCredits: 500, reason: 'Friends of the shop', ...scope });
    await open(ids[2]);
    assert.deepEqual([await free(ids[0]), await free(ids[2])], [true, false]);

    const wider = await setGrantLaterBooks(db, actor, grant.id, true, 'They open a third shop', `later-on-${tag}`);
    assert.deepEqual([wider.scope, wider.workspaceIds], ['all_owned_workspaces', undefined]);
    assert.deepEqual(await setGrantLaterBooks(db, actor, grant.id, true, 'They open a third shop', `later-on-${tag}`), wider, 'a retry answers the same');
    const third = await books(ids[2]);
    assert.deepEqual([third.plan, third.bypassBilling, third.bypassBillingGrantId, third.aiCreditsGranted], ['pro', true, grant.id, 500]);
    await open(ids[3]);
    assert.equal(await free(ids[3]), true, 'and one opened after that');

    const fixed = await setGrantLaterBooks(db, actor, grant.id, false, 'No more shops for free');
    assert.deepEqual(fixed.workspaceIds, [...ids].sort((a, b) => a.localeCompare(b)), 'what is covered now stays covered');
    const extended = await extendPlatformGrant(db, actor, grant.id, new Date(Date.now() + 9 * 86_400_000).toISOString(), 'Nine more days');
    assert.equal(extended.scope, 'selected_workspaces', 'a new end date leaves the answer alone');

    const said = (await db.pool.query(`select count(*)::int as n from public."auditLogs" where data->>'uid' = $1 and data->>'action' = 'PLATFORM_GRANT_SCOPE_CHANGED'`, [actor.uid])).rows[0].n;
    assert.equal(said, 3, 'both changes, and the book the first one added');
    await revokePlatformGrant(db, actor, grant.id, 'The trial is over');
    assert.deepEqual(await Promise.all(ids.map(free)), [false, false, false, false]);
    assert.equal((await books(ids[2])).plan, 'free');
    await assert.rejects(setGrantLaterBooks(db, actor, grant.id, true, 'Too late for this'), { status: 409 });
  });

  it('somebody without books cannot be given "only the books of today"', async () => {
    await assert.rejects(grantScopeFor(db, `nobody_${tag}`, { scope: 'all_owned_workspaces', laterBooks: false }), { status: 409, message: /opened later/ });
    assert.deepEqual(await grantScopeFor(db, `nobody_${tag}`, { scope: 'all_owned_workspaces' }), { scope: 'all_owned_workspaces' });
  });
});

describe('the change request', () => {
  it('takes a new end date or a new answer, never both or neither', () => {
    const ok = (body: object) => GrantExtendBody.safeParse({ reason: 'A good reason', ...body }).success;
    assert.deepEqual([ok({ laterBooks: false }), ok({ expiresAt: '2027-01-01T00:00:00.000Z' }), ok({}), ok({ laterBooks: true, expiresAt: '2027-01-01T00:00:00.000Z' })], [true, true, false, false]);
  });
});
