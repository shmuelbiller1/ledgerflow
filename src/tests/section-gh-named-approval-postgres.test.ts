/**
 * #1470 F09 on PostgreSQL: frozen approval across explicitly named workspaces.
 * A person can freeze and approve separately in two companies they can open; a named workspace
 * they cannot open is refused without its data, and approval must name every workspace again.
 * Requires LF_TEST_DATABASE_URL (CI provides it).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { RequestUser } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { approveNamedWorkspaceManifests, freezeNamedWorkspaceManifests } from '../server/services/namedWorkspaceApproval';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';

const url = process.env.LF_TEST_DATABASE_URL;
const asRequest = (user: RequestUser): Request => ({ user } as unknown as Request);
const tables = ['chartAccounts', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys', 'outboxEvents'];

describe('#1470 F09 named-workspace bulk approval on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('each named company is authorized and frozen separately, then separately confirmed and approved', { timeout: 60_000 }, async t => {
    const run = randomUUID();
    const wsA = `f09-a-${run}`;
    const wsB = `f09-b-${run}`;
    const wsHidden = `f09-hidden-${run}`;
    const groupId = `grp_f09_${run}`;
    const owner = { uid: `${run}-owner`, email: 'owner@example.test' };
    const other = { uid: `${run}-other`, email: 'other@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = any($1::text[])', [[wsA, wsB, wsHidden]]);
      await live.pool.query('delete from public."reviewManifests" where workspace_id = any($1::text[])', [[wsA, wsB, wsHidden]]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1::text[])`, [[wsA, wsB, wsHidden]]);
      await live.doc(`workspaceGroups/${groupId}`).delete();
      for (const id of [wsA, wsB, wsHidden]) await live.doc(`workspaces/${id}`).delete();
    });
    const allOn = { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } };
    await live.doc(`workspaces/${wsA}`).create({ uid: owner.uid, name: 'Company A', members: [owner.uid], roles: { [owner.uid]: 'owner' }, currency: 'USD', timezone: 'UTC', rolloutControls: allOn });
    await live.doc(`workspaces/${wsB}`).create({ uid: owner.uid, name: 'Company B', members: [owner.uid], roles: { [owner.uid]: 'owner' }, currency: 'EUR', timezone: 'UTC', rolloutControls: allOn });
    await live.doc(`workspaces/${wsHidden}`).create({ uid: other.uid, name: 'Private Company', members: [other.uid], roles: { [other.uid]: 'owner' }, currency: 'USD', timezone: 'UTC', rolloutControls: allOn });
    await live.doc(`workspaceGroups/${groupId}`).create({ ownerUid: owner.uid, name: 'Two companies and one private', workspaceIds: [wsA, wsB, wsHidden], sharedWith: [] });

    const req = asRequest(owner as RequestUser);
    const addOne = async (workspaceId: string, title: string) => {
      const sandbox = await openSandbox(req, workspaceId, live);
      const scope = { workspaceId, sandboxId: sandbox.id };
      await reviewSandbox(req, scope, { kind: 'add-batch', steps: [{ command: 'tasks.create', input: { task: { title, assignee: owner.uid } } }] }, live);
      const review = await reviewSandbox(req, scope, { kind: 'review' }, live);
      return { workspaceId, sandboxId: sandbox.id, stepIds: review.plan!.readyStepIds };
    };
    const selA = await addOne(wsA, 'Company A follow-up');
    const selB = await addOne(wsB, 'Company B follow-up');
    const otherSandbox = await openSandbox(asRequest(other as RequestUser), wsHidden, live);
    const hidden = await reviewSandbox(asRequest(other as RequestUser), { workspaceId: wsHidden, sandboxId: otherSandbox.id }, { kind: 'review' }, live);
    const selHidden = { workspaceId: wsHidden, sandboxId: otherSandbox.id, stepIds: hidden.plan?.readyStepIds || [] };

    const frozen = await freezeNamedWorkspaceManifests(req, {
      groupId, workspaces: [selA, selB, selHidden],
      reviewerUid: owner.uid, ttlSeconds: 900, policyVersion: 'test-v1', ruleVersion: 'test-v1',
    }, live);
    assert.deepEqual(frozen.results.map(row => [row.workspaceId, row.status, row.code || null]), [
      [wsA, 'frozen', null], [wsB, 'frozen', null], [wsHidden, 'refused', 'NOT_OPEN'],
    ]);
    assert.equal(frozen.frozen, 2);
    assert.equal(frozen.refused, 1);
    assert.equal(frozen.results[2].message, 'This workspace is not open to you.');
    assert.equal(frozen.results[2].manifest, undefined, 'a refused company carries no manifest or data');
    const manifestA = frozen.results[0].manifest!;
    const manifestB = frozen.results[1].manifest!;
    assert.equal(manifestA.workspaceId, wsA);
    assert.equal(manifestB.workspaceId, wsB);
    assert.equal(manifestA.crossWorkspace, false);
    assert.equal(manifestB.crossWorkspace, false);

    // A refusal that is not about access keeps its own reason; one that is stays silent.
    const forOther = await freezeNamedWorkspaceManifests(req, { workspaces: [selA], reviewerUid: other.uid, ttlSeconds: 900 }, live);
    const named = forOther.results[0].manifest!;
    const notReviewer = await approveNamedWorkspaceManifests(req, {
      decisions: [{ workspaceId: wsA, manifestId: named.id, groupId: named.groups[0].groupId }], confirmNamedWorkspaces: [wsA],
    }, live);
    assert.equal(notReviewer.results[0].code, 'REVIEWER_REQUIRED');
    assert.equal(notReviewer.results[0].message, 'Only the named reviewer can approve');
    const outsider = await freezeNamedWorkspaceManifests(req, { workspaces: [selHidden] }, live);
    assert.deepEqual([outsider.results[0].code, outsider.results[0].message], ['NOT_OPEN', 'This workspace is not open to you.']);

    const decisions = [
      { workspaceId: wsA, manifestId: manifestA.id, groupId: manifestA.groups[0].groupId },
      { workspaceId: wsB, manifestId: manifestB.id, groupId: manifestB.groups[0].groupId },
    ];
    await assert.rejects(
      () => approveNamedWorkspaceManifests(req, { decisions, confirmNamedWorkspaces: [wsA] }, live),
      (error: { status?: number; code?: string }) => error.status === 403 && error.code === 'NAMED_WORKSPACE_APPROVAL_REQUIRED',
      'approval across companies must name every workspace again',
    );
    const apiKey = asRequest({ uid: owner.uid, email: owner.email, developerWorkspaceId: wsA, usedApiKeyId: 'key-1' } as RequestUser);
    await assert.rejects(
      () => freezeNamedWorkspaceManifests(apiKey, { workspaces: [selA] }, live),
      (error: { status?: number }) => error.status === 403,
      'API keys cannot freeze named workspaces',
    );

    const approved = await approveNamedWorkspaceManifests(req, { decisions, confirmNamedWorkspaces: [wsA, wsB] }, live);
    assert.equal(approved.accepted, 2);
    assert.equal(approved.refused, 0);
    for (const result of approved.results) {
      assert.equal(result.status, 'accepted', `${result.workspaceId}: ${result.message || ''}`);
      assert.equal(result.receipt?.workspaceId, result.workspaceId);
      assert.equal(result.receipt?.acceptedSteps.length, 1);
    }
    // Each company kept its own receipt and applied only its own frozen task.
    const finalA = await reviewSandbox(req, { workspaceId: wsA, sandboxId: selA.sandboxId }, { kind: 'review' }, live);
    const finalB = await reviewSandbox(req, { workspaceId: wsB, sandboxId: selB.sandboxId }, { kind: 'review' }, live);
    assert.equal(finalA.steps.filter(step => step.state === 'accepted').length, 1);
    assert.equal(finalB.steps.filter(step => step.state === 'accepted').length, 1);
    const hiddenDocs = await live.pool.query(`select count(*)::int as count from public.documents where workspace_id = $1`, [wsHidden]);
    assert.equal(hiddenDocs.rows[0].count, 0, 'the refused company was never touched');

    // One independent refusal does not hide the other company's result. Reuse each open
    // company sandbox so the test stays inside the per-person open-sandbox cap.
    const addAnother = async (selection: { workspaceId: string; sandboxId: string }, title: string) => {
      const scope = { workspaceId: selection.workspaceId, sandboxId: selection.sandboxId };
      await reviewSandbox(req, scope, { kind: 'add-batch', steps: [{ command: 'tasks.create', input: { task: { title, assignee: owner.uid } } }] }, live);
      const review = await reviewSandbox(req, scope, { kind: 'review' }, live);
      return { workspaceId: selection.workspaceId, sandboxId: selection.sandboxId, stepIds: review.plan!.readyStepIds };
    };
    const secondA = await addAnother(selA, 'Company A second follow-up');
    const secondB = await addAnother(selB, 'Company B second follow-up');
    const secondFrozen = await freezeNamedWorkspaceManifests(req, {
      groupId, workspaces: [secondA, secondB], reviewerUid: owner.uid, ttlSeconds: 900, policyVersion: 'test-v1', ruleVersion: 'test-v1',
    }, live);
    const mA = secondFrozen.results[0].manifest!;
    const mB = secondFrozen.results[1].manifest!;
    const mixed = await approveNamedWorkspaceManifests(req, {
      decisions: [
        { workspaceId: wsA, manifestId: mA.id, groupId: mA.groups[0].groupId },
        { workspaceId: wsB, manifestId: `rm_missing_${run}`, groupId: 'wsB:g1' },
      ],
      confirmNamedWorkspaces: [wsA, wsB],
    }, live);
    assert.equal(mixed.accepted, 1);
    assert.equal(mixed.refused, 1);
    assert.equal(mixed.results[0].workspaceId, wsA);
    assert.equal(mixed.results[0].status, 'accepted');
    assert.equal(mixed.results[1].workspaceId, wsB);
    assert.equal(mixed.results[1].status, 'refused');
    assert.equal(mixed.results[1].code, 'MANIFEST_NOT_FOUND');
    // The second B manifest still exists untouched for a separate retry.
    assert.equal((await live.doc(`reviewManifests/${mB.id}`).get()).exists !== false, true);
  });
});
