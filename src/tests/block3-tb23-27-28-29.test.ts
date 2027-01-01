/** BLOCK 3 (#2086) TB-23: a draft that creates a project must approve after a failed first attempt. */
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { sandboxBatch, type SandboxBatch } from '../server/db/pg/sandboxBatch';
import { reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { sandboxFixture } from './helpers/floSandbox';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { readSetupState } from '../areas/setup/server/setupReadState';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);

describe('BLOCK 3 TB-23: a draft that creates a project approves after a failed first attempt', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  after(() => live?.terminate());

  test('project created in the draft, first approve fails, second approve creates it once', { timeout: 30_000 }, async t => {
    live = new Firestore({ connectionString: url, max: 4 });
    const f = await sandboxFixture(live, t, { prefix: 'blk3-project', tables: ['projects', 'outboxEvents'] });
    const added = await f.add('project.create', { name: 'Kitchen' });
    const step = added.steps[0];
    assert.equal(step.state, 'pending');
    const projectId = String(step.preview.entityId);
    assert.match(projectId, /^proj_[a-f0-9]{32}$/);
    assert.equal((await f.data(`projects/${projectId}`, f.draft))?.name, 'Kitchen', 'the draft created the project row');

    let failedOnce = false;
    const flaky = new class extends Firestore {
      override [sandboxBatch]<R>(work: (batch: SandboxBatch) => Promise<R>): Promise<R> {
        return super[sandboxBatch](async batch => {
          const result = await work(batch);
          if (failedOnce) return result;
          const { rows: [row] } = await batch.runner.query<{ state: string }>(
            'select state from sandbox."sandboxSteps" where sandbox_id = $1 order by position desc limit 1', [f.sandboxId]);
          if (row?.state === 'accepted') {
            failedOnce = true;
            throw new Error('simulated failure on first approval');
          }
          return result;
        });
      }
    }({ connectionString: url, max: 2 });
    t.after(() => flaky.terminate());
    const scope = { workspaceId: f.workspaceId, sandboxId: f.sandboxId };
    const run = (intent: SandboxReviewIntent) => reviewSandbox(request(f.owner), scope, intent, flaky);
    await assert.rejects(run({ kind: 'accept', revision: added.revision }));
    assert.equal(failedOnce, true, 'the first approve attempt ran and failed');
    assert.equal(await f.count('projects'), 0, 'the failed first attempt wrote no live project');

    const approved = await f.change({ kind: 'accept', revision: added.revision });
    assert.equal(approved.outcome, 'accepted');
    assert.deepEqual(approved.accepted, [step.id]);
    assert.equal((await f.data(`projects/${projectId}`))?.name, 'Kitchen', 'the retry created the same project id');
    assert.equal(await f.count('projects'), 1);
  });
});

describe('BLOCK 3 TB-28: setup check finds existing receivable and payable accounts', () => {
  test('finds accounts named Accounts Receivable and Accounts Payable in another category spelling', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed(`chartAccounts/${workspaceId}_customers`, {
      id: `${workspaceId}_customers`, workspaceId, uid: owner.uid, name: 'Accounts Receivable', code: '1100', type: 'asset', category: 'Accounts Receivable', balanceCents: 0, isArchived: false,
    });
    db.seed(`chartAccounts/${workspaceId}_suppliers`, {
      id: `${workspaceId}_suppliers`, workspaceId, uid: owner.uid, name: 'Accounts Payable', code: '2000', type: 'liability', category: 'Accounts Payable', balanceCents: 0, isArchived: false,
    });
    const state = await readSetupState(db as unknown as Firestore, workspaceId) as { missing: string[] };
    assert.equal(state.missing.some(line => /receivable|payable/i.test(line)), false, state.missing.join('; '));
  });
});
