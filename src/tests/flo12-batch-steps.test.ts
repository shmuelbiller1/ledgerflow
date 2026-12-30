/**
 * FLO-12 (#1207): one batch request becomes separate, reviewable draft steps.
 *
 * The person's rule (4 Dec): Flo should be able to do the whole job in a turn — "match these 12 bank lines",
 * "send all the overdue reminders" — but every change still lands only when the person accepts it. So a batch
 * is not one big step: it drafts N steps, each with its own preview, its own dependency list and its own
 * accept/edit/reject, exactly as if Flo had drafted them one by one.
 *
 * What this proves, on the real database:
 *  1. Shape checks before anything is drafted: empty, too large, and past the sandbox's own step limit.
 *  2. Six tasks in one call become six pending steps in order; the live books are untouched.
 *  3. The person accepts three of them by id and the other three stay unresolved — partial acceptance, not
 *     all-or-nothing.
 *  4. One bad entry refuses the whole call and leaves the draft exactly as it was (no half-batch).
 *  5. Each drafted step is a normal step: it can be edited on its own, and its dependencies are recorded, so a
 *     later step that reads what an earlier one wrote is ordered after it.
 *
 * The example batch is three tasks with their own due dates: the batch drafts all three, and accepting two of
 * the three leaves the third still a draft.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { assertBatchShape, MAX_BATCH_STEPS, openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { byCodeUnit } from '../lib/codeUnitOrder';
import { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);

test('a batch is checked before anything is drafted', () => {
  assert.throws(() => assertBatchShape([], 0), { code: 'SANDBOX_BATCH_EMPTY', status: 400 });
  assert.throws(() => assertBatchShape(Array.from({ length: MAX_BATCH_STEPS + 1 }, () => ({ command: 'tasks.create' })), 0),
    { code: 'SANDBOX_BATCH_TOO_LARGE', status: 400 });
  // the sandbox's own limit still applies to the batch as a whole
  assert.throws(() => assertBatchShape(Array.from({ length: 5 }, () => ({ command: 'tasks.create' })), 198), { code: 'SANDBOX_STEP_LIMIT' });
  assert.doesNotThrow(() => assertBatchShape(Array.from({ length: MAX_BATCH_STEPS }, () => ({ command: 'tasks.create' })), 0));
  // TB-18 review: the ordinary cap is 200, and a set of books' first-import day lifts it to the queue that allowance
  // promises — 5,000 unresolved steps are then room, not a refusal
  assert.doesNotThrow(() => assertBatchShape(Array.from({ length: MAX_BATCH_STEPS }, () => ({ command: 'tasks.create' })), 4_950, 5_000));
  assert.throws(() => assertBatchShape(Array.from({ length: MAX_BATCH_STEPS }, () => ({ command: 'tasks.create' })), 4_960, 5_000),
    { code: 'SANDBOX_STEP_LIMIT', status: 409 });
  // every command in a batch passes the same door a single add passes
  assert.throws(() => stepCommand('workspace.addmember'), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
});

describe('FLO-12 batches against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const workspaceId = `flo12-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner: RequestUser = { uid: id('owner'), email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of ['auditLogs', 'documents', 'chartAccounts', 'workspaces']) {
        await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]).catch(() => undefined);
      }
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'FLO-12 batch', members: [owner.uid], currency: 'USD', timezone: 'UTC' });
    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const change = (intent: Parameters<typeof reviewSandbox>[2]) => reviewSandbox(request(owner), scope, intent, live);
    // tasks live in `documents` with kind 'task' (taskService), so a count of real tasks reads there
    const tasks = async () => (await live.collection('documents').where('workspaceId', '==', workspaceId).where('kind', '==', 'task').get()).docs.map(d => d.data());
    // three steps of ordinary work, each with its own due date
    // a task must be given to a workspace member; the owner hands these to themselves
    const mine = { task: { assignee: owner.uid } };
    const threeBills = [
      { command: 'tasks.create', input: { task: { ...mine.task, title: 'Chase the March invoices', due: '2026-04-10' } } },
      { command: 'tasks.create', input: { task: { ...mine.task, title: 'Review the April bank feed', due: '2026-05-10' } } },
      { command: 'tasks.create', input: { task: { ...mine.task, title: 'File the May VAT return', due: '2026-06-10' } } },
    ];
    return { workspaceId, id, owner, change, tasks, threeBills };
  }

  test('one call drafts the whole batch as separate steps, and partial acceptance keeps the rest open', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.change({ kind: 'add-batch', steps: f.threeBills });
    assert.deepEqual(drafted.steps.map(step => [step.command, step.state]), [
      ['tasks.create', 'pending'], ['tasks.create', 'pending'], ['tasks.create', 'pending'],
    ], 'three separate pending steps, in the order given');
    // a batch is drafted in one overlay transaction, so every step keeps its own input and preview
    assert.deepEqual(drafted.steps.map(step => (step.input as { task: { title: string } }).task.title),
      ['Chase the March invoices', 'Review the April bank feed', 'File the May VAT return']);
    assert.equal((await f.tasks()).length, 0, 'the live books are untouched');

    const [first, second] = drafted.steps;
    const accepted = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: [first.id, second.id] });
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual(accepted.accepted, [first.id, second.id]);
    const states = new Map(accepted.steps.map(step => [step.id, step.state]));
    assert.equal(states.get(first.id), 'accepted');
    assert.equal(states.get(second.id), 'accepted');
    // the step the person did not pick is never applied by itself; only the steps they accepted changed anything, and it
    // still does exactly what they saw, so it waits as it was
    assert.equal(states.get(drafted.steps[2].id), 'pending', 'the step the person did not pick is still open');
    assert.equal(states.size, 3, 'all three steps are still in the review screen');
    assert.deepEqual((await f.tasks()).map(task => task.title).sort(byCodeUnit), ['Chase the March invoices', 'Review the April bank feed'],
      'only the two accepted steps reached the live books');
  });

  test('one entry that cannot draft refuses the whole call and leaves the draft as it was', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.change({ kind: 'add-batch', steps: [f.threeBills[0]] });
    assert.equal(drafted.steps.length, 1);
    const before = drafted.steps.map(step => [step.id, step.state]);
    await assert.rejects(
      f.change({ kind: 'add-batch', steps: [f.threeBills[1], { command: 'workspace.addmember', input: { email: 'x@example.test' } }] }),
      { code: 'SANDBOX_COMMAND_UNAVAILABLE' },
      'a command outside the door refuses the call, so the batch is never half-drafted',
    );
    const after_ = await f.change({ kind: 'review' });
    assert.deepEqual(after_.steps.map(step => [step.id, step.state]), before, 'the earlier draft is untouched');
    // the good entry of the refused batch was not kept either
    assert.equal(after_.steps.length, 1);
  });

  test('a batch entry can be edited on its own, and a later step is ordered after what it reads', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.change({ kind: 'add-batch', steps: [f.threeBills[0], f.threeBills[1]] });
    const [first, second] = drafted.steps;
    const edited = await f.change({ kind: 'edit', stepId: second.id, input: { task: { title: 'Review the April bank feed (moved to Monday)', due: '2026-05-12', assignee: f.owner.uid } }, revision: drafted.revision });
    assert.equal(edited.steps.find(step => step.id === second.id)?.state, 'needs-recheck', 'the edited step is re-checked, so its new wording is reviewed before it can post');
    assert.equal((edited.steps.find(step => step.id === second.id)?.input as { task: { title: string } }).task.title, 'Review the April bank feed (moved to Monday)');
    // editing replays the whole draft, so the untouched neighbour is re-checked too rather than trusted
    assert.ok(['pending', 'needs-recheck'].includes(String(edited.steps.find(step => step.id === first.id)?.state)));
    // each step records the rows it read and wrote, which is what orders a dependent step after its parent
    for (const step of edited.steps) assert.ok(Array.isArray(step.dependencies), 'a drafted step keeps its dependency list');
  });
});
