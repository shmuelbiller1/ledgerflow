import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { stepRisk } from '../server/commands/sandboxStepCommands';
import { sandboxFixture } from './helpers/floSandbox';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import type { UserRequest } from '../server/auth/requestUser';

const url = process.env.LF_TEST_DATABASE_URL;
test('standard costing is high risk', () => assert.equal(stepRisk('workspace.standardcosting'), 'high'));
describe('standard-costing draft and replay against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('policy stays draft-only; exact before/after and consequences require individual two-step confirmation', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-cost', tables: ['inventory'] });
    const input = { enabled: true, varianceAccountId: f.id('rent') };
    const draft = await f.add('workspace.standardcosting', input);
    const step = draft.steps[0];
    assert.match(step.preview.lines.join(' '), /moving-average/);
    assert.match(step.preview.lines.join(' '), /variance/);
    assert.match(step.preview.lines.join(' '), /Rent/);
    assert.match(step.preview.lines.join(' '), new RegExp(f.id('rent')));
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.standardCosting, undefined);
    const choice = { kind: 'accept' as const, revision: draft.revision, stepIds: [step.id] };
    await assert.rejects(f.change(choice, f.confirmed), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
    await assert.rejects(f.change({ ...choice, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED' });
    const done = await f.change({ ...choice, confirmHighRisk: step.id }, f.confirmed);
    assert.equal(done.outcome, 'accepted');
    assert.equal(done.steps[0].inverse, null);
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.standardCosting, input);
    assert.equal(await f.count('transactions'), 0, 'changing policy does not post entries');
  });

  test('a later staged policy uses the earlier staged setting and cannot undo snapshots', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-cost-staged', tables: ['inventory'] });
    await f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('rent') });
    const draft = await f.add('workspace.standardcosting', { enabled: false });
    assert.match(draft.steps[0].preview.lines[0], /"enabled":false/);
    assert.match(draft.steps[1].preview.lines[0], /before.*"enabled":true/);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.standardCosting, undefined);
  });

  test('inventory drift, foreign or inventory accounts, and unknown existing policies are refused', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-cost-guard', tables: ['inventory'] });
    await assert.rejects(f.add('workspace.standardcosting', { enabled: true, varianceAccountId: 'elsewhere' }));
    await live.doc(`chartAccounts/${f.id('inventory')}`).create({ id: f.id('inventory'), workspaceId: f.workspaceId, name: 'Inventory', code: 'inv', type: 'asset', category: 'Inventory' });
    await assert.rejects(f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('inventory') }));
    await live.doc(`inventory/${f.id('chair')}`).create({ workspaceId: f.workspaceId, name: 'Chair', quantityAtHand: 10, unitCostCents: 5000, standardCostCents: 4000 });
    await assert.rejects(f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('rent') }));
    await live.doc(`workspaces/${f.workspaceId}`).update({ standardCosting: { enabled: false, varianceAccountId: '', extra: 'keep' } });
    await assert.rejects(f.add('workspace.standardcosting', { enabled: false }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal(await f.count('transactions'), 0);
  });

  test('new inventory drift after review forces a recheck without changing policy', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-cost-stale', tables: ['inventory'] });
    const draft = await f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('rent') });
    await live.doc(`inventory/${f.id('chair')}`).create({ workspaceId: f.workspaceId, name: 'Chair', quantityAtHand: 10, unitCostCents: 5000, standardCostCents: 4000 });
    const step = draft.steps[0];
    const result = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(result.outcome, 'review-changed');
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.standardCosting, undefined);
  });
  test('changed policy or variance account after review requires a new review', async t => {
    for (const change of ['policy', 'account'] as const) {
      const f = await sandboxFixture(live, t, { prefix: `flo15-cost-${change}`, tables: ['inventory'] });
      const draft = await f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('rent') });
      if (change === 'policy') await live.doc(`workspaces/${f.workspaceId}`).update({ standardCosting: { enabled: true, varianceAccountId: f.id('rent') } });
      else await live.doc(`chartAccounts/${f.id('rent')}`).update({ name: 'Renamed expense' });
      const step = draft.steps[0];
      const result = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
      assert.equal(result.outcome, 'review-changed');
      assert.equal(await f.count('transactions'), 0);
    }
  });

  test('bookkeepers and outsiders cannot draft; rejection does not change policy', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-cost-role', tables: ['inventory'] });
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, f.id('bookkeeper')], roles: { [f.id('bookkeeper')]: 'bookkeeper' } });
    const req = { user: { uid: f.id('bookkeeper') } } as UserRequest;
    const sandbox = await openSandbox(req, f.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: f.workspaceId, sandboxId: sandbox.id }, { kind: 'add', command: 'workspace.standardcosting', input: { enabled: false } }, live), { code: 'ROLE_REQUIRED' });
    await assert.rejects(openSandbox({ user: { uid: f.id('outsider') } } as UserRequest, f.workspaceId, live));
    const draft = await f.add('workspace.standardcosting', { enabled: true, varianceAccountId: f.id('rent') });
    await f.change({ kind: 'reject', revision: draft.revision, stepIds: [draft.steps[0].id] });
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.standardCosting, undefined);
  });

});
