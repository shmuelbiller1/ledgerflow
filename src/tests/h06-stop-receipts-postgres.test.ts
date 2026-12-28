/**
 * #1470 H06: a stop switch, revoked authority, an uncertain result and a rollback, in that order, on real PostgreSQL
 * and the real routes. The books go back to the day of the backup; receipts, messages and logs from the run stay and
 * the owner can still read them.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { readDoc, request, restoreEnv, saveEnv, type Db } from './helpers/secHarness';
import type { BackgroundJobLock } from './helpers/backgroundJobLock';
import { partnerStoryClient, setupPartnerStory, type StoryJson as Json } from './helpers/automationStopStory';
import { resolveAgentGrantContext, verifyAgentAccessToken } from '../server/auth/agentGrant';
import { partnerPrepareDrafts } from '../server/services/agentPrepare';
import { runDuePartnerWorkRequests } from '../server/services/agentWorkRequests';
import { exportWorkspaceBackup } from '../server/services/workspaceRestoreService';
import { sandboxBatch, type SandboxBatch } from '../server/db/pg/sandboxBatch';
type ManifestView = {
  id: string; groups: Array<{ groupId: string; stepIds: string[] }>; groupStates: Record<string, string>;
  receipts: Array<{ groupId: string; status: string; note: string; acceptedSteps: string[] }>;
};
type PersonalData = { notifications: Array<Record<string, unknown>>; activity: Array<Record<string, unknown>> };

describe('H06 stop, revoke, uncertain result and rollback keep the receipts', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_h06_${tag}`;
  const [owner, bookkeeper] = [crypto.randomUUID(), crypto.randomUUID()];
  const mail = (uid: string) => `${uid === owner ? 'owner' : 'bookkeeper'}_${tag}@h06.test`;
  const savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN };
  const tokens = new Map<string, string>();
  let db: Db; let jobs: BackgroundJobLock; let server: Server | undefined; let base = '';

  const { command, stop, books, app, connect, paper, entries } = partnerStoryClient({
    ws, owner, email: mail, tokens, getDb: () => db, getBase: () => base,
  });
  const myData = async () => {
    const answer = await request(base, 'GET', '/api/v1/account/my-data', tokens.get(owner));
    assert.equal(answer.status, 200, answer.text);
    return answer.json as PersonalData;
  };

  before(async () => {
    ({ db, jobs, server, base } = await setupPartnerStory({
      envName: 'h06-stop-receipts', workspaceName: 'H06 Lantern Repair Books', ws, owner, bookkeeper, email: mail, tokens,
    }));
  });
  after(async () => {
    await jobs?.release();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [ws]);
    for (const table of ['reviewManifests', 'agentGrants', 'agentClients', 'agentEvidence', 'agentRuns', 'backgroundJobs', 'chartAccounts', 'transactions', 'notifications', 'auditLogs', 'idempotencyKeys', 'outboxEvents']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
    }
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.terminate();
  });

  test('H06 story: recording alone, stop, revoke, a lost answer shown as uncertain, then rollback keeps receipts', { timeout: 120_000 }, async () => {
    const backup = JSON.parse(JSON.stringify(await exportWorkspaceBackup(db, ws, owner))) as unknown;

    // 1. Turn recording alone on, let work be recorded, then press the stop button.
    const recording = await connect('run');
    const begun = await resolveAgentGrantContext(db, verifyAgentAccessToken(recording.token)!);
    const first = await app('/drafts', recording.token, paper(1_200, 'H06 recorded by the app'), 'h06-first-01');
    assert.equal(first.json.recorded, true, 'the connected app records alone while work is on');
    const waiting = await app('/drafts', recording.token, paper(9_000, 'H06 app asks a person'), 'h06-waiting-01');
    assert.deepEqual(waiting.json.steps!.map(step => step.status), ['awaiting_person_review'], 'work above the limit waits for a person');
    const scheduled = await connect('scheduled');
    const now = Date.now();
    const at = '2026-12-01T00:00:00.000Z';
    await db.pool.query(`update public."agentGrants" set data = jsonb_set(data, '{schedules}', $2::jsonb) where id = $1`, [scheduled.id, JSON.stringify([{ id: 'sched-h06', workRequestId: 'none', frequency: 'daily', timeUtc: '06:00', enabled: true, nextRunAt: new Date(now - 60_000).toISOString(), createdAt: at, updatedAt: at }])]);
    const schedule = async () => ((await readDoc(db)('agentGrants', scheduled.id)) as { schedules: Array<{ nextRunAt: string; enabled: boolean }> }).schedules[0];
    const due = await schedule();
    assert.deepEqual(await entries(), ['H06 recorded by the app']);
    assert.equal(await stop(true), 'ok');
    assert.equal((await books()).scheduledWorkflows!.allStopped!.enabled, true);
    const notification = (await myData()).notifications.find(row => row.workspaceId === ws && row.title === 'App run prepared work for you to check');
    assert.ok(notification, 'the run left a message for the owner');

    // 2. Anything already sent or about to run stops, and nothing new starts.
    const late = await partnerPrepareDrafts(db, begun, paper(1_000, 'H06 too late after stop'), 'h06-late-01') as unknown as Json;
    assert.equal(late.recorded, false);
    assert.deepEqual(late.steps!.map(step => step.status), ['awaiting_person_review'], 'the work begun before the stop records nothing');
    await runDuePartnerWorkRequests(db, now);
    assert.deepEqual(await schedule(), due, 'the due schedule waits while the stop is on');
    const refused = await app('/drafts', recording.token, paper(500, 'H06 new work during stop'));
    assert.deepEqual([refused.status, refused.json.code], [403, 'AUTOMATION_STOPPED'], 'nothing new starts');
    assert.deepEqual(await entries(), ['H06 recorded by the app']);

    // 3. Revoke the connection that was allowed to record; its next call is refused.
    assert.equal(await stop(false), 'ok');
    const revoked = await request(base, 'DELETE', `/api/v1/workspaces/${ws}/connected-apps/${recording.id}`, tokens.get(owner));
    assert.equal(revoked.status, 200, revoked.text);
    const afterRevoke = await app('/drafts', recording.token, paper(500, 'H06 after revoke'));
    assert.deepEqual([afterRevoke.status, afterRevoke.json.code], [401, 'AGENT_GRANT_REVOKED'], 'the revoked connection cannot record again');
    assert.deepEqual(await entries(), ['H06 recorded by the app']);

    // 4. One outside call loses its answer; another commit is left uncertain for a person to check.
    const lostApp = await connect('lost');
    const lostFetch = await fetch(`${base}/api/v1/agent/v1/drafts`, {
      method: 'POST', headers: { Authorization: `Bearer ${lostApp.token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': 'h06-lost-01' },
      body: JSON.stringify(paper(1_600, 'H06 lost answer')),
    });
    assert.equal(lostFetch.status, 201);
    await lostFetch.text(); // the answer is thrown away: the outside app does not know whether it was recorded
    const found = await app('/status/by-key', lostApp.token, undefined, 'h06-lost-01');
    assert.equal(found.status, 200, JSON.stringify(found.json));
    assert.equal(found.json.decision, 'accepted', 'the person or app can find the work by its key');
    assert.equal(found.json.next, 'It is recorded as you sent it.');
    const retried = await app('/drafts', lostApp.token, paper(1_600, 'H06 lost answer'), 'h06-lost-01');
    assert.equal(retried.json.created, false, 'the same key is not recorded a second time');
    assert.equal(retried.json.draftId, found.json.id);
    assert.equal((await entries()).filter(text => text === 'H06 lost answer').length, 1);

    const pending = await app('/drafts', lostApp.token, paper(9_000, 'H06 commit answer unknown'), 'h06-uncertain-01');
    assert.equal(pending.json.recorded, false);
    assert.deepEqual(pending.json.steps!.map(step => step.status), ['awaiting_person_review']);
    assert.ok(pending.json.sandboxId);
    const manifestPath = `/api/v1/workspaces/${ws}/sandboxes/${pending.json.sandboxId}/manifests`;
    const frozen = await request(base, 'POST', manifestPath, tokens.get(owner), {});
    assert.equal(frozen.status, 201, frozen.text);
    const manifest = frozen.json as ManifestView;
    assert.ok(manifest.groups.length > 0);
    const group = manifest.groups[0];
    const approvePath = `${manifestPath}/${manifest.id}/groups/${group.groupId}/approve`;

    const holder = db as unknown as Record<symbol, unknown>;
    const originalMethod = db[sandboxBatch];
    const originalBatch = originalMethod.bind(db) as <R>(work: (batch: SandboxBatch) => Promise<R>, options?: { draftOnly?: boolean }) => Promise<R>;
    let lostAfterCommit = false;
    holder[sandboxBatch] = async <R>(work: (batch: SandboxBatch) => Promise<R>, options?: { draftOnly?: boolean }): Promise<R> => {
      const result = await originalBatch(work, options) as { result?: { outcome?: string } };
      if (!lostAfterCommit && result?.result?.outcome === 'accepted') {
        lostAfterCommit = true;
        throw new Error('connection lost after the sandbox commit');
      }
      return result as R;
    };
    let firstTry: Awaited<ReturnType<typeof request>> | undefined;
    try {
      firstTry = await request(base, 'POST', approvePath, tokens.get(owner), {});
    } finally {
      holder[sandboxBatch] = originalMethod;
    }
    assert.equal(lostAfterCommit, true, 'the commit ran before the answer was lost');
    assert.ok(firstTry);
    assert.equal(firstTry.status, 200, firstTry.text);
    const firstReceipt = (firstTry.json as { receipt: ManifestView['receipts'][number] }).receipt;
    assert.equal(firstReceipt.status, 'uncertain', 'the response shows the outcome as uncertain');
    assert.equal(firstReceipt.note, 'Commit result uncertain. Check the sandbox before retrying.');
    assert.deepEqual(firstReceipt.acceptedSteps, []);
    const unknown = await request(base, 'GET', `${manifestPath}/${manifest.id}`, tokens.get(owner));
    assert.equal(unknown.status, 200, unknown.text);
    const unknownManifest = unknown.json as ManifestView;
    assert.equal(unknownManifest.groupStates[group.groupId], 'uncertain', 'the screen reads the group as Uncertain');
    assert.equal(unknownManifest.receipts.at(-1)!.status, 'uncertain');
    assert.equal(unknownManifest.receipts.at(-1)!.note, 'Commit result uncertain. Check the sandbox before retrying.');
    assert.equal((await entries()).filter(text => text === 'H06 commit answer unknown').length, 1, 'the sandbox commit posted once');

    const recovered = await request(base, 'POST', approvePath, tokens.get(owner), {});
    assert.equal(recovered.status, 200, recovered.text);
    const recoveredBody = recovered.json as { receipt: ManifestView['receipts'][number] };
    assert.equal(recoveredBody.receipt.status, 'accepted');
    assert.equal(recoveredBody.receipt.note, 'Recovered receipt from the sandbox.');
    assert.deepEqual(recoveredBody.receipt.acceptedSteps, group.stepIds, 'the receipt is recovered without a second record');
    assert.equal((await entries()).filter(text => text === 'H06 commit answer unknown').length, 1, 'the retry records nothing twice');

    // 5. Roll back to the backup. The books go back; receipts, messages and logs from the run stay readable by the owner.
    const beforeRollback = await myData();
    const stopLog = beforeRollback.activity.find(row => row.action === 'AUTOMATION_STOP_CHANGED' && row.workspaceId === ws);
    const revokeLog = beforeRollback.activity.find(row => row.action === 'AGENT_GRANT_REVOKED' && row.workspaceId === ws);
    const recordingLog = beforeRollback.activity.find(row => row.action === 'AGENT_RECORDING_CHANGED' && row.workspaceId === ws);
    assert.ok(stopLog, 'the stop wrote a log the owner can read');
    assert.ok(revokeLog, 'the revocation wrote a log the owner can read');
    assert.ok(recordingLog, 'turning recording on wrote a log the owner can read');
    assert.ok(notification?.id, 'the message has an id');

    const restored = await command(owner, 'workspace.restorebackup', { backup });
    assert.equal(restored, 'ok');
    assert.deepEqual(await entries(), [], 'the rollback puts the books back to the backup');

    const manifestAfter = await request(base, 'GET', `${manifestPath}/${manifest.id}`, tokens.get(owner));
    assert.equal(manifestAfter.status, 200, manifestAfter.text);
    const keptManifest = manifestAfter.json as ManifestView;
    const keptReceipt = keptManifest.receipts.find(row => row.groupId === group.groupId);
    assert.equal(keptReceipt?.status, 'accepted', 'the recovered receipt survives the rollback');
    assert.equal(keptReceipt?.note, 'Recovered receipt from the sandbox.');
    assert.deepEqual(keptReceipt?.acceptedSteps, group.stepIds);

    const afterRollback = await myData();
    const keptMessage = afterRollback.notifications.find(row => row.id === notification!.id);
    assert.equal(keptMessage?.title, 'App run prepared work for you to check', 'the owner still reads the message after the rollback');
    for (const log of [stopLog, revokeLog, recordingLog]) {
      assert.ok(afterRollback.activity.some(row => row.id === log!.id), `the owner still reads the log ${String(log!.action)} after the rollback`);
    }
    const afterRevokeAgain = await app('/drafts', recording.token, paper(500, 'H06 after rollback'));
    assert.deepEqual([afterRevokeAgain.status, afterRevokeAgain.json.code], [401, 'AGENT_GRANT_REVOKED'], 'the rollback does not bring a revoked connection back');
  });
});
