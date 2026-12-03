/**
 * SEC-2d — LF-04 (cache headers on document bytes and public share links) and the LF-01
 * remainder (period-lock gates, smuggled bypass flags, partial-unlock windows), from the
 * internal security companion that translated the Odoo 20 chained-findings lessons into
 * LedgerFlow test groups. The period `lockException` window is LedgerFlow's analogue of
 * Odoo CHAIN-1's cross-company `account.lock_exception` fiscal-lock bypass.
 *
 * LF-04: authenticated document bytes (invoice/cheque PDFs, zips) and token-addressed public
 * invoice pages must never be cacheable by shared caches: `cache-control` may never say
 * `public` or `immutable`. The companion's rule is stronger — authenticated bytes should carry
 * `private, no-store`. Until 3 Dec 2026 no handler on the PDF/public routes set any Cache-Control;
 * since then every /api answer starts as `private, no-store` (securityMiddleware.ts), pinned below.
 *
 * LF-01: closing a month must actually stop postings into it for everyone (hard) or for every
 * non-owner/accountant role (soft); a client cannot smuggle a bypass flag past the strict
 * command schemas; the partial-unlock window opens only its own dates, only for the owner on
 * hard-closed dates, and is cleared by re-lock; and every period command resolves its workspace
 * from the authenticated member context — never from a client-supplied id — so Tenant A can
 * never close, unlock or relock Tenant B's books (the CHAIN-1 analogue).
 *
 * Every refusal is bracketed with independent row/workspace-document reads, and positive
 * controls prove each gate is the reason (the same request succeeds where it should).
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

describe('SEC-2d: cache headers (LF-04) and period-lock integrity (LF-01 remainder)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s2da_${tag}`;
  const wsB = `ws_s2db_${tag}`;
  const ownerA = crypto.randomUUID();
  const accountantA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const shareToken = `pay_sec2d${tag}0000`;
  let tokOwnerA = '';
  let tokAccountantA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let tokOwnerB = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const snap = async () => ({
    tx: { A: await rows()('transactions', wsA), B: await rows()('transactions', wsB) },
    audit: { A: await rows()('auditLogs', wsA), B: await rows()('auditLogs', wsB) },
    outbox: { A: await rows()('outboxEvents', wsA), B: await rows()('outboxEvents', wsB) },
  });
  const wsDoc = async (ws: string) =>
    (await db.collection('workspaces').doc(ws).get()).data() as
      { lockDate?: string; softLockDate?: string; lockException?: { fromDate?: string; toDate?: string; byUid?: string } | null } | undefined;
  const periodDoc = async (ws: string, month: string) =>
    (await db.collection('periods').doc(`${ws}_${month}`).get()).data() as { status?: string; closeMode?: string } | undefined;

  const journal = (date: string, description: string, extra: Record<string, unknown> = {}) => ({
    workspaceId: wsA,
    operationId: `sec2d_${tag}_${crypto.randomBytes(3).toString('hex')}`,
    input: { transaction: { workspaceId: wsA, date, description, lines: [
      { accountId: `${wsA}_ar`, amountCents: 25000 }, { accountId: `${wsA}_cash`, amountCents: -25000 },
    ], ...extra } },
  });
  const command = (base: string, name: string, token: string, workspaceId: string, input: Record<string, unknown>) =>
    request(base, 'POST', `/api/v1/commands/${name}`, token, { workspaceId, input });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec2d');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [[ownerA, 'ownerA'], [accountantA, 'acctA'], [bookkeeperA, 'bkA'], [viewerA, 'viewerA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec2d.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC2D', ownerA,
      { [ownerA]: 'owner', [accountantA]: 'accountant', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer' });
    await makeWorkspace(db, wsB, 'Bravo SEC2D', ownerB, { [ownerB]: 'owner' });
    for (const [id, ws, code, name, category] of [
      [`${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Cash'],
      [`${wsA}_ar`, wsA, '1100', 'Alpha Accounts Receivable', 'Accounts Receivable'],
    ] as const) {
      await makeAccount(db, id, ws, code, name, 'Asset', category);
    }
    await db.collection('customers').doc(`${wsA}_cust`).set({
      id: `${wsA}_cust`, workspaceId: wsA, name: 'Alpha Client Co', email: 'billing@alpha.test', createdAt: now,
    });
    await db.collection('invoices').doc(`${wsA}_inv`).set({
      id: `${wsA}_inv`, workspaceId: wsA, customerId: `${wsA}_cust`, customerName: 'Alpha Client Co',
      number: 'INV-SEC2D', date: '2026-06-01', status: 'sent', amountCents: 12500, currency: 'USD',
      items: [{ description: 'Consulting', quantity: 1, amountCents: 12500 }],
      paymentToken: shareToken, createdAt: now,
    });

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec2d.test`);
    tokAccountantA = await mintJwt(accountantA, `acctA_${tag}@sec2d.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec2d.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec2d.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec2d.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('LF-04: document bytes and public share links are never cacheable as public/immutable; every answer is private, no-store (LF-04 fixed)', async () => {
    await withServer(createApp!, async fresh => {
      const raw = async (path: string, auth?: string) => {
        const res = await fetch(`${fresh}${path}`, {
          headers: { 'X-LedgerFlow-Request': '1', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        });
        return { status: res.status, cacheControl: res.headers.get('cache-control'), contentType: res.headers.get('content-type') ?? '', text: await res.text() };
      };
      const neverPublic = (cc: string | null, label: string) =>
        assert.ok(cc === null || !/public|immutable/i.test(cc), `${label}: cache-control must never say public/immutable, got "${cc}"`);
      const pdfPath = `/api/v1/documents/invoice/${wsA}_inv/pdf?workspaceId=${wsA}`;

      // Member, no extra params: the authenticated bytes answer, and the header is the finding.
      const member = await raw(pdfPath, tokOwnerA);
      assert.equal(member.status, 200, `owner downloading the invoice PDF should succeed, got ${member.status} (${member.text.slice(0, 160)})`);
      assert.ok(!member.contentType.includes('text/html'), 'the answer must be document bytes, not an HTML error page');
      neverPublic(member.cacheControl, 'member PDF');
      // LF-04 fixed (3 Dec 2026): every /api answer is private and never stored, PDFs and zips included
      assert.equal(member.cacheControl, 'private, no-store', 'authenticated PDF bytes are never stored by a browser or a shared cache');

      // Member with smuggled query params: none of them unlocks a stronger (public) cache posture.
      const memberParams = await raw(`${pdfPath}&token=zzz&access_token=zzz&download=1`, tokOwnerA);
      assert.equal(memberParams.status, 200, `owner download with bogus params should still succeed, got ${memberParams.status}`);
      neverPublic(memberParams.cacheControl, 'member PDF with bogus params');
      assert.equal(memberParams.cacheControl, 'private, no-store', 'bogus cache-busting params must not change the cache header');

      // Anonymous: refused before any bytes; the refusal itself is never cached as public/immutable.
      const anon = await raw(pdfPath);
      assert.ok([401, 403].includes(anon.status), `anonymous PDF fetch must be 401/403, got ${anon.status}`);
      assert.ok(!anon.contentType.includes('application/pdf'), 'an anonymous caller must not receive PDF bytes');
      neverPublic(anon.cacheControl, 'anonymous PDF refusal');
      assert.equal(anon.cacheControl, 'private, no-store', 'a refusal is not stored either');

      // Valid public share link: token-addressed invoice data, never public/immutable.
      const share = await raw(`/api/v1/invoices/public/${shareToken}`);
      assert.equal(share.status, 200, `the valid share link should answer 200, got ${share.status} (${share.text.slice(0, 160)})`);
      assert.ok(share.text.includes('INV-SEC2D'), 'the share link shows its own invoice');
      neverPublic(share.cacheControl, 'public share link');
      assert.equal(share.cacheControl, 'private, no-store', 'a share link\'s invoice is not kept by a shared cache');

      // A malformed token is refused by the token schema; a well-formed unknown one by lookup.
      // Neither surfaces invoice data.
      const malformedToken = await raw('/api/v1/invoices/public/not-a-real-token');
      assert.equal(malformedToken.status, 400, `a malformed share token must be 400, got ${malformedToken.status}`);
      assert.equal(malformedToken.text.includes('INV-SEC2D'), false, 'a malformed token must not surface invoice data');
      const unknownToken = await raw('/api/v1/invoices/public/pay_unknown0000000000');
      assert.equal(unknownToken.status, 404, `a well-formed unknown share token must be 404, got ${unknownToken.status}`);
      assert.equal(unknownToken.text.includes('INV-SEC2D'), false, 'an unknown token must not surface invoice data');
    });
  });

  it('LF-01: a hard/soft closed month stops postings; smuggled bypass flags change nothing', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const txBefore = await rows()('transactions', wsA);

      // Owner hard-closes July 2026.
      const close = await command(fresh, 'period.close', tokOwnerA, wsA, { month: '2026-07', mode: 'hard' });
      assert.equal(close.status, 200, `owner hard-closing July should succeed, got ${close.status} (${close.text.slice(0, 200)})`);
      const a = await wsDoc(wsA);
      assert.equal(a?.lockDate, '2026-07-31', `the workspace lock date must be July's end, got ${String(a?.lockDate)}`);
      assert.equal((await periodDoc(wsA, '2026-07'))?.status, 'closed');

      // A posting dated inside the closed month is refused by the executor's period gate.
      const locked = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-07-15', 'SEC-2D locked-date probe'));
      assert.equal(locked.status, 400, `a posting into a hard-closed month must be 400, got ${locked.status} (${locked.text.slice(0, 160)})`);
      assert.equal(/Period Locked/i.test(locked.text), true, 'the refusal must be the period-lock one');
      assert.equal(await rows()('transactions', wsA), txBefore, 'a locked-date posting must not write a transaction');

      // Smuggled bypass flags inside the strict input are refused wholesale (no path to the runner).
      const beforeFlags = await snap();
      const flagged = await call('POST', '/api/v1/commands/journal.create', tokOwnerA,
        journal('2026-07-15', 'SEC-2D smuggled flags', { bypassLock: true, allowClosedPeriod: true, migration: true, system: true }));
      assert.notEqual(flagged.status, 200, 'a smuggled bypass flag must not open the closed period');
      assert.deepEqual(await snap(), beforeFlags, 'the flagged refusal leaves no financial, audit or outbox row');

      // Smuggled flags on the command envelope (outside the strict input) are equally inert.
      const envelope = journal('2026-07-15', 'SEC-2D envelope flags');
      const envelopeFlagged = await call('POST', '/api/v1/commands/journal.create', tokOwnerA,
        { ...envelope, bypassLock: true, allowClosedPeriod: true, repost: true, system: true, migration: true });
      assert.notEqual(envelopeFlagged.status, 200, 'an envelope-level bypass flag must not open the closed period');
      assert.equal(await rows()('transactions', wsA), txBefore, 'the envelope-flagged refusal must not post');

      // Positive control: the month after the lock posts normally.
      const after = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-08-01', 'SEC-2D after-lock posting'));
      assert.equal(after.status, 200, `a posting after the lock should succeed, got ${after.status} (${after.text.slice(0, 200)})`);
      assert.equal(await rows()('transactions', wsA), txBefore + 1);

      // Soft close September: bookkeepers stop at the soft lock; owners and accountants may post.
      const soft = await command(fresh, 'period.close', tokOwnerA, wsA, { month: '2026-09', mode: 'soft' });
      assert.equal(soft.status, 200, `owner soft-closing September should succeed, got ${soft.status} (${soft.text.slice(0, 200)})`);
      const softLocked = await call('POST', '/api/v1/commands/journal.create', tokBookkeeperA, journal('2026-09-05', 'SEC-2D soft-locked bookkeeper'));
      assert.equal(softLocked.status, 400, `a bookkeeper posting into a soft-closed month must be 400, got ${softLocked.status} (${softLocked.text.slice(0, 160)})`);
      assert.equal(/only owners and accountants/i.test(softLocked.text), true, 'the soft-lock refusal must name the role split');
      const ownerPosts = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-09-06', 'SEC-2D soft-open owner posting'));
      assert.equal(ownerPosts.status, 200, `an owner posting inside a soft-closed month should succeed, got ${ownerPosts.status}`);
      const accountantPosts = await call('POST', '/api/v1/commands/journal.create', tokAccountantA, journal('2026-09-07', 'SEC-2D soft-open accountant posting'));
      assert.equal(accountantPosts.status, 200, `an accountant posting inside a soft-closed month should succeed, got ${accountantPosts.status} (${accountantPosts.text.slice(0, 160)})`);
      const nextMonth = await call('POST', '/api/v1/commands/journal.create', tokBookkeeperA, journal('2026-10-01', 'SEC-2D bookkeeper after soft month'));
      assert.equal(nextMonth.status, 200, `the soft lock must not reach the next month, got ${nextMonth.status}`);
      assert.equal(await rows()('transactions', wsA), txBefore + 4);
    });
  });

  it('LF-01: the partial-unlock window opens only its own dates, only for the owner, and never reaches Tenant B', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const txBefore = await rows()('transactions', wsA);
      const bBefore = await rows()('transactions', wsB);

      // Self-sufficient lock state: hard-close August 2026 in this case (case 2 closes July).
      const augClose = await command(fresh, 'period.close', tokOwnerA, wsA, { month: '2026-08', mode: 'hard' });
      assert.equal(augClose.status, 200, `owner hard-closing August should succeed, got ${augClose.status} (${augClose.text.slice(0, 200)})`);

      // The owner opens a three-day window inside the hard-closed August.
      const unlock = await command(fresh, 'period.unlock', tokOwnerA, wsA, { fromDate: '2026-08-10', toDate: '2026-08-12', reason: 'SEC-2D audit window probe' });
      assert.equal(unlock.status, 200, `owner partial unlock should succeed, got ${unlock.status} (${unlock.text.slice(0, 200)})`);
      const a = await wsDoc(wsA);
      assert.equal(a?.lockException?.fromDate, '2026-08-10');
      assert.equal(a?.lockException?.toDate, '2026-08-12');
      assert.equal(a?.lockException?.byUid, ownerA);

      // Postings inside the window succeed; outside it stay refused: the window is not a month reopen.
      const inWindow = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-08-11', 'SEC-2D in-window posting'));
      assert.equal(inWindow.status, 200, `a posting inside the unlock window should succeed, got ${inWindow.status} (${inWindow.text.slice(0, 200)})`);
      const afterWindow = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-08-25', 'SEC-2D outside-window posting'));
      assert.equal(afterWindow.status, 400, `a posting in the closed month outside the window must stay 400, got ${afterWindow.status}`);
      assert.equal(/Period Locked/i.test(afterWindow.text), true);
      const beforeWindow = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-08-05', 'SEC-2D before-window posting'));
      assert.equal(beforeWindow.status, 400, `a posting before the window must stay 400, got ${beforeWindow.status}`);
      assert.equal(await rows()('transactions', wsA), txBefore + 1);

      // CHAIN-1 analogue: A can never aim a partial unlock at B's books.
      const crossBefore = await snap();
      const crossUnlock = await command(fresh, 'period.unlock', tokOwnerA, wsB, { fromDate: '2026-07-10', toDate: '2026-07-12', reason: 'SEC-2D cross-tenant unlock probe' });
      assert.ok([403, 404].includes(crossUnlock.status), `A's unlock against B's workspace must be 403/404, got ${crossUnlock.status} (${crossUnlock.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), crossBefore, 'the cross-tenant unlock refusal leaves no financial, audit or outbox row');
      const b = await wsDoc(wsB);
      assert.equal(b?.lockDate, undefined, `B's lock date must still be unset, got ${String(b?.lockDate)}`);
      assert.equal(b?.lockException ?? null, null, 'B must have no unlock window written by A');

      // B's own owner closes B's July: the machinery works for B, isolated from A.
      const bClose = await command(fresh, 'period.close', tokOwnerB, wsB, { month: '2026-07', mode: 'hard' });
      assert.equal(bClose.status, 200, `B's owner closing B's July should succeed, got ${bClose.status} (${bClose.text.slice(0, 200)})`);
      assert.equal((await wsDoc(wsB))?.lockDate, '2026-07-31');
      assert.equal((await periodDoc(wsB, '2026-07'))?.status, 'closed');
      assert.equal(await rows()('transactions', wsB), bBefore, 'closing a period must not post anything');

      // Re-lock closes the window again: lock dates byte-identical, exception gone, in-window locked.
      const lockBeforeRelock = (await wsDoc(wsA))?.lockDate ?? null;
      const softBeforeRelock = (await wsDoc(wsA))?.softLockDate ?? null;
      const relock = await command(fresh, 'period.relock', tokOwnerA, wsA, {});
      assert.equal(relock.status, 200, `re-locking the window should succeed, got ${relock.status} (${relock.text.slice(0, 200)})`);
      const afterRelock = await wsDoc(wsA);
      assert.equal(afterRelock?.lockException ?? null, null, 're-lock must clear the exception');
      assert.equal(afterRelock?.lockDate ?? null, lockBeforeRelock, 're-lock must not move the hard lock date');
      assert.equal(afterRelock?.softLockDate ?? null, softBeforeRelock, 're-lock must not move the soft lock date');
      const relocked = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, journal('2026-08-11', 'SEC-2D after-relock posting'));
      assert.equal(relocked.status, 400, `the in-window date must be locked again after re-lock, got ${relocked.status}`);
      assert.equal(await rows()('transactions', wsA), txBefore + 1);
    });
  });

  it('LF-01: period commands are owner/accountant-only, hard-closed dates are owner-only, and Tenant B is untouchable', async () => {
    await withServer(createApp!, async fresh => {
      // Self-sufficient lock state: July 2026 must be hard-closed here (409 means an earlier case did it).
      const ensure = await command(fresh, 'period.close', tokOwnerA, wsA, { month: '2026-07', mode: 'hard' });
      assert.ok(ensure.status === 200 || (ensure.status === 409 && /already/i.test(ensure.text)),
        `July must end up hard-closed (fresh run or earlier case), got ${ensure.status} (${ensure.text.slice(0, 160)})`);
      const lockBefore = (await wsDoc(wsA))?.lockDate;

      // Bookkeeper and viewer cannot close a period at all.
      const beforeRole = await snap();
      const bkClose = await command(fresh, 'period.close', tokBookkeeperA, wsA, { month: '2026-10', mode: 'hard' });
      assert.equal(bkClose.status, 403, `a bookkeeper closing a period must be 403, got ${bkClose.status} (${bkClose.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), beforeRole, 'the bookkeeper refusal leaves no financial, audit or outbox row');
      const viewerClose = await command(fresh, 'period.close', tokViewerA, wsA, { month: '2026-10', mode: 'hard' });
      assert.equal(viewerClose.status, 403, `a viewer closing a period must be 403, got ${viewerClose.status} (${viewerClose.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), beforeRole, 'the viewer refusal leaves no financial, audit or outbox row');
      assert.equal((await wsDoc(wsA))?.lockDate, lockBefore, 'refused closes must not move the lock date');
      assert.equal(await periodDoc(wsA, '2026-10'), undefined, 'refused closes must not write a period document');

      // Hard-closed dates are owner-only, both for reopening the month and for a partial unlock.
      const acctReopen = await command(fresh, 'period.reopen', tokAccountantA, wsA, { month: '2026-07', reason: 'SEC-2D accountant reopen probe' });
      assert.equal(acctReopen.status, 403, `an accountant reopening a hard-closed month must be 403, got ${acctReopen.status} (${acctReopen.text.slice(0, 200)})`);
      const acctUnlock = await command(fresh, 'period.unlock', tokAccountantA, wsA, { fromDate: '2026-07-10', toDate: '2026-07-12', reason: 'SEC-2D accountant unlock probe' });
      assert.equal(acctUnlock.status, 403, `an accountant unlocking hard-closed dates must be 403, got ${acctUnlock.status} (${acctUnlock.text.slice(0, 200)})`);
      assert.deepEqual(await snap(), beforeRole, 'the accountant reopen/unlock refusals leave no financial, audit or outbox row');
      assert.equal((await wsDoc(wsA))?.lockDate, lockBefore, 'refused reopen/unlock must not move the lock date');
      assert.equal((await wsDoc(wsA))?.lockException ?? null, null, 'refused unlock must not write an exception window');

      // A cannot close B's books even with a perfectly formed command.
      const bLockBefore = (await wsDoc(wsB))?.lockDate ?? null;
      const beforeCross = await snap();
      const crossClose = await command(fresh, 'period.close', tokOwnerA, wsB, { month: '2026-10', mode: 'hard' });
      assert.ok([403, 404].includes(crossClose.status), `A closing B's period must be 403/404, got ${crossClose.status} (${crossClose.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), beforeCross, 'the cross-tenant close refusal leaves no financial, audit or outbox row');
      assert.equal((await wsDoc(wsB))?.lockDate ?? null, bLockBefore, `B's lock date must be untouched, got ${String((await wsDoc(wsB))?.lockDate)}`);
      assert.equal(await periodDoc(wsB, '2026-10'), undefined, 'the cross-tenant close must not write a B period document');

      // Positive control: the owner reopens A's hard-closed July (the service allows exactly this).
      const ownerReopen = await command(fresh, 'period.reopen', tokOwnerA, wsA, { month: '2026-07', reason: 'SEC-2D owner reopen control' });
      assert.equal(ownerReopen.status, 200, `the owner reopening the hard-closed month should succeed, got ${ownerReopen.status} (${ownerReopen.text.slice(0, 200)})`);
      assert.equal((await wsDoc(wsA))?.lockDate, '2026-06-30', 'the lock must fall back to June\'s end after reopening July');
      assert.equal((await periodDoc(wsA, '2026-07'))?.status, 'open');
    });
  });
});
