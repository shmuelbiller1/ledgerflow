/**
 * SEC-4 — AI sandbox isolation and acceptance integrity, from the master handoff's P0.6
 * (AUTH-08/AUTH-09) and the defensive control catalog's AI & agents P0s: DEF-134 (excessive
 * agency — the agent can draft, only the person commits), DEF-135 (agent identity and
 * privilege — every tool call binds to one sandbox, one person, one workspace, the token's
 * own role), and DEF-136 (sandbox acceptance integrity — an approved change is bound to an
 * exact revision and revalidated at commit; stale, replayed and unconfirmed accepts are
 * refused with no partial live write).
 *
 * The sandbox overlay is the assistant's only writable surface: live rows stay untouched
 * until the person accepts, and the acceptance runs the recorded command through the same
 * central runner with the person's authority. This suite proves those properties over the
 * real HTTP layer with the two real principals — the person's session and the minted
 * assistant token (`lfa_…`): the agent cannot exceed its token's sandbox or role, cannot
 * reach any commit path, a stale revision accepts nothing, an accepted step undoes cleanly,
 * and a high-risk step applies only through its own two-step confirmation (accept-all skips
 * it; a mixed selection is refused; the bare selection answers the preview; only the
 * confirmed selection applies — and the live row is deleted exactly then, not before).
 *
 * Cross-tenant memory/retrieval and read-tool no-leak probes live in the SEC-2a/2b suites
 * (DEF-137/138); this file does not certify all of SEC-4.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  countRows, insertUser, makeAccount, makeWorkspace, mintJwt,
  request, restoreEnv, saveEnv, setTestEnv, startServer, withServer,
  type CreateApp, type Db,
} from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-4: AI sandbox isolation and acceptance integrity (DEF-134/135/136, AUTH-08/09)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s4a_${tag}`;
  const wsB = `ws_s4b_${tag}`;
  const ownerA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  let tokOwnerA = '';
  let tokBookkeeperA = '';
  let tokOwnerB = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const customerCount = async () => rows()('customers', wsA);
  const accountGone = async (id: string) => !(await db.collection('chartAccounts').doc(id).get()).exists;
  const snap = async () => ({
    customers: await customerCount(),
    audit: { A: await rows()('auditLogs', wsA), B: await rows()('auditLogs', wsB) },
    outbox: { A: await rows()('outboxEvents', wsA), B: await rows()('outboxEvents', wsB) },
  });

  // Sandbox flows over the real HTTP layer: the person router (session JWT) and the assistant
  // router (the minted lfa_ token). Suite-level helpers, one definition each.
  const open = (base: string, ws: string, token: string) => request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes`, token);
  const review = (base: string, ws: string, sid: string, token: string) => request(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${sid}`, token);
  const addStep = (base: string, ws: string, sid: string, token: string, command: string, input: unknown) =>
    request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sid}/steps`, token, { command, input });
  const agentAdd = (base: string, sid: string, assistantToken: string, command: string, input: unknown) =>
    request(base, 'POST', `/api/v1/sandboxes/${sid}/steps`, assistantToken, { command, input });
  const accept = (base: string, ws: string, sid: string, token: string, body: Record<string, unknown>) =>
    request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sid}/accept`, token, body);
  const undo = (base: string, ws: string, sid: string, stepId: string, token: string) =>
    request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sid}/steps/${stepId}/undo`, token);
  const codeOf = (r: { json?: unknown }) => (r.json as { code?: string })?.code;
  const stepsOfR = (r: { json?: unknown }) =>
    (r.json as { steps?: Array<{ id: string; command: string; state: string; input?: unknown }> })?.steps ?? [];

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec4');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[ownerA, 'ownerA'], [bookkeeperA, 'bkA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec4.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC4', ownerA, { [ownerA]: 'owner', [bookkeeperA]: 'bookkeeper' });
    await makeWorkspace(db, wsB, 'Bravo SEC4', ownerB, { [ownerB]: 'owner' });
    await makeAccount(db, `${wsA}_del`, wsA, '1999', 'SEC4 DeleteMe', 'Asset', 'Cash');

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec4.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec4.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec4.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('DEF-135/DEF-134: the agent is bound to one sandbox and one role, and no token path reaches a commit', async () => {
    await withServer(createApp!, async fresh => {
      const base = fresh;

      // The person opens sandboxes; each open mints the agent token bound to that sandbox.
      const s1 = await open(base, wsA, tokOwnerA);
      assert.equal(s1.status, 201, `owner opening a sandbox should succeed, got ${s1.status} (${s1.text.slice(0, 160)})`);
      const s1Id = (s1.json as { sandbox?: { id?: string }; assistant?: string }).sandbox?.id as string;
      const s1Assistant = (s1.json as { assistant?: { token?: string } }).assistant?.token as string;
      assert.ok(s1Id && s1Assistant, 'the open answer carries the sandbox id and the assistant token');
      const s2 = await open(base, wsA, tokBookkeeperA);
      const s2Id = (s2.json as { sandbox?: { id?: string } }).sandbox?.id as string;
      const s2Assistant = (s2.json as { assistant?: { token?: string } }).assistant?.token as string;
      assert.ok(s2Id && s2Assistant, 'the bookkeeper sandbox and token exist');

      // Guessed and malformed ids: refused before anything else, with no live side effect.
      const beforeGuess = await snap();
      const guessed = await review(base, wsA, crypto.randomUUID(), tokOwnerA);
      assert.equal(guessed.status, 404, `a guessed sandbox id must be 404, got ${guessed.status} (${guessed.text.slice(0, 160)})`);
      const malformed = await review(base, wsA, 'not-even-an-id', tokOwnerA);
      assert.equal(malformed.status, 400, `a malformed sandbox id must be 400, got ${malformed.status}`);
      const guessedAccept = await accept(base, wsA, crypto.randomUUID(), tokOwnerA, { revision: 'x' });
      assert.equal(guessedAccept.status, 404, `an accept on a guessed id must be 404, got ${guessedAccept.status}`);
      assert.deepEqual(await snap(), beforeGuess, 'the guessed-id refusals leave no financial, audit or outbox row');

      // Tenant binding: another workspace's sandbox is invisible under A's path, and A's own
      // sandbox does not open a door into B's books.
      const s3 = await open(base, wsB, tokOwnerB);
      const s3Id = (s3.json as { sandbox?: { id?: string } }).sandbox?.id as string;
      const foreign = await review(base, wsA, s3Id, tokOwnerA);
      assert.equal(foreign.status, 404, `B's sandbox under A's path must be 404, got ${foreign.status} (${foreign.text.slice(0, 160)})`);
      const crossWs = await review(base, wsB, s1Id, tokOwnerA);
      assert.equal(crossWs.status, 403, `A's owner addressing B's path must be 403, got ${crossWs.status} (${crossWs.text.slice(0, 160)})`);

      // The agent drafts inside its own sandbox (its purpose), but is bound to exactly it.
      const ownDraft = await agentAdd(base, s1Id, s1Assistant, 'customer.create', { customer: { name: `SEC4 Agent Co ${tag}` } });
      assert.equal(ownDraft.status, 201, `the assistant token drafting in its own sandbox should succeed, got ${ownDraft.status} (${ownDraft.text.slice(0, 160)})`);
      const mismatch = await agentAdd(base, s2Id, s1Assistant, 'customer.create', { customer: { name: 'Cross sandbox' } });
      assert.equal(mismatch.status, 403, `S1's token drafting in S2 must be 403, got ${mismatch.status} (${mismatch.text.slice(0, 160)})`);
      assert.equal(codeOf(mismatch), 'ASSISTANT_SANDBOX_MISMATCH', 'the refusal is the sandbox-mismatch one');

      // The token's role constrains the agent: the bookkeeper's token cannot draft an
      // owner/accountant-only chart command even for its own sandbox.
      const roleBound = await agentAdd(base, s2Id, s2Assistant, 'chartaccount.create', { code: '9999', name: `Agent Account ${tag}`, type: 'expense' });
      assert.equal(roleBound.status, 403, `the bookkeeper token must not draft an owner-only command, got ${roleBound.status} (${roleBound.text.slice(0, 160)})`);
      assert.equal(codeOf(roleBound), 'ROLE_REQUIRED', 'the refusal is the assistant-role one');

      // No commit path for the agent: the assistant router has no accept route at all, and the
      // person commit routes reject the assistant token at the door.
      const agentAcceptRoute = await request(base, 'POST', `/api/v1/sandboxes/${s1Id}/accept`, s1Assistant, { revision: 'x' });
      assert.equal(agentAcceptRoute.status, 404, `the assistant router must not expose accept, got ${agentAcceptRoute.status}`);
      const agentAcceptPerson = await accept(base, wsA, s1Id, s1Assistant, { revision: 'x' });
      assert.ok([401, 403].includes(agentAcceptPerson.status), `an assistant token on the person accept route must be 401/403, got ${agentAcceptPerson.status}`);
      const agentUndo = await undo(base, wsA, s1Id, crypto.randomUUID(), s1Assistant);
      assert.ok([401, 403].includes(agentUndo.status), `an assistant token on the undo route must be refused, got ${agentUndo.status}`);
      const agentOpen = await open(base, wsA, s1Assistant);
      assert.ok([401, 403].includes(agentOpen.status), `an assistant token must not open sandboxes, got ${agentOpen.status}`);

      // The person can also mint a fresh token for an existing sandbox through the token route;
      // the minted token drafts only inside that same sandbox.
      const minted = await request(base, 'POST', `/api/v1/workspaces/${wsA}/sandboxes/${s1Id}/token`, tokOwnerA);
      assert.equal(minted.status, 200, `the token route should mint for the owner, got ${minted.status} (${minted.text.slice(0, 160)})`);
      const mintedToken = (minted.json as { assistant?: { token?: string } }).assistant?.token as string;
      assert.ok(typeof mintedToken === 'string' && mintedToken.startsWith('lfa_'), 'the token route issues an lfa_ assistant token');
      const mintedDraft = await agentAdd(base, s1Id, mintedToken, 'customer.create', { customer: { name: `SEC4 Minted ${tag}` } });
      assert.equal(mintedDraft.status, 201, `the minted token drafts in its own sandbox, got ${mintedDraft.status} (${mintedDraft.text.slice(0, 160)})`);
      const mintedElsewhere = await agentAdd(base, s2Id, mintedToken, 'customer.create', { customer: { name: `SEC4 Stray ${tag}` } });
      assert.equal(mintedElsewhere.status, 403, `the minted token must not draft in another sandbox, got ${mintedElsewhere.status}`);
      assert.equal(await customerCount(), 0, 'nothing the agent did created a live customer');
    });
  });

  it('DEF-136: a stale revision accepts nothing; the current revision applies exactly the proposal; undo reverts; replay after close is refused', async () => {
    await withServer(createApp!, async fresh => {
      const base = fresh;
      const opened = await open(base, wsA, tokOwnerA);
      const sid = (opened.json as { sandbox?: { id?: string } }).sandbox?.id as string;
      assert.ok(sid, 'the case sandbox exists');

      // Draft one step: the overlay holds it, live rows do not move.
      const first = await addStep(base, wsA, sid, tokOwnerA, 'customer.create', { customer: { name: `SEC4 Alpha Co ${tag}` } });
      assert.equal(first.status, 201, `drafting customer.create should succeed, got ${first.status} (${first.text.slice(0, 160)})`);
      const rev1 = (first.json as { revision?: string }).revision as string;
      const step1 = stepsOfR(first)[0]?.id as string;
      assert.ok(rev1 && step1, 'the draft answer carries the revision and the step id');
      assert.equal(await customerCount(), 0, 'a drafted step must not touch live rows');

      // Drafting a second step changes the revision: the approval is bound to an exact state.
      const second = await addStep(base, wsA, sid, tokOwnerA, 'customer.create', { customer: { name: `SEC4 Beta Co ${tag}` } });
      assert.equal(second.status, 201, 'the second draft succeeds');
      const rev2 = (second.json as { revision?: string }).revision as string;
      assert.notEqual(rev2, rev1, 'the revision moves with the proposal');

      // AUTH-09 stale acceptance: the old revision answers review-changed and applies nothing.
      const stale = await accept(base, wsA, sid, tokOwnerA, { revision: rev1, stepIds: [step1] });
      assert.equal(stale.status, 200, `the stale accept should answer 200 review-changed, got ${stale.status} (${stale.text.slice(0, 200)})`);
      assert.equal((stale.json as { outcome?: string }).outcome, 'review-changed', 'the stale accept must be review-changed');
      assert.deepEqual((stale.json as { accepted?: string[] }).accepted, [], 'the stale accept applies no step');
      assert.equal(await customerCount(), 0, 'the stale accept writes no live row');
      const afterStale = await review(base, wsA, sid, tokOwnerA);
      assert.deepEqual(stepsOfR(afterStale).map(s => s.state), ['pending', 'pending'], 'both drafts stay unresolved after the stale accept');

      // The current revision applies exactly the selected proposal to the live books.
      const good = await accept(base, wsA, sid, tokOwnerA, { revision: rev2, stepIds: [step1] });
      assert.equal(good.status, 200, `the current-revision accept should succeed, got ${good.status} (${good.text.slice(0, 200)})`);
      assert.deepEqual((good.json as { accepted?: string[] }).accepted, [step1], 'exactly the selected step is accepted');
      assert.equal(await customerCount(), 1, 'the acceptance creates exactly one live customer');
      const stored = (await db.collection('customers').where('workspaceId', '==', wsA).get()).docs[0]?.data() as { name?: string } | undefined;
      assert.equal(stored?.name, `SEC4 Alpha Co ${tag}`, 'the live row is the proposed one, byte-for-byte in name');

      // customer.create records no inverse: its undo is refused honestly and the live row stays.
      const noInverse = await undo(base, wsA, sid, step1, tokOwnerA);
      assert.equal(noInverse.status, 409, `undoing a step with no inverse must be 409, got ${noInverse.status} (${noInverse.text.slice(0, 160)})`);
      assert.equal(codeOf(noInverse), 'SANDBOX_NO_INVERSE', 'the refusal is the no-inverse one');
      assert.equal(await customerCount(), 1, 'the refused undo leaves the live row in place');

      // A step WITH a recorded inverse (tasks.status) undoes cleanly: live row reverted.
      const task = await request(base, 'POST', '/api/v1/commands/tasks.create', tokOwnerA,
        { workspaceId: wsA, input: { task: { title: `SEC4 undo probe ${tag}`, assignee: ownerA } } });
      assert.equal(task.status, 200, `seeding the live task should succeed, got ${task.status} (${task.text.slice(0, 200)})`);
      const taskId = (task.json as { data?: { task?: { id?: string } } }).data?.task?.id as string;
      const flip = await addStep(base, wsA, sid, tokOwnerA, 'tasks.status', { taskId, status: 'done' });
      assert.equal(flip.status, 201, `drafting tasks.status should succeed, got ${flip.status} (${flip.text.slice(0, 200)})`);
      const rev3 = (flip.json as { revision?: string }).revision as string;
      const step3 = stepsOfR(flip).find(s => s.command === 'tasks.status')?.id as string;
      assert.ok(step3, 'the tasks.status draft has an id');
      const applied = await accept(base, wsA, sid, tokOwnerA, { revision: rev3, stepIds: [step3] });
      assert.equal(applied.status, 200, `accepting the task flip should succeed, got ${applied.status} (${applied.text.slice(0, 200)})`);
      assert.equal((await db.collection('documents').doc(taskId).get()).data()?.status, 'done', 'the acceptance set the live task done');
      const undone = await undo(base, wsA, sid, step3, tokOwnerA);
      assert.equal(undone.status, 200, `undoing the accepted step should succeed, got ${undone.status} (${undone.text.slice(0, 200)})`);
      assert.equal((await db.collection('documents').doc(taskId).get()).data()?.status, 'open', 'the undo reverts the live row through the recorded inverse');

      // Closing the sandbox (accepting the remaining draft) and then replaying an accept:
      // the closed binding is refused and the books stay as they were.
      const step2 = stepsOfR(second).find(s => JSON.stringify(s.input).includes('Beta'))?.id as string;
      assert.ok(step2, 'the Beta draft has an id');
      const current = await review(base, wsA, sid, tokOwnerA);
      const revCurrent = (current.json as { revision?: string }).revision as string;
      const close = await accept(base, wsA, sid, tokOwnerA, { revision: revCurrent, stepIds: [step2] });
      assert.equal(close.status, 200, `accepting the last draft should succeed, got ${close.status}`);
      assert.equal((close.json as { outcome?: string }).outcome, 'accepted');
      assert.equal(await customerCount(), 2);

      // The person closes the whole sandbox with the reject-all route; the undone step and the
      // accepted history stay in the closed binding, and a replayed accept is refused.
      const closeAll = await request(base, 'POST', `/api/v1/workspaces/${wsA}/sandboxes/${sid}/reject`, tokOwnerA,
        { revision: (close.json as { revision?: string }).revision });
      assert.equal(closeAll.status, 200, `reject-all should close the sandbox, got ${closeAll.status} (${closeAll.text.slice(0, 200)})`);
      assert.equal((closeAll.json as { outcome?: string }).outcome, 'closed');
      const replay = await accept(base, wsA, sid, tokOwnerA, { revision: revCurrent, stepIds: [step2] });
      assert.equal(replay.status, 404, `a replayed accept on a closed sandbox must be 404, got ${replay.status} (${replay.text.slice(0, 160)})`);
      assert.equal(await customerCount(), 2, 'the replayed accept writes nothing');
    });
  });

  it('DEF-134: a high-risk step is skipped by accept-all, refused in a mixed selection, and applies only through its own confirmed selection', async () => {
    await withServer(createApp!, async fresh => {
      const base = fresh;
      const baseCustomers = await customerCount();

      // Sandbox A: two ordinary drafts plus the high-risk one (chartaccount.delete, risk 'high').
      const a = await open(base, wsA, tokOwnerA);
      const sidA = (a.json as { sandbox?: { id?: string } }).sandbox?.id as string;
      await addStep(base, wsA, sidA, tokOwnerA, 'customer.create', { customer: { name: `SEC4 Gamma Co ${tag}` } });
      await addStep(base, wsA, sidA, tokOwnerA, 'customer.create', { customer: { name: `SEC4 Delta Co ${tag}` } });
      const hr = await addStep(base, wsA, sidA, tokOwnerA, 'chartaccount.delete', { id: `${wsA}_del` });
      assert.equal(hr.status, 201, `drafting the high-risk step should succeed, got ${hr.status} (${hr.text.slice(0, 200)})`);
      const rev = (hr.json as { revision?: string }).revision as string;
      const hrId = stepsOfR(hr).find(s => s.command === 'chartaccount.delete')?.id as string;
      assert.ok(hrId, 'the high-risk step has an id');

      // Accept-all skips the high-risk step and applies only the ordinary ones.
      const all = await accept(base, wsA, sidA, tokOwnerA, { revision: rev });
      assert.equal(all.status, 200, `accept-all should succeed, got ${all.status} (${all.text.slice(0, 200)})`);
      assert.deepEqual((all.json as { skipped?: string[] }).skipped, [hrId], 'accept-all skips exactly the high-risk step');
      assert.equal(await customerCount(), baseCustomers + 2, 'the ordinary drafts applied');
      assert.equal(await accountGone(`${wsA}_del`), false, 'the high-risk deletion did NOT apply');

      // Free the person's sandbox slot: reject-all closes sandbox A (nothing left to apply).
      const closeA = await request(base, 'POST', `/api/v1/workspaces/${wsA}/sandboxes/${sidA}/reject`, tokOwnerA,
        { revision: (all.json as { revision?: string }).revision });
      assert.equal(closeA.status, 200, `reject-all should close sandbox A, got ${closeA.status} (${closeA.text.slice(0, 200)})`);

      // Sandbox B: the high-risk step plus one ordinary draft, both pending. A mixed selection
      // naming the high-risk step is refused outright (accept-all had removed the skipped step,
      // so the confirmation flow gets its own sandbox).
      const b = await open(base, wsA, tokOwnerA);
      const sidB = (b.json as { sandbox?: { id?: string } }).sandbox?.id as string;
      const e = await addStep(base, wsA, sidB, tokOwnerA, 'customer.create', { customer: { name: `SEC4 Epsilon Co ${tag}` } });
      const hr2 = await addStep(base, wsA, sidB, tokOwnerA, 'chartaccount.delete', { id: `${wsA}_del` });
      const revB = (hr2.json as { revision?: string }).revision as string;
      const hr2Id = stepsOfR(hr2).find(s => s.command === 'chartaccount.delete')?.id as string;
      const eId = stepsOfR(e).find(s => s.command === 'customer.create')?.id as string;
      assert.ok(hr2Id && eId, 'both pending drafts have ids');
      const mixed = await accept(base, wsA, sidB, tokOwnerA, { revision: revB, stepIds: [hr2Id, eId] });
      assert.equal(mixed.status, 409, `a mixed selection with the high-risk step must be 409, got ${mixed.status} (${mixed.text.slice(0, 200)})`);
      assert.equal(codeOf(mixed), 'SANDBOX_HIGH_RISK_ALONE', 'the refusal is the high-risk-alone one');
      assert.equal(await accountGone(`${wsA}_del`), false, 'the mixed refusal applied nothing');
      assert.equal(await customerCount(), baseCustomers + 2, 'the mixed refusal applied nothing');

      // The bare selection answers 409 with the preview, asking for the explicit confirmation.
      const bare = await accept(base, wsA, sidB, tokOwnerA, { revision: revB, stepIds: [hr2Id] });
      assert.equal(bare.status, 409, `the bare high-risk selection must be 409, got ${bare.status} (${bare.text.slice(0, 200)})`);
      assert.equal(codeOf(bare), 'SANDBOX_HIGH_RISK_CONFIRM', 'the refusal is the confirm-one one');
      assert.ok(JSON.stringify(bare.json).includes('preview'), 'the 409 carries the step preview for the screen');

      // Only the confirmed selection applies — and exactly then the live account disappears.
      const confirmed = await accept(base, wsA, sidB, tokOwnerA, { revision: revB, stepIds: [hr2Id], confirmHighRisk: hr2Id });
      assert.equal(confirmed.status, 200, `the confirmed high-risk accept should succeed, got ${confirmed.status} (${confirmed.text.slice(0, 200)})`);
      assert.deepEqual((confirmed.json as { accepted?: string[] }).accepted, [hr2Id]);
      assert.equal(await accountGone(`${wsA}_del`), true, 'the confirmed acceptance deletes exactly that account');
      assert.equal(await customerCount(), baseCustomers + 2, 'the confirmed acceptance changes nothing else');
    });
  });
});
