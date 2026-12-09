/**
 * FLO-15, area "savedlist": Flo may draft the ordinary saved lists (split rules, price lists, sales reps, tax
 * profiles, payment types, customer groups). Who may approve for whom, owner dashboards and outside fact
 * sources stay out. A drafted list change lands in the draft only; accepting it writes the same list to the
 * live books in the accept's own transaction (the service no longer opens a transaction of its own).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);

test('the ordinary saved lists are draftable; approval delegates, role dashboards and fact sources are not', () => {
  const names = stepCommandNames().filter(name => name.startsWith('savedlist.'));
  assert.deepEqual(names, ['savedlist.allocationrules', 'savedlist.customergroup', 'savedlist.entityprofiles', 'savedlist.paymenttype', 'savedlist.pricelists', 'savedlist.salesreps', 'savedlist.taxprofiles']);
  for (const name of ['savedlist.approvaldelegate', 'savedlist.roledashboard', 'savedlist.facts']) {
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
  }
});

describe('against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const workspaceId = `flo15-${randomUUID()}`;
    const owner: RequestUser = { uid: `${workspaceId}-owner`, email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      await live.pool.query('delete from public."auditLogs" where workspace_id = $1', [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'FLO-15 test', members: [owner.uid], currency: 'USD', timezone: 'UTC' });
    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const draft = live.forSandbox(sandbox.id);
    const change = (intent: SandboxReviewIntent) => reviewSandbox(request(owner), scope, intent, live);
    const reps = async (db: Firestore) => ((await db.doc(`workspaces/${workspaceId}`).get()).data()?.salesReps ?? []) as Array<{ name: string; commissionPercent: number }>;
    return { workspaceId, draft, change, reps };
  }

  test('a drafted sales-rep list stays in the draft until accepted, then the live books hold the same list', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.change({ kind: 'add', command: 'savedlist.salesreps', input: { reps: [{ name: 'Dana Levi', commissionPercent: 5 }] } });
    assert.deepEqual(drafted.steps.map(step => [step.command, step.state]), [['savedlist.salesreps', 'pending']]);
    assert.deepEqual((await f.reps(f.draft)).map(r => [r.name, r.commissionPercent]), [['Dana Levi', 5]], 'the draft holds the list');
    assert.deepEqual(await f.reps(live), [], 'the live books are untouched while it is a draft');

    const accepted = await f.change({ kind: 'accept', revision: drafted.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual((await f.reps(live)).map(r => [r.name, r.commissionPercent]), [['Dana Levi', 5]], 'accepting writes the same list');
    const audit = await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'SALES_REPS_SET'`, [f.workspaceId]);
    assert.equal(audit.rows[0].n, 1, 'one audit line, written with the accepted step');
  });

  test('a list the command itself refuses is refused as a draft and leaves nothing', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    await assert.rejects(f.change({ kind: 'add', command: 'savedlist.salesreps', input: { reps: [{ name: 'X', commissionPercent: 500 }] } }));
    assert.deepEqual(await f.reps(f.draft), []);
    assert.deepEqual(await f.reps(live), []);
  });
});
