import { Server } from 'node:http';
import crypto from 'node:crypto';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  countRows, insertUser, makeWorkspace, mintJwt, request,
  restoreEnv, saveEnv, setTestEnv, startServer, type Db, type CreateApp,
} from './helpers/secHarness';

/**
 * SEC-6: money integrity through the ledger doors (handoff P0.5 financial integrity; FIN-01/02/03)
 * plus the queued audit of journal.intercompany's IMPLICIT idempotency key (ID-01, PR #1002).
 *
 * Findings pinned for AI #1 (never patched tests-only): none reproduced. The implicit content key
 * behaves exactly as designed: a headerless retry of the same transfer replays the stored result
 * (one posting), the same content from a different actor is 409 (actor-scoped), distinct content
 * posts, and the replay window bounds false dedupe. Refusals are transactional: an unbalanced or
 * foreign-account entry, and an intercompany transfer whose SOURCE or TARGET period is closed,
 * leave both books untouched. Reversal and transfer authorization hold for viewer, non-member and
 * target-non-member actors.
 *
 * Not duplicated here (already proven): SEC-2c pinned the idempotency AUTHORIZATION ordering and
 * the actor-scoping principle on a non-money command; SEC-2d pinned period.close, the period gate
 * on other posting commands and the smuggled-bypass-flag refusals; SEC-2a pinned the browser-role
 * write denials (the direct-update alternative path).
 */

