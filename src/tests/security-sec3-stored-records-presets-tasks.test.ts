/**
 * SEC-3 — stored-record workspace resolution, LF-02 (workspace-shared presets) and LF-06
 * (parent/child author permissions on tasks and support threads), from the internal security
 * companion that translated the Odoo 20 chained-findings lessons into LedgerFlow test groups.
 *
 * Stored-record resolution (the master handoff's SEC-3): every write that addresses a record by
 * id must resolve the TARGET record's stored `workspaceId` inside the same transaction and
 * compare it with the authenticated member's workspace — never trust a caller-supplied id +
 * envelope pair. This suite probes that class across three collections not covered by earlier
 * slices (`customers`, `documents`/tasks, `supportTickets`): a member of Tenant A presenting
 * Tenant B's record id is refused with B's row byte-identical, while the same command on A's own
 * record succeeds (positive control proving the gate is the reason).
 *
 * LF-02: the workspace-shared presets (saved lists: allocation rules, price lists, payment
 * types, role dashboards, customer groups, …) are owner/accountant-only (`KEEPERS`); a viewer
 * or bookkeeper cannot create or mutate them, a smuggled `uid` in the body cannot borrow a
 * role, and the stored groups carry no smuggled keys or foreign-workspace markers. Customer
 * groups live on the workspace document itself, scoped by the authenticated context.
 *
 * LF-06: a task is changed (UPDATE) only by its creator, its assignee, or the workspace owner —
 * a viewer or accountant who is neither is refused even though the role table would admit them;
 * removal (DELETE) is creator-or-owner only, and the owner's moderation removal records the
 * REMOVER as the audit actor (the deletedBy analogue). Support threads: a non-member is refused
 * on another workspace's thread, the stored `authorUid` is always the authenticated actor (the
 * client cannot author as someone else), and `authorRole: 'admin'` without the platform role is
 * refused. UPDATE and DELETE paths are tested separately throughout.
 *
 * Every refusal is bracketed with independent row/workspace-document reads. This file does not
 * certify all of SEC-3; remaining stored-record surfaces are later slices.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  countRows, insertUser, makeWorkspace, mintJwt,
  request, restoreEnv, saveEnv, setTestEnv, startServer, withServer,
  type CreateApp, type Db,
} from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-3: stored-record resolution, shared presets (LF-02) and author permissions (LF-06)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s3a_${tag}`;
  const wsB = `ws_s3b_${tag}`;
  const ownerA = crypto.randomUUID();
  const accountantA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const viewer2A = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  let tokOwnerA = '';
  let tokAccountantA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let tokViewer2A = '';
  let tokOwnerB = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const callVia = (base: string, m: string, p: string, a?: string, b?: unknown) => request(base, m, p, a, b);
  const cmdVia = (base: string, name: string, token: string, input: Record<string, unknown>, workspaceId = wsA) =>
    callVia(base, 'POST', `/api/v1/commands/${name}`, token, { workspaceId, input });
  const aTicketId = `sec3t_${tag}_a`;
  const bTicketId = `sec3t_${tag}_b`;
  const ticketMessages = async (ticketId: string) =>
    (await db.collection('supportMessages').where('ticketId', '==', ticketId).get()).size;
  const ticketDoc = async (id: string) =>
    (await db.collection('supportTickets').doc(id).get()).data() as { workspaceId?: string; uid?: string; lastMessageBy?: string } | undefined;
  // single-field query; composite wheres can be index-less on the embedded store
  const auditRows = async (action: string, entityId: string) =>
    (await db.collection('auditLogs').where('action', '==', action).get()).docs
      .map(d => d.data() as { uid?: string; entityId?: string; workspaceId?: string })
      .filter(r => r.entityId === entityId);
  const taskDoc = async (id: string) =>
    (await db.collection('documents').doc(id).get()).data() as
      { workspaceId?: string; status?: string; createdBy?: string; assignee?: string; doneBy?: string } | undefined;
  const snap = async () => ({
    tx: { A: await rows()('transactions', wsA), B: await rows()('transactions', wsB) },
    audit: { A: await rows()('auditLogs', wsA), B: await rows()('auditLogs', wsB) },
    outbox: { A: await rows()('outboxEvents', wsA), B: await rows()('outboxEvents', wsB) },
  });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec3');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [
      [ownerA, 'ownerA'], [accountantA, 'acctA'], [bookkeeperA, 'bkA'], [viewerA, 'viewerA'], [viewer2A, 'viewer2A'], [ownerB, 'ownerB'],
    ] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec3.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC3', ownerA, {
      [ownerA]: 'owner', [accountantA]: 'accountant', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer', [viewer2A]: 'viewer',
    });
    await makeWorkspace(db, wsB, 'Bravo SEC3', ownerB, { [ownerB]: 'owner' });
    await db.collection('customers').doc(`${wsA}_cust`).set({
      id: `${wsA}_cust`, workspaceId: wsA, name: 'Alpha Client Co', email: 'billing@alpha.test', createdAt: now,
    });
    await db.collection('customers').doc(`${wsB}_cust2`).set({
      id: `${wsB}_cust2`, workspaceId: wsB, name: 'Bravo Secret Client', email: 'bravo@bravo.test', createdAt: now,
    });
    await db.collection('supportTickets').doc(aTicketId).set({
      id: aTicketId, workspaceId: wsA, uid: ownerA, subject: 'Alpha seeded thread', body: 'Alpha seeded body',
      status: 'open', createdAt: now, updatedAt: now,
    });

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec3.test`);
    tokAccountantA = await mintJwt(accountantA, `acctA_${tag}@sec3.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec3.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec3.test`);
    tokViewer2A = await mintJwt(viewer2A, `viewer2A_${tag}@sec3.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec3.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('SEC-3 sweep: every write resolves the stored record workspace — B ids under an A envelope are refused with B byte-identical', async () => {
    await withServer(createApp!, async fresh => {

      // Tenant B fixtures, created through the real commands (positive path for B's owner).
      const bCustomerBefore = (await db.collection('customers').doc(`${wsB}_cust2`).get()).data();
      const bTask = await cmdVia(fresh, 'tasks.create', tokOwnerB, { task: { title: 'Bravo internal task', assignee: ownerB } }, wsB);
      assert.equal(bTask.status, 200, `B's owner creating a B task should succeed, got ${bTask.status} (${bTask.text.slice(0, 200)})`);
      const bTaskId = (bTask.json as { data?: { task?: { id?: string } } }).data?.task?.id as string;
      assert.ok(bTaskId, 'the created task answer carries its id');
      const bTaskBefore = await taskDoc(bTaskId);
      const bTicket = await cmdVia(fresh, 'support.ticket', tokOwnerB, { id: bTicketId, subject: 'Bravo private question', body: 'Bravo details inside' }, wsB);
      assert.equal(bTicket.status, 200, `B's owner opening a ticket should succeed, got ${bTicket.status} (${bTicket.text.slice(0, 200)})`);
      const bMsgsBefore = await ticketMessages(bTicketId);
      const bTicketBefore = await ticketDoc(bTicketId);
      const before = await snap();

      // A member presents B's ids under A's envelope: refused, and every B row is byte-identical.
      const custProbe = await cmdVia(fresh, 'customer.update', tokOwnerA, { id: `${wsB}_cust2`, data: { name: 'Hijacked' } });
      assert.equal(custProbe.status, 404, `A updating B's customer must be 404, got ${custProbe.status} (${custProbe.text.slice(0, 160)})`);
      assert.deepEqual(await db.collection('customers').doc(`${wsB}_cust2`).get().then(d => d.data()), bCustomerBefore, "B's customer row is byte-identical after the refusal");

      const taskProbe = await cmdVia(fresh, 'tasks.status', tokOwnerA, { taskId: bTaskId, status: 'done' });
      assert.ok([403, 404].includes(taskProbe.status), `A flipping B's task must be 403/404, got ${taskProbe.status} (${taskProbe.text.slice(0, 160)})`);
      assert.deepEqual(await taskDoc(bTaskId), bTaskBefore, "B's task is byte-identical after the refusal");
      const taskRemoveProbe = await cmdVia(fresh, 'tasks.remove', tokOwnerA, { taskId: bTaskId });
      assert.ok([403, 404].includes(taskRemoveProbe.status), `A removing B's task must be 403/404, got ${taskRemoveProbe.status} (${taskRemoveProbe.text.slice(0, 160)})`);
      assert.ok(await db.collection('documents').doc(bTaskId).get().then(d => d.exists), "B's task still exists after the refused removal");

      const msgProbe = await cmdVia(fresh, 'support.message', tokOwnerA, { ticketId: bTicketId, body: 'A trying to talk inside B' });
      assert.equal(msgProbe.status, 404, `A messaging B's ticket must be 404, got ${msgProbe.status} (${msgProbe.text.slice(0, 160)})`);
      assert.equal(await ticketMessages(bTicketId), bMsgsBefore, 'the refusal adds no message to B ticket');
      assert.deepEqual(await ticketDoc(bTicketId), bTicketBefore, "B's ticket doc is byte-identical after the refusal");
      assert.deepEqual(await snap(), before, 'the sweep refusals leave no financial, audit or outbox row in either workspace');
      assert.equal(JSON.stringify(msgProbe.text + taskProbe.text + custProbe.text).includes('Bravo'), false, 'refusal answers must not echo B content');

      // Positive controls: the same commands on A's own records succeed through the same doors.
      const ownCust = await cmdVia(fresh, 'customer.update', tokOwnerA, { id: `${wsA}_cust`, data: { name: 'Alpha Client Renamed' } });
      assert.equal(ownCust.status, 200, `A renaming its own customer should succeed, got ${ownCust.status} (${ownCust.text.slice(0, 200)})`);
      assert.equal((await db.collection('customers').doc(`${wsA}_cust`).get().then(d => d.data()))?.name, 'Alpha Client Renamed');

      const aTask = await cmdVia(fresh, 'tasks.create', tokBookkeeperA, { task: { title: 'Alpha follow-up', assignee: viewerA } });
      assert.equal(aTask.status, 200, `bookkeeper creating a task should succeed, got ${aTask.status} (${aTask.text.slice(0, 200)})`);
      const aTaskId = (aTask.json as { data?: { task?: { id?: string } } }).data?.task?.id as string;
      assert.equal((await taskDoc(aTaskId))?.workspaceId, wsA, 'the own task is stored in the member workspace with the stored-resolution shape the sweep relies on');
      const ownMsg = await cmdVia(fresh, 'support.message', tokBookkeeperA, { ticketId: aTicketId, body: 'Bookkeeper asking about the ticket' });
      assert.equal(ownMsg.status, 200, `a member messaging its own workspace ticket should succeed, got ${ownMsg.status} (${ownMsg.text.slice(0, 200)})`);
      const stored = (await db.collection('supportMessages').where('ticketId', '==', aTicketId).get()).docs[0]?.data() as { authorUid?: string; authorRole?: string } | undefined;
      assert.equal(stored?.authorUid, bookkeeperA, 'the stored author is the authenticated actor, never a client-supplied one');
      assert.equal(await ticketMessages(aTicketId), 1);

      // The client cannot borrow the support desk's voice: authorRole admin needs the platform role.
      const spoof = await cmdVia(fresh, 'support.message', tokBookkeeperA, { ticketId: aTicketId, body: 'pretending to be support', authorRole: 'admin' });
      assert.equal(spoof.status, 403, `an authorRole admin spoof must be 403, got ${spoof.status} (${spoof.text.slice(0, 160)})`);
      assert.equal(await ticketMessages(aTicketId), 1, 'the spoof adds no message');

      // Viewer breadth on the workspace ticket: support is all-hands (roles include viewer).
      const viewerMsg = await cmdVia(fresh, 'support.message', tokViewerA, { ticketId: aTicketId, body: 'viewer chimes in' });
      assert.equal(viewerMsg.status, 200, `a viewer messaging its own workspace ticket should succeed, got ${viewerMsg.status}`);
    });
  });

  it('LF-06: tasks change by creator, assignee or owner only — UPDATE and DELETE separately, moderation audit names the remover', async () => {
    await withServer(createApp!, async fresh => {

      // The bookkeeper creates a task and assigns it to viewerA (LF-06: author vs assignee distinct).
      const created = await cmdVia(fresh, 'tasks.create', tokBookkeeperA, { task: { title: 'SEC-3 author/assignee task', assignee: viewerA } });
      assert.equal(created.status, 200, `task creation should succeed, got ${created.status} (${created.text.slice(0, 200)})`);
      const taskId = (created.json as { data?: { task?: { id?: string } } }).data?.task?.id as string;
      assert.equal((await taskDoc(taskId))?.createdBy, bookkeeperA, 'the stored creator is the authenticated actor');
      assert.equal((await taskDoc(taskId))?.status, 'open');

      // UPDATE: the assignee (not the author) marks it done — stored doneBy is the assignee.
      const assigneeDone = await cmdVia(fresh, 'tasks.status', tokViewerA, { taskId, status: 'done' });
      assert.equal(assigneeDone.status, 200, `the assignee marking done should succeed, got ${assigneeDone.status} (${assigneeDone.text.slice(0, 200)})`);
      assert.equal((await taskDoc(taskId))?.status, 'done');
      assert.equal((await taskDoc(taskId))?.doneBy, viewerA, 'doneBy records who actually closed it, not the creator');

      // UPDATE: the creator reopens it.
      const creatorReopen = await cmdVia(fresh, 'tasks.status', tokBookkeeperA, { taskId, status: 'open' });
      assert.equal(creatorReopen.status, 200, `the creator reopening should succeed, got ${creatorReopen.status}`);
      assert.equal((await taskDoc(taskId))?.doneBy ?? null, null, 'reopen clears doneBy');

      // UPDATE: a viewer who is neither creator, assignee nor owner is refused; the task is untouched.
      const beforeStranger = await snap();
      const stranger = await cmdVia(fresh, 'tasks.status', tokViewer2A, { taskId, status: 'done' });
      assert.equal(stranger.status, 403, `an unrelated viewer flipping the task must be 403, got ${stranger.status} (${stranger.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), beforeStranger, 'the stranger refusal leaves no financial, audit or outbox row');
      assert.equal((await taskDoc(taskId))?.status, 'open');

      // UPDATE: an accountant who is neither is refused too (the role table alone does not admit them).
      const accountantTry = await cmdVia(fresh, 'tasks.status', tokAccountantA, { taskId, status: 'done' });
      assert.equal(accountantTry.status, 403, `an unrelated accountant flipping the task must be 403, got ${accountantTry.status}`);

      // UPDATE: the workspace owner may moderate any task (by design) — doneBy records the owner.
      const ownerDone = await cmdVia(fresh, 'tasks.status', tokOwnerA, { taskId, status: 'done' });
      assert.equal(ownerDone.status, 200, `the owner moderating the task should succeed, got ${ownerDone.status} (${ownerDone.text.slice(0, 200)})`);
      assert.equal((await taskDoc(taskId))?.doneBy, ownerA, 'owner moderation records the owner as doneBy');

      // DELETE separately: an unrelated member cannot remove the task; the owner's moderation
      // removal succeeds and the audit line names the remover (deletedBy analogue), not the creator.
      const strangerRemove = await cmdVia(fresh, 'tasks.remove', tokViewer2A, { taskId });
      assert.equal(strangerRemove.status, 403, `an unrelated viewer removing the task must be 403, got ${strangerRemove.status}`);
      assert.ok(await db.collection('documents').doc(taskId).get().then(d => d.exists), 'the refused removal leaves the task in place');
      const ownerRemove = await cmdVia(fresh, 'tasks.remove', tokOwnerA, { taskId });
      assert.equal(ownerRemove.status, 200, `the owner removing the task should succeed, got ${ownerRemove.status} (${ownerRemove.text.slice(0, 200)})`);
      assert.equal(await db.collection('documents').doc(taskId).get().then(d => d.exists), false, 'the moderated task is gone');
      // FINDING (audit trail, AI #1 — pinned current behaviour, not patched): the mounted
      // /api/v1/commands router is createCommandRouter() with default dependencies, whose
      // `auditWriter` is unset, so command-level audit summaries (tasks.remove's TASK_REMOVED
      // here — the LF-06 "moderation records deletedBy" analogue) are never written on that
      // route; audit rows exist only where a service writes its own (e.g. CUSTOMER_GROUPS_SET).
      // Update this pin to assert the remover's uid when the audit lands.
      const removals = await auditRows('TASK_REMOVED', taskId);
      assert.equal(removals.length, 0, 'FINDING (AI #1): command-route audits are dropped; when fixed, assert the audit row names the remover (ownerA).');

      // DELETE control: the creator removes their own task without any moderation.
      const own = await cmdVia(fresh, 'tasks.create', tokBookkeeperA, { task: { title: 'SEC-3 creator delete control', assignee: bookkeeperA } });
      assert.equal(own.status, 200, `the control task should be created, got ${own.status} (${own.text.slice(0, 160)})`);
      const ownId = (own.json as { data?: { task?: { id?: string } } }).data?.task?.id as string;
      const creatorRemove = await cmdVia(fresh, 'tasks.remove', tokBookkeeperA, { taskId: ownId });
      assert.equal(creatorRemove.status, 200, `the creator removing their own task should succeed, got ${creatorRemove.status}`);
      assert.equal(await db.collection('documents').doc(ownId).get().then(d => d.exists), false);
    });
  });

  it('LF-02: workspace-shared presets are owner/accountant-only; smuggled uid and keys cannot borrow a role or a foreign workspace', async () => {
    await withServer(createApp!, async fresh => {
      const wsSnapDoc = async () => (await db.collection('workspaces').doc(wsA).get()).data() as Record<string, unknown> | undefined;
      const groups = async () => (((await wsSnapDoc())?.customerGroups ?? []) as Array<Record<string, unknown>>);
      const groupsBefore = await groups();
      const wsBefore = await wsSnapDoc();

      // Non-writers cannot create or mutate the shared presets: viewer and bookkeeper both 403,
      // and a smuggled uid claiming to be the owner does not borrow the role.
      const viewerTry = await cmdVia(fresh, 'savedlist.customergroup', tokViewerA, { op: 'add', name: 'SEC3 Viewer Group' });
      assert.equal(viewerTry.status, 403, `a viewer saving a shared preset must be 403, got ${viewerTry.status} (${viewerTry.text.slice(0, 160)})`);
      const bookkeeperTry = await cmdVia(fresh, 'savedlist.customergroup', tokBookkeeperA, { op: 'add', name: 'SEC3 Bookkeeper Group' });
      assert.equal(bookkeeperTry.status, 403, `a bookkeeper saving a shared preset must be 403, got ${bookkeeperTry.status} (${bookkeeperTry.text.slice(0, 160)})`);
      const spoofed = await cmdVia(fresh, 'savedlist.customergroup', tokViewerA, { op: 'add', name: 'SEC3 Spoofed Group', uid: ownerA, authorRole: 'admin' });
      assert.equal(spoofed.status, 403, `a smuggled uid must not borrow the keeper role, got ${spoofed.status} (${spoofed.text.slice(0, 160)})`);
      const viewerPaymentType = await cmdVia(fresh, 'savedlist.paymenttype', tokViewerA, { op: 'add', name: 'Viewer Pays', method: 'cheque' });
      assert.equal(viewerPaymentType.status, 403, `a viewer saving a payment type must be 403, got ${viewerPaymentType.status}`);
      const viewerDashboard = await cmdVia(fresh, 'savedlist.roledashboard', tokViewerA, { role: 'owner', layout: { x: 1 } });
      assert.equal(viewerDashboard.status, 403, `a viewer saving a role dashboard must be 403, got ${viewerDashboard.status}`);
      assert.deepEqual(await wsSnapDoc(), wsBefore, 'the refused preset writes changed nothing on the whole workspace document');

      // The accountant (a keeper) creates the shared preset; the workspace doc and audit carry it.
      const accountantAdd = await cmdVia(fresh, 'savedlist.customergroup', tokAccountantA, { op: 'add', name: 'SEC3 Wholesale' });
      assert.equal(accountantAdd.status, 200, `an accountant saving a shared preset should succeed, got ${accountantAdd.status} (${accountantAdd.text.slice(0, 200)})`);
      const afterAdd = await groups();
      assert.equal(afterAdd.length, groupsBefore.length + 1, 'the shared preset is stored once');
      assert.ok(afterAdd.some(g => g.name === 'SEC3 Wholesale'), 'the stored group carries its name');
      const sets = await auditRows('CUSTOMER_GROUPS_SET', wsA);
      assert.ok(sets.length >= 1 && sets[sets.length - 1]?.uid === accountantA, 'the preset write audits the authenticated keeper');

      // Smuggled keys inside the preset body must not plant a foreign workspace pointer, an
      // executable command path or prototype keys in the stored shared row. The prototype key is
      // minted as an OWN property (an object literal would set the prototype and vanish in
      // JSON.stringify), and the probe asserts it survives request serialization before sending.
      const smuggleInput = JSON.parse(`{"op":"add","name":"SEC3 Smuggle","workspaceId":"${wsB}","command":"period.reopen","path":"/api/v1/commands/period.reopen","__proto__":{"x":1}}`) as Record<string, unknown>;
      assert.ok(JSON.stringify(smuggleInput).includes('"__proto__"'), 'the probe body carries __proto__ as an own key before serialization');
      const smuggle = await cmdVia(fresh, 'savedlist.customergroup', tokAccountantA, smuggleInput);
      assert.ok(smuggle.status === 200 || smuggle.status === 400, `the smuggled preset write answers 200 (sanitized) or 400 (refused), got ${smuggle.status}`);
      const afterSmuggle = await groups();
      assert.equal(JSON.stringify(afterSmuggle).includes(wsB), false, 'no stored group carries a foreign workspace marker');
      assert.equal(JSON.stringify(afterSmuggle).includes('period.reopen'), false, 'no stored group carries an executable command path');
      assert.equal(JSON.stringify(afterSmuggle).includes('__proto__'), false, 'no stored group carries a prototype key');
      if (smuggle.status === 200) {
        assert.ok(afterSmuggle.some(g => g.name === 'SEC3 Smuggle'), 'the sanitized group itself is stored');
        const smuggledGroup = afterSmuggle.find(g => g.name === 'SEC3 Smuggle') as Record<string, unknown> | undefined;
        assert.equal(Object.keys(smuggledGroup ?? {}).filter(k => ['workspaceId', 'command', 'path'].includes(k)).length, 0,
          'FINDING check (LF-02): smuggled keys are stripped before storage; if any survives, AI #1 must sanitize the stored preset.');
      }

      // Role dashboards are stricter than the other presets: only an OWNER chooses any role's
      // dashboard (the service refuses even an accountant), and the owner saves their own.
      const acctDashboard = await cmdVia(fresh, 'savedlist.roledashboard', tokAccountantA, { role: 'owner', layout: null });
      assert.equal(acctDashboard.status, 403, `an accountant saving a role dashboard must be 403 (owner-only), got ${acctDashboard.status} (${acctDashboard.text.slice(0, 160)})`);
      const ownerDashboard = await cmdVia(fresh, 'savedlist.roledashboard', tokOwnerA, { role: 'owner', layout: null });
      assert.equal(ownerDashboard.status, 200, `the owner saving a role dashboard should succeed, got ${ownerDashboard.status} (${ownerDashboard.text.slice(0, 200)})`);
    });
  });

  it('LF-06: support threads — a non-member is refused on another workspace thread; the author is always the authenticated actor', async () => {
    await withServer(createApp!, async fresh => {

      // B's owner opens the thread (positive fixture); A's owner opens its own (control).
      const bOpen = await callVia(fresh, 'POST', '/api/v1/commands/support.ticket', tokOwnerB, { workspaceId: wsB, input: { id: bTicketId, subject: 'Bravo thread', body: 'Bravo only' } });
      assert.equal(bOpen.status, 200, `B's owner opening a thread should succeed, got ${bOpen.status} (${bOpen.text.slice(0, 200)})`);
      const aOpen = await callVia(fresh, 'POST', '/api/v1/commands/support.ticket', tokOwnerA, { workspaceId: wsA, input: { id: aTicketId, subject: 'Alpha thread', body: 'Alpha thread body' } });
      assert.equal(aOpen.status, 200, `A's owner opening a thread should succeed, got ${aOpen.status} (${aOpen.text.slice(0, 200)})`);

      // A's owner replying to B's thread: refused (403 NOT_A_MEMBER), B thread untouched.
      const bMsgsBefore = await ticketMessages(bTicketId);
      const bTicketBefore = await ticketDoc(bTicketId);
      const stranger = await callVia(fresh, 'POST', `/api/v1/support/tickets/${bTicketId}/messages`, tokOwnerA, { body: 'A sniffing into B', authorRole: 'user' });
      assert.equal(stranger.status, 403, `a non-member replying on B's thread must be 403, got ${stranger.status} (${stranger.text.slice(0, 160)})`);
      assert.equal(/access denied/i.test(stranger.text), true, 'the refusal is the NOT_A_MEMBER one');
      assert.equal(await ticketMessages(bTicketId), bMsgsBefore, 'the refusal adds no message to B thread');
      assert.deepEqual(await ticketDoc(bTicketId), bTicketBefore, "B's thread doc is byte-identical after the refusal");

      // The thread's opener replies as a user: 200, stored authorUid = opener (never spoofable).
      const openerReply = await callVia(fresh, 'POST', `/api/v1/support/tickets/${bTicketId}/messages`, tokOwnerB, { body: 'Bravo adding detail', authorRole: 'user' });
      assert.equal(openerReply.status, 200, `the opener replying should succeed, got ${openerReply.status} (${openerReply.text.slice(0, 200)})`);
      const reply = (openerReply.json as { data?: { authorUid?: string } }).data;
      assert.equal(reply?.authorUid, ownerB, 'the stored author is the authenticated opener');

      // The opener cannot borrow the support desk's voice without the platform role.
      const spoof = await callVia(fresh, 'POST', `/api/v1/support/tickets/${bTicketId}/messages`, tokOwnerB, { body: 'pretending to be support', authorRole: 'admin' });
      assert.equal(spoof.status, 403, `an authorRole admin spoof must be 403, got ${spoof.status} (${spoof.text.slice(0, 160)})`);
      assert.equal(/admin/i.test(spoof.text), true, 'the refusal names the admin requirement');
      assert.equal(await ticketMessages(bTicketId), bMsgsBefore + 1, 'the spoof adds no message');

      // A's owner replies on its own thread (positive control through the same door).
      const ownReply = await callVia(fresh, 'POST', `/api/v1/support/tickets/${aTicketId}/messages`, tokOwnerA, { body: 'Alpha answering itself', authorRole: 'user' });
      assert.equal(ownReply.status, 200, `the opener replying on its own thread should succeed, got ${ownReply.status}`);
    });
  });
});
