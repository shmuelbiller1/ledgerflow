/**
 * Section F F05/F08 on PostgreSQL: a 120-step frozen list approves every group in order.
 * The shared sandbox removes an accepted group's steps and changes overlay metadata on later
 * dependencies; neither may stale the next group. Requires LF_TEST_DATABASE_URL (CI provides it).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { RequestUser } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { approveManifestGroup, freezeReviewManifest, loadReviewManifest } from '../server/commands/reviewManifest';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';

const url = process.env.LF_TEST_DATABASE_URL;
const asRequest = (user: RequestUser): Request => ({ user } as unknown as Request);
const tables = ['chartAccounts', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys', 'outboxEvents'];

describe('Section F frozen manifest groups on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('120 frozen steps approve across three groups without a stale dependency', { timeout: 60_000 }, async t => {
    const workspaceId = `secf-manifest-${randomUUID()}`;
    const owner = { uid: `${workspaceId}-owner`, email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      await live.pool.query('delete from public."reviewManifests" where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'Manifest test', members: [owner.uid], roles: { [owner.uid]: 'owner' }, currency: 'USD', timezone: 'UTC' });
    for (const [key, name, type, category] of [['bank', 'Bank', 'asset', 'Cash'], ['ap', 'Payables', 'liability', 'Payables'], ['exp', 'Expense', 'expense', 'Operating']]) {
      await live.doc(`chartAccounts/${workspaceId}-${key}`).create({ id: `${workspaceId}-${key}`, workspaceId, name, type, category });
    }
    const req = asRequest(owner as RequestUser);
    const sandbox = await openSandbox(req, workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const allTasks = Array.from({ length: 120 }, (_, i) => ({ command: 'tasks.create', input: { task: { title: `Utility follow-up ${i + 1}`, assignee: owner.uid } } }));
    for (let start = 0; start < allTasks.length; start += 50) {
      await reviewSandbox(req, scope, { kind: 'add-batch', steps: allTasks.slice(start, start + 50) }, live);
    }
    const review = await reviewSandbox(req, scope, { kind: 'review' }, live);
    assert.equal(review.steps.length, 120);
    assert.equal(review.plan?.readyStepIds.length, 120);
    const now = new Date();
    const manifest = await freezeReviewManifest(req, {
      workspaceId, sandboxId: sandbox.id, stepIds: review.plan!.readyStepIds, reviewerUid: owner.uid,
      now, ttlSeconds: 900, policyVersion: 'test-v1', ruleVersion: 'test-v1',
    }, live);
    assert.equal(manifest.groups.length, 3);
    assert.deepEqual(manifest.groups.map(group => group.stepIds.length), [50, 50, 20]);
    const accepted: string[] = [];
    for (const group of manifest.groups) {
      const receipt = await approveManifestGroup(req, { manifestId: manifest.id, groupId: group.groupId, now }, live);
      assert.equal(receipt.status, 'accepted', `${group.groupId}: ${receipt.reason || receipt.note}`);
      assert.equal(receipt.acceptedSteps.length, group.stepIds.length);
      assert.equal(receipt.changedSinceFreeze.length, 0);
      accepted.push(...receipt.acceptedSteps);
    }
    assert.equal(accepted.length, 120);
    const saved = await loadReviewManifest(live, manifest.id);
    assert.equal(saved?.receipts.length, 3);
    assert.ok(Object.values(saved?.groupStates || {}).every(state => state === 'accepted'));
    const final = await reviewSandbox(req, scope, { kind: 'review' }, live);
    assert.equal(final.steps.filter(step => step.state === 'accepted').length, 120);
    // A stored accepted receipt is returned only to a caller who may still approve this group.
    const stranger = asRequest({ uid: `${workspaceId}-stranger`, email: 'stranger@example.test' } as RequestUser);
    await assert.rejects(
      () => approveManifestGroup(stranger, { manifestId: manifest.id, groupId: manifest.groups[0].groupId, now }, live),
      (error: { status?: number }) => error.status === 403,
    );
    const apiKey = asRequest({ uid: owner.uid, email: owner.email, developerWorkspaceId: workspaceId, usedApiKeyId: 'key-1' } as RequestUser);
    await assert.rejects(
      () => approveManifestGroup(apiKey, { manifestId: manifest.id, groupId: manifest.groups[0].groupId, now }, live),
      (error: { status?: number }) => error.status === 403,
    );
  });

  test('two expired group decisions are both kept when approved at the same time', { timeout: 60_000 }, async t => {
    const workspaceId = `secf-manifest-expired-${randomUUID()}`;
    const owner = { uid: `${workspaceId}-owner`, email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      await live.pool.query('delete from public."reviewManifests" where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'Manifest expiry test', members: [owner.uid], roles: { [owner.uid]: 'owner' }, currency: 'USD', timezone: 'UTC' });
    const req = asRequest(owner as RequestUser);
    const sandbox = await openSandbox(req, workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const tasks = Array.from({ length: 51 }, (_, i) => ({ command: 'tasks.create', input: { task: { title: `Expiry check ${i + 1}`, assignee: owner.uid } } }));
    await reviewSandbox(req, scope, { kind: 'add-batch', steps: tasks.slice(0, 50) }, live);
    await reviewSandbox(req, scope, { kind: 'add-batch', steps: tasks.slice(50) }, live);
    const review = await reviewSandbox(req, scope, { kind: 'review' }, live);
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const manifest = await freezeReviewManifest(req, {
      workspaceId, sandboxId: sandbox.id, stepIds: review.plan!.readyStepIds, reviewerUid: owner.uid,
      now: createdAt, ttlSeconds: 60, policyVersion: 'test-v1', ruleVersion: 'test-v1',
    }, live);
    assert.equal(manifest.groups.length, 2);
    const expiredAt = new Date(createdAt.getTime() + 120_000);
    const [first, second] = await Promise.all(manifest.groups.map(group =>
      approveManifestGroup(req, { manifestId: manifest.id, groupId: group.groupId, now: expiredAt }, live)));
    assert.equal(first.status, 'paused');
    assert.equal(first.reason, 'expired');
    assert.equal(second.status, 'paused');
    assert.equal(second.reason, 'expired');
    const saved = await loadReviewManifest(live, manifest.id);
    assert.equal(saved?.receipts.length, 2, 'both group receipts survive concurrent writes');
    assert.ok(Object.values(saved?.groupStates || {}).every(state => state === 'paused'));
  });
});