describe('SEC-6: money integrity through the ledger doors (FIN-01/02/03)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s6a_${tag}`;
  const wsB = `ws_s6b_${tag}`;
  const ownerA = crypto.randomUUID();
  const accountantA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  let tokOwnerA = '';
  let tokAccountantA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let tokOwnerB = '';
  let cashA = '';
  let cashB = '';
  let expenseA = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const txCount = async (ws: string) => rows()('transactions', ws);

  // Suite-level command helper (one definition): the command envelope takes workspaceId + input.
  const base = () => `http://127.0.0.1:${(server!.address() as import('node:net').AddressInfo).port}`;
  const cmd = (name: string, auth: string, input: unknown, workspaceId: string = wsA) =>
    request(base(), 'POST', `/api/v1/commands/${name}`, auth, { workspaceId, input });
  const transfer = (auth: string, amountCents: number, date?: string) => cmd('journal.intercompany', auth, {
    sourceWorkspaceId: wsA, targetWorkspaceId: wsB, amountCents, description: `SEC6 transfer ${amountCents}`, ...(date ? { date } : {}),
  });
  const transferRaw = async (auth: string, body: unknown) => {
    const res = await fetch(`${base()}/api/v1/commands/journal.intercompany`, {
      method: 'POST',
      headers: { 'X-LedgerFlow-Request': '1', Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, text, json };
  };
  const wsDoc = async (ws: string) => (await db.collection('workspaces').doc(ws).get()).data();

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec6');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[ownerA, 'ownerA'], [accountantA, 'acctA'], [bookkeeperA, 'bkkA'], [viewerA, 'viewA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec6.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC6', ownerA, { [ownerA]: 'owner', [accountantA]: 'accountant', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer' });
    // ownerA and accountantA are writers of BOTH books: the intercompany door requires a ledger
    // writer in the target too (its own authorization, checked again inside the commit), and the
    // cross-actor idempotency probe needs an actor who passes that gate. The FIN-03 stranger probe
    // uses bookkeeperA, who is a writer of A only.
    await makeWorkspace(db, wsB, 'Bravo SEC6', ownerB, { [ownerB]: 'owner', [ownerA]: 'owner', [accountantA]: 'accountant' });
    // Cash accounts the intercompany door falls back to (role/subtype 'cash'), plus an expense pair.
    cashA = `${wsA}_cash`;
    cashB = `${wsB}_cash`;
    expenseA = `${wsA}_expense`;
    await db.collection('chartAccounts').doc(cashA).set({ id: cashA, workspaceId: wsA, code: '1000', name: 'Cash A', type: 'asset', category: 'Cash', role: 'cash', subtype: 'cash', currency: 'USD', status: 'active', isActive: true, balanceCents: 0, createdAt: new Date().toISOString() });
    await db.collection('chartAccounts').doc(cashB).set({ id: cashB, workspaceId: wsB, code: '1000', name: 'Cash B', type: 'asset', category: 'Cash', role: 'cash', subtype: 'cash', currency: 'USD', status: 'active', isActive: true, balanceCents: 0, createdAt: new Date().toISOString() });
    await db.collection('chartAccounts').doc(expenseA).set({ id: expenseA, workspaceId: wsA, code: '6000', name: 'Office Expense', type: 'expense', category: 'Operating Expenses', currency: 'USD', status: 'active', isActive: true, balanceCents: 0, createdAt: new Date().toISOString() });

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec6.test`);
    tokAccountantA = await mintJwt(accountantA, `acctA_${tag}@sec6.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkkA_${tag}@sec6.test`);
    tokViewerA = await mintJwt(viewerA, `viewA_${tag}@sec6.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec6.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      await db.pool.query(`delete from public."transactions" where workspace_id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public."chartAccounts" where workspace_id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public."periods" where id like $1 or id like $2`, [`${wsA}_%`, `${wsB}_%`]);
      await db.pool.query(`delete from public."idempotencyKeys" where id like $1 or id like $2`, [`${wsA}:%`, `${wsB}:%`]);
      await db.pool.query(`delete from public.workspaces where id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public.users where id = any($1)`, [[ownerA, accountantA, bookkeeperA, viewerA, ownerB]]);
    }
    restoreEnv(savedEnv);
  });

  it('FIN-02 + the implicit-key audit: a headerless retry of the same transfer replays (one posting), another actor is 409, distinct content posts', async () => {
    const beforeA = await txCount(wsA);
    const beforeB = await txCount(wsB);

    // First headerless transfer: posts exactly one reciprocal pair.
    const first = await transfer(tokOwnerA, 5000);
    assert.equal(first.status, 200, `the transfer should post, got ${first.status} (${first.text.slice(0, 200)})`);
    const data = first.json as { data?: { sourceTxId?: string; targetTxId?: string; sharedIdentityHash?: string; targetAmount?: number } };
    assert.ok(data.data?.sourceTxId && data.data?.targetTxId, 'the answer carries both transaction ids');
    assert.equal(await txCount(wsA), beforeA + 1, 'one posting on the source book');
    assert.equal(await txCount(wsB), beforeB + 1, 'one posting on the target book');
    const sourceDoc = (await db.collection('transactions').doc(data.data.sourceTxId!).get()).data() as { metadata?: Record<string, unknown>; lines?: Array<{ amountCents: number }> };
    const targetDoc = (await db.collection('transactions').doc(data.data.targetTxId!).get()).data() as { metadata?: Record<string, unknown> };
    assert.equal(sourceDoc.metadata?.isIntercompany, true);
    assert.equal(sourceDoc.metadata?.sharedIdentityHash, data.data.sharedIdentityHash, 'both sides carry the same identity hash');
    assert.equal(targetDoc.metadata?.sharedIdentityHash, data.data.sharedIdentityHash);
    const lineSum = (sourceDoc.lines ?? []).reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(lineSum, 0, 'the posted entry is balanced to zero');

    // The identical headerless retry replays the stored result: same ids, same books, nothing new.
    const retry = await transfer(tokOwnerA, 5000);
    assert.equal(retry.status, 200, `the retry should replay, got ${retry.status}`);
    const retryData = retry.json as { replayed?: boolean; data?: { sourceTxId?: string } };
    assert.equal(retryData.replayed, true, 'the retry answer is the stored result');
    assert.equal(retryData.data?.sourceTxId, data.data.sourceTxId, 'the retry returns the original transaction id');
    assert.equal(await txCount(wsA), beforeA + 1, 'the retry did NOT double-post');
    assert.equal(await txCount(wsB), beforeB + 1, 'the retry did not touch the target book again');

    // The same content from another actor is refused — an implicit key is actor-scoped, so one
    // person's retry can never complete another person's transfer.
    const other = await transfer(tokAccountantA, 5000);
    assert.equal(other.status, 409, `a different actor replaying the same content must be 409, got ${other.status} (${other.text.slice(0, 160)})`);
    assert.match(other.text, /already used by another user/i);
    assert.equal(await txCount(wsA), beforeA + 1, 'the refused cross-actor retry posted nothing');

    // Concurrent double-fire of NEW content: exactly one posting survives the race.
    const race = await Promise.all([transferRaw(tokOwnerA, { workspaceId: wsA, input: { sourceWorkspaceId: wsA, targetWorkspaceId: wsB, amountCents: 6000, description: `SEC6 race ${tag}` } }), transferRaw(tokOwnerA, { workspaceId: wsA, input: { sourceWorkspaceId: wsA, targetWorkspaceId: wsB, amountCents: 6000, description: `SEC6 race ${tag}` } })]);
    const raceDeltaA = (await txCount(wsA)) - (beforeA + 1);
    assert.equal(raceDeltaA, 1, `the concurrent pair posts exactly one entry, got ${raceDeltaA}`);
    assert.equal((await txCount(wsB)) - (beforeB + 1), 1, 'the target book also saw exactly one entry');
    assert.ok(race.every(r => [200, 409].includes(r.status)), `both racers answer sanely: ${race.map(r => r.status)}`);
    assert.ok(race.some(r => r.status === 200), 'at least one racer succeeded');

    // Distinct content posts normally: the content key dedupes retries, never legitimate events.
    const distinct = await transfer(tokOwnerA, 7000);
    assert.equal(distinct.status, 200, `a different amount posts, got ${distinct.status}`);
    const distinctData = distinct.json as { replayed?: boolean };
    assert.notEqual(distinctData.replayed, true, 'distinct content is not a replay');
    assert.equal(await txCount(wsA), beforeA + 3, 'source book: three postings total (5k, 6k race, 7k)');
    assert.equal(await txCount(wsB), beforeB + 3, 'target book: three postings total');
  });

  it('FIN-01: unbalanced lines, a foreign account and a closed period are refused transactionally — both books stay untouched', async () => {
    const beforeA = await txCount(wsA);
    const beforeB = await txCount(wsB);
    const auditBefore = await countRows(db)('auditLogs', wsA);
    const outboxBefore = await countRows(db)('outboxEvents', wsA);

    // FIXED (SEC-0c): the masked-500 finding below was closed at its root — PostingInputError now
    // carries status/code, so the door answers the documented contract exactly (400 INVALID_INPUT
    // with a human message that never leaks internal details).
    const refusals = await Promise.all([
      cmd('journal.create', tokOwnerA, { transaction: { workspaceId: wsA, date: '2026-06-30', description: `SEC6 unbalanced ${tag}`, lines: [{ accountId: expenseA, amountCents: 10000 }, { accountId: cashA, amountCents: -7000 }] } }),
      cmd('journal.create', tokOwnerA, { transaction: { workspaceId: wsA, date: '2026-06-30', description: `SEC6 foreign ${tag}`, lines: [{ accountId: expenseA, amountCents: 1000 }, { accountId: cashB, amountCents: -1000 }] } }),
    ]);
    for (const res of refusals) {
      assert.equal(res.status, 400, `an invalid entry must answer the documented 400, got ${res.status} (${res.text.slice(0, 160)})`);
      assert.equal((res.json as { code?: string })?.code, 'INVALID_INPUT', 'the refusal carries the documented code');
      assert.equal(/SQLSTATE|at\s+\w+\s*\(|stack/i.test(res.text), false, 'the refusal leaks no internals');
    }
    assert.equal(await txCount(wsA), beforeA, 'the refusals wrote no transactions');
    const afterA = await countRows(db)('auditLogs', wsA);
    const afterOutbox = await countRows(db)('outboxEvents', wsA);
    assert.equal(afterA, auditBefore, 'the refusals appended no audit rows');
    assert.equal(afterOutbox, outboxBefore, 'the refusals enqueued no outbox events');

    // A closed SOURCE period stops the intercompany transfer on both books: the handler re-checks
    // the posting lock for each entry inside the commit. The current month is closed, so today's
    // effective transfer date is inside it.
    const closeA = await cmd('period.close', tokOwnerA, { month: '2026-06', mode: 'hard' });
    assert.equal(closeA.status, 200, `closing the source period should succeed, got ${closeA.status} (${closeA.text.slice(0, 160)})`);
    const closedSource = await transfer(tokOwnerA, 8000, '2026-06-15');
    assert.equal(closedSource.status, 409, `a transfer out of a closed source period must be 409 PERIOD_LOCKED, got ${closedSource.status} (${closedSource.text.slice(0, 160)})`);
    assert.equal((closedSource.json as { code?: string })?.code, 'PERIOD_LOCKED', 'the closed-period refusal carries the documented code');
    assert.match(closedSource.text, /closed|lock/i);
    assert.equal(await txCount(wsA), beforeA, 'the closed-source refusal posted nothing on the source book');
    assert.equal(await txCount(wsB), beforeB, 'and nothing on the target book either');

    // A closed TARGET period refuses just the same: no partial posting on the source side.
    await db.collection('workspaces').doc(wsA).set({ lockDate: null, closedMonths: [] }, { merge: true });
    const closeB = await cmd('period.close', tokOwnerB, { month: '2026-06', mode: 'hard' }, wsB);
    assert.equal(closeB.status, 200, `closing the target period should succeed, got ${closeB.status}`);
    const closedTarget = await transfer(tokOwnerA, 8000, '2026-06-15');
    assert.equal(closedTarget.status, 409, `a transfer into a closed target period must be 409 PERIOD_LOCKED, got ${closedTarget.status} (${closedTarget.text.slice(0, 160)})`);
    assert.equal((closedTarget.json as { code?: string })?.code, 'PERIOD_LOCKED', 'the closed-target refusal carries the documented code');
    assert.match(closedTarget.text, /closed|lock/i);
    assert.equal(await txCount(wsA), beforeA, 'no partial posting on the source book');
    assert.equal(await txCount(wsB), beforeB, 'no partial posting on the target book');

    // Cleanup: reopen B for the next case (the workspace document read confirms it).
    await db.collection('workspaces').doc(wsB).set({ lockDate: null, closedMonths: [] }, { merge: true });
    const b = await wsDoc(wsB);
    assert.equal(b?.lockDate ?? null, null, 'the target period is open again for the authorization case');
  });

  it('FIN-03: reversal and transfer are authorized on the real books — viewer, non-member and target-stranger are refused with balances unchanged', async () => {
    // A real posted entry to reverse.
    const posted = await cmd('journal.create', tokOwnerA, { transaction: { workspaceId: wsA, date: '2026-07-15', description: `SEC6 to reverse ${tag}`, lines: [{ accountId: expenseA, amountCents: 8000 }, { accountId: cashA, amountCents: -8000 }] } });
    assert.equal(posted.status, 200, `the entry should post, got ${posted.status} (${posted.text.slice(0, 200)})`);
    const postedId = (posted.json as { data?: { transaction?: { id?: string } } })?.data?.transaction?.id ?? '';
    assert.ok(postedId, 'the posting answer carries the transaction id');
    const beforeA = await txCount(wsA);

    // A viewer cannot reverse (role gate, balances unchanged).
    const viewerTry = await cmd('journal.reverse', tokViewerA, { id: postedId, reason: 'viewer' });
    assert.equal(viewerTry.status, 403, `a viewer must not reverse, got ${viewerTry.status} (${viewerTry.text.slice(0, 160)})`);
    assert.equal(await txCount(wsA), beforeA, 'the viewer refusal posted nothing');

    // A cross-tenant outsider cannot reverse A's entry by guessed id (workspace mismatch/not a member).
    const outsiderTry = await cmd('journal.reverse', tokOwnerB, { id: postedId, reason: 'stranger' });
    assert.equal(outsiderTry.status, 403, `a non-member must not reverse, got ${outsiderTry.status} (${outsiderTry.text.slice(0, 160)})`);
    assert.equal(await txCount(wsA), beforeA, 'the outsider refusal posted nothing');

    // The bookkeeper CAN reverse: a mirrored reversal entry is created and the original is marked.
    const reversed = await cmd('journal.reverse', tokBookkeeperA, { id: postedId, reason: `SEC6 correction ${tag}` });
    assert.equal(reversed.status, 200, `the bookkeeper should reverse, got ${reversed.status} (${reversed.text.slice(0, 200)})`);
    const revData = reversed.json as { data?: { reversal?: { id?: string; type?: string; lines?: Array<{ accountId: string; amountCents: number }>; totalAmountCents?: number } } };
    assert.equal(revData.data?.reversal?.type, 'reversal', 'the created entry is a reversal');
    // The reversal MIRRORS the original (flipped signs, not a copy): expense -8000 and cash +8000
    // persisted exactly, so the pair nets the books back to zero instead of doubling the effect.
    const reversalLines = revData.data?.reversal?.lines ?? [];
    assert.deepEqual(reversalLines.filter(l => l.accountId === expenseA).map(l => l.amountCents), [-8000], 'the expense side is mirrored exactly');
    assert.deepEqual(reversalLines.filter(l => l.accountId === cashA).map(l => l.amountCents), [8000], 'the cash side is mirrored exactly');
    assert.equal(reversalLines.reduce((sum, l) => sum + l.amountCents, 0), 0, 'the reversal entry is itself balanced');
    assert.equal(await txCount(wsA), beforeA + 1, 'exactly one reversal entry was created');
    const origAfter = (await db.collection('transactions').doc(postedId).get()).data() as { reversalEventId?: string };
    assert.ok(origAfter.reversalEventId, 'the original carries the reversal event id');
    assert.equal(origAfter.reversalEventId, revData.data?.reversal?.id, 'the marker names the reversal entry itself');
    const again = await cmd('journal.reverse', tokBookkeeperA, { id: postedId, reason: 'twice' });
    assert.equal(again.status, 400, `reversing twice must be refused, got ${again.status} (${again.text.slice(0, 160)})`);
    assert.equal(await txCount(wsA), beforeA + 1, 'the double-reverse refusal posted nothing');

    // A writer of A who is a stranger to B cannot move money INTO B: the target authorization is
    // checked on its own (before the idempotency reservation), and NEITHER book changes.
    const beforeB = await txCount(wsB);
    const stranger = await transfer(tokBookkeeperA, 9000);
    assert.equal(stranger.status, 403, `a target-stranger must not transfer, got ${stranger.status} (${stranger.text.slice(0, 160)})`);
    assert.equal(await txCount(wsA), beforeA + 1, 'the stranger transfer left the source book untouched');
    assert.equal(await txCount(wsB), beforeB, 'and the target book untouched');
  });
});
