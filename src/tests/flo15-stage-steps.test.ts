/** Flo's stage steps use the transactional variants and never change invoice/bill accounting status. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { assistantToolsFor, draftableCommands } from '../server/services/assistantCatalog';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { sandboxFixture } from './helpers/floSandbox';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import type { UserRequest } from '../server/auth/requestUser';

test('the two stage commands are admitted, while query and access changes stay refused', () => {
  for (const name of ['stages.define', 'stages.move']) assert.equal(stepCommand(name).name, name);
  const offered = assistantToolsFor(draftableCommands({ uid: 'owner', members: ['owner'] }, { uid: 'owner' }), 'Move the bill to the checked stage');
  assert.ok(offered[0].functionDeclarations.some(tool => tool.name === 'propose_stages_move'));
  for (const name of ['workspace.addmember', 'workspace.updaterole']) assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('stage drafts and acceptance on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('define invoice and bill stages in overlay only and accept the same lists', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-stages', tables: ['documents'] });
    const input = { sets: { invoice: ['Draft', 'Sent'], bill: ['Received', 'Checked'] } };
    const draft = await f.add('stages.define', input);
    const id = `documents/${f.workspaceId}_stageSets`;
    assert.deepEqual((await f.data(id, f.draft))?.sets, input.sets);
    assert.equal(await f.data(id), undefined);
    assert.match(draft.steps[0].preview.title, /Draft.*Sent/);
    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual((await f.data(id))?.sets, input.sets);
  });

  for (const [label, sets, expected] of [
    ['partial', { bill: ['Checked'] }, ['invoice: before Draft → Sent; after none', 'bill: before Received; after Checked']],
    ['empty', {}, ['invoice: before Draft → Sent; after none', 'bill: before Received; after none']],
  ] as const) test(`${label} stage replacement discloses both lists and accepts exactly that result`, async t => {
    const f = await sandboxFixture(live, t, { prefix: `flo15-stage-${label}`, tables: ['documents'] });
    const path = `documents/${f.workspaceId}_stageSets`;
    const before = { invoice: ['Draft', 'Sent'], bill: ['Received'] };
    await live.doc(path).create({ workspaceId: f.workspaceId, kind: 'stageSets', sets: before });
    const draft = await f.add('stages.define', { sets });
    assert.deepEqual(draft.steps[0].preview.lines, expected);
    assert.deepEqual((await f.data(path))?.sets, before);
    assert.deepEqual((await f.data(path, f.draft))?.sets, sets);
    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual((await f.data(path))?.sets, sets);
    assert.deepEqual(accepted.steps[0].preview.lines, expected);
  });

  test('a changed stage set requires re-review before any replacement reaches the live books', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-stage-stale', tables: ['documents'] });
    const path = `documents/${f.workspaceId}_stageSets`;
    await live.doc(path).create({ workspaceId: f.workspaceId, kind: 'stageSets', sets: { invoice: ['Draft'], bill: ['Received'] } });
    const draft = await f.add('stages.define', { sets: { bill: ['Checked'] } });
    await live.doc(path).update({ sets: { invoice: ['Draft', 'Sent'], bill: ['Received'] } });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.equal(changed.steps[0].state, 'needs-recheck');
    assert.deepEqual(changed.steps[0].preview.lines, ['invoice: before Draft → Sent; after none', 'bill: before Received; after Checked']);
    assert.deepEqual((await f.data(path))?.sets, { invoice: ['Draft', 'Sent'], bill: ['Received'] });
  });

  test('move an existing bill to a reviewed stage; never change its accounting status', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-stage-move', tables: ['documents', 'bills'] });
    await live.doc(`documents/${f.workspaceId}_stageSets`).create({ workspaceId: f.workspaceId, kind: 'stageSets', sets: { bill: ['Received', 'Checked'] } });
    await live.doc(`bills/${f.id('bill')}`).create({ workspaceId: f.workspaceId, number: 'B-12', status: 'pending', amountCents: 12500 });
    const draft = await f.add('stages.move', { kind: 'bill', id: f.id('bill'), stage: 'Checked' });
    const id = `documents/${f.workspaceId}_stage_bill_${f.id('bill')}`;
    assert.equal((await f.data(id, f.draft))?.stage, 'Checked');
    assert.equal(await f.data(id), undefined);
    assert.match(draft.steps[0].preview.title, /B-12: Checked/);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.equal((await f.data(id))?.stage, 'Checked');
    assert.equal((await f.data(`bills/${f.id('bill')}`))?.status, 'pending');
    assert.equal((await f.data(`bills/${f.id('bill')}`))?.amountCents, 12500);
    await assert.rejects(f.add('stages.move', { kind: 'bill', id: f.id('bill'), stage: '' }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await f.data(id))?.stage, 'Checked');
  });

  test('a colliding derived stage id never overwrites a different record', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-collision', tables: ['documents', 'bills'] });
    const billId = 'x'.repeat(110);
    const collidingId = `${f.workspaceId}_stage_bill_${billId}`.slice(0, 127);
    await live.doc(`documents/${f.workspaceId}_stageSets`).create({ workspaceId: f.workspaceId, kind: 'stageSets', sets: { bill: ['Checked'] } });
    await live.doc(`bills/${billId}`).create({ workspaceId: f.workspaceId, status: 'pending' });
    await live.doc(`documents/${collidingId}`).create({ workspaceId: f.workspaceId, kind: 'recordStage', record: { type: 'bill', id: `${billId}y` }, stage: 'Received' });
    await assert.rejects(f.add('stages.move', { kind: 'bill', id: billId, stage: 'Checked' }), { code: 'CONFLICT' });
    assert.equal((await f.data(`documents/${collidingId}`))?.stage, 'Received');
  });

  test('stage definitions reject a bookkeeper and all stage changes reject viewers', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-stage-role', tables: ['documents', 'bills'] });
    const bookkeeper = f.id('bookkeeper');
    const viewer = f.id('viewer');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, bookkeeper, viewer], roles: { [bookkeeper]: 'bookkeeper', [viewer]: 'viewer' } });
    await live.doc(`documents/${f.workspaceId}_stageSets`).create({ workspaceId: f.workspaceId, kind: 'stageSets', sets: { bill: ['Checked'] } });
    await live.doc(`bills/${f.id('bill')}`).create({ workspaceId: f.workspaceId, status: 'pending' });
    const req = { user: { uid: bookkeeper } } as UserRequest;
    const own = await openSandbox(req, f.workspaceId, live);
    const scope = { workspaceId: f.workspaceId, sandboxId: own.id };
    await assert.rejects(reviewSandbox(req, scope, { kind: 'add', command: 'stages.define', input: { sets: { bill: ['Checked'] } } }, live), { code: 'ROLE_REQUIRED' });
    await assert.rejects(openSandbox({ user: { uid: viewer } } as UserRequest, f.workspaceId, live), { code: 'ROLE_REQUIRED' });
    const draft = await reviewSandbox(req, scope, { kind: 'add', command: 'stages.move', input: { kind: 'bill', id: f.id('bill'), stage: 'Checked' } }, live);
    assert.equal(draft.steps.length, 1);
  });

  test('another workspace’s bill cannot be targeted, even when its id is known', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-stage-a', tables: ['documents', 'bills'] });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-stage-b', tables: ['documents', 'bills'] });
    await live.doc(`documents/${a.workspaceId}_stageSets`).create({ workspaceId: a.workspaceId, kind: 'stageSets', sets: { bill: ['Checked'] } });
    await live.doc(`bills/${b.id('bill')}`).create({ workspaceId: b.workspaceId, status: 'pending' });
    await assert.rejects(a.add('stages.move', { kind: 'bill', id: b.id('bill'), stage: 'Checked' }));
    assert.deepEqual((await a.change({ kind: 'review' })).steps, []);
  });
});
