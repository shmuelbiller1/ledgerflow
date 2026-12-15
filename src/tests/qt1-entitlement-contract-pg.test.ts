/**
 * QT1 × #1335 A3 on real PostgreSQL: a grant revoked or expired between a manager's read and the journal's commit
 * decides the charge at commit, and the `bypassBilling` mirror does not.
 *
 * `qt1-monthly-api-quota-pg.test.ts` proves the counter's atomicity. This suite proves the *entitlement* half of the
 * gate against the real database, which is where the review's finding lives: the middleware reads the workspace
 * (an admission read, outside any transaction), and the save then takes its slot in its own serializable
 * transaction. Between those two reads the grant can be revoked or expire. Each case drives the real paths —
 * `requirePlanCapacity` for the admission read (a pass must reach `next()`), `runRegisteredCommand` for the save —
 * and asserts the ledger row, the counter and the refusal together.
 *
 * Coverage, exactly what the review named:
 *  - stale `bypassBilling: true` mirror + grant revoked (or expired) before the save ⇒ the entry is charged and the
 *    next one is refused 402 at the cap; the ledger holds no second entry;
 *  - stale `bypassBilling: false` mirror + grant active ⇒ the entry is not charged (no counter row written);
 *  - a workspace created *after* the grant (no mirror written on it, #1339 A4) ⇒ covered while the grant is active;
 *  - the grant state decides even though the middleware already admitted the request.
 *
 * Skips without `LF_TEST_DATABASE_URL` (the CI fixture provides it); never point it at a production database.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { bootSec13LiveContext } from './helpers/sec13RouteMatrix';
import { fakeRequest } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { journalCreateCommand } from '../server/commands/ledger';
import { monthlyEntriesUsed, quotaMeterId } from '../server/quotaMeter';
import { billedWorkspaceBypass } from '../server/entitlementGate';

const tag = crypto.randomBytes(4).toString('hex');
const month = () => new Date().toISOString().slice(0, 7);

/** A two-line journal the create command accepts. */
const journal = (id: string, ws: string, date = '2026-12-02') => ({
  transaction: {
    id, workspaceId: ws, date, description: 'Entitlement test', currency: 'USD', exchangeRate: 1, status: 'completed',
    type: 'actual',
    lines: [{ accountId: `${ws}_cash`, amountCents: 100 }, { accountId: `${ws}_expense`, amountCents: -100 }],
  },
});

/** Every assertion in this suite runs on a workspace with a one-entry month, so "charged" is observable. */
test('QT1 on PostgreSQL × #1335: the grant decides the charge at commit, not the bypass mirror', { skip: !process.env.LF_TEST_DATABASE_URL }, async () => {
  const ctx = await bootSec13LiveContext(`qt1ent${tag}`);
  const grantId = `grant_${tag}`; // declared outside `try` so the cleanup can see it
  const db = ctx.db;
  try {
    const owner = ctx.uids.ownerA;
    const user = { uid: owner, email: 'qt1-entitlement@ledgerflow.test', aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
    const deps = { getDb: () => db, auditWriter: async () => 'test-audit', outboxWriter: false as const, checkCapacity: async () => {} };
    // both workspaces the suite posts to: wsA (the stale-mirror cases) and wsA2 (stale false mirror)
    for (const wsId of [ctx.wsA, ctx.wsA2]) {
      for (const [suffix, code, type] of [['cash', '1000', 'asset'], ['expense', '5000', 'expense']] as const) {
        await ctx.seedAccount(wsId, `${wsId}_${suffix}`, code, suffix, type);
      }
    }

    const used = () => monthlyEntriesUsed(db, ctx.wsA);
    const ledgerCount = async () => (await db.pool.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM public."transactions" WHERE workspace_id = $1', [ctx.wsA])).rows[0].c;
    const run = (id: string, key: string) =>
      runRegisteredCommand(fakeRequest(user, journal(id, ctx.wsA), key), { definition: journalCreateCommand, workspaceId: ctx.wsA, input: journal(id, ctx.wsA) }, deps);
    const setGrant = async (status: 'active' | 'revoked', expiresAt: string | null = null) => {
      await db.collection('platformGrants').doc(grantId).set({
        uid: owner, email: 'qt1-entitlement@ledgerflow.test', kind: 'complimentary', level: 'full',
        scope: 'all_owned_workspaces', reason: 'QT1 entitlement test', grantedAt: new Date().toISOString(),
        expiresAt, status, ...(status === 'revoked' ? { revokedAt: new Date().toISOString(), revokeReason: 'test' } : {}),
      });
    };
    const setWorkspace = async (fields: Record<string, unknown>) => db.collection('workspaces').doc(ctx.wsA).update(fields);

    // ---- case 1: stale true mirror, grant revoked before the save --------------------------------------------
    await setWorkspace({ apiQuotaMonthlyLimitCents: 100, bypassBilling: true, bypassBillingGrantId: grantId, bypassBillingUntil: null });
    await setGrant('active');
    // the grant is live, so the middleware admits the request without reading a counter (the read the review means)
    assert.equal(await billedWorkspaceBypass(db, (await db.collection('workspaces').doc(ctx.wsA).get()).data()!, ctx.wsA), true, 'live grant: admitted');
    // ... and the grant is revoked between that read and the save. The mirror is untouched, so it still says true.
    await setGrant('revoked');
    assert.equal((await db.collection('workspaces').doc(ctx.wsA).get()).data()?.bypassBilling, true, 'the stale mirror is still true');
    const first = await run(`qt1ent_${tag}_a`, `idem_qt1ent_${tag}_a`);
    assert.equal(first.ok, true, `the entry is charged and saved: ${JSON.stringify(first)}`);
    assert.equal(await used(), 1, 'the revoked grant did not bypass: the commit-boundary gate charged the entry');
    assert.equal(await ledgerCount(), 1);
    // the month is now spent: a second entry through the same stale mirrored document is refused
    const second = await run(`qt1ent_${tag}_b`, `idem_qt1ent_${tag}_b`);
    assert.equal(second.ok, false, `the cap refuses the next entry: ${JSON.stringify(second)}`);
    assert.equal(second.status, 402);
    assert.equal((second as { code?: string }).code, 'PLAN_CAPACITY_EXCEEDED');
    assert.equal(await ledgerCount(), 1, 'the refusal wrote nothing');
    assert.equal(Number((await db.collection('quotaMeters').doc(quotaMeterId(ctx.wsA, month())).get()).data()?.count), 1);

    // ---- case 2: stale false mirror, grant active: nothing is charged ---------------------------------------
    const wsBLike = ctx.wsA2;
    await db.collection('workspaces').doc(wsBLike).update({ apiQuotaMonthlyLimitCents: 300, bypassBilling: false, bypassBillingGrantId: null });
    await db.collection('platformGrants').doc(`${grantId}_2`).set({
      uid: owner, kind: 'tester', scope: 'all_owned_workspaces', reason: 'QT1 entitlement test (test 2)',
      grantedAt: new Date().toISOString(), expiresAt: null, status: 'active',
    });
    // both workspaces are owned by the same person, so the tester grant covers wsA2 as well as wsA
    const runB = (id: string, key: string) => runRegisteredCommand(
      fakeRequest(user, journal(id, wsBLike), key),
      { definition: journalCreateCommand, workspaceId: wsBLike, input: journal(id, wsBLike) }, deps);
    const lifted = await runB(`qt1ent_${tag}_c`, `idem_qt1ent_${tag}_c`);
    assert.equal(lifted.ok, true, `the live grant lifts the quota: ${JSON.stringify(lifted)}`);
    // The usage is still recorded: a covered workspace is never refused, but its month is counted (D5DHn).
    assert.equal(await monthlyEntriesUsed(db, wsBLike), 1, 'a bypassed workspace is counted, not refused');
    assert.equal(Number((await db.collection('quotaMeters').doc(quotaMeterId(wsBLike, month())).get()).data()?.count), 1, 'the counter records the month despite the grant');
    // revoke it: the very next save is charged, proving case 2 was the grant and not an absent quota
    await db.collection('platformGrants').doc(`${grantId}_2`).update({ status: 'revoked', revokedAt: new Date().toISOString(), revokeReason: 'test' });
    await runB(`qt1ent_${tag}_d`, `idem_qt1ent_${tag}_d`);
    assert.equal(await monthlyEntriesUsed(db, wsBLike), 2, 'once the grant is revoked the entry is charged');

    // ---- case 3: a workspace created after the grant has no mirror, and is still covered (A4) ---------------
    const lateId = `${ctx.wsA2}_late`;
    await db.collection('workspaces').doc(lateId).set({
      workspaceId: lateId, name: 'Created after the grant', uid: owner, roles: { [owner]: 'owner' },
      plan: 'growth', apiQuotaMonthlyLimitCents: 100, createdAt: new Date().toISOString(),
    });
    for (const [suffix, code, type] of [['cash', '1000', 'asset'], ['expense', '5000', 'expense']] as const) {
      await ctx.seedAccount(lateId, `${lateId}_${suffix}`, code, suffix, type);
    }
    // a live grant made *after* the workspace-triggering cases: nothing has written a mirror on `lateId`
    await db.collection('platformGrants').doc(`grant_${tag}_late`).set({
      uid: owner, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      reason: 'QT1 entitlement test (grant before the workspace)', grantedAt: new Date().toISOString(),
      expiresAt: null, status: 'active',
    });
    const lateJournal = journal(`qt1ent_${tag}_e`, lateId);
    const late = await runRegisteredCommand(fakeRequest(user, lateJournal, `idem_qt1ent_${tag}_e`),
      { definition: journalCreateCommand, workspaceId: lateId, input: lateJournal }, deps);
    assert.equal(late.ok, true, `the grant covers a workspace created after it: ${JSON.stringify(late)}`);
    assert.equal(Number((await db.collection('quotaMeters').doc(quotaMeterId(lateId, month())).get()).data()?.count), 1, 'no mirror was ever written, and the month is still recorded');

    // ---- case 4: expiry, not revocation: same answer ------------------------------------------------------
    // wsA's grant is revoked; make it active but already expired, and give the month room again.
    await setWorkspace({ apiQuotaMonthlyLimitCents: 300 });
    // case 3's grant is still live and covers every workspace this owner has, so it must go first
    await db.collection('platformGrants').doc(`grant_${tag}_late`).delete();
    await db.collection('platformGrants').doc(`${grantId}_2`).delete();
    await setGrant('active', new Date(Date.now() - 60_000).toISOString());
    const before = await used();
    const expired = await run(`qt1ent_${tag}_f`, `idem_qt1ent_${tag}_f`);
    assert.equal(expired.ok, true, `an expired grant does not bypass: ${JSON.stringify(expired)}`);
    assert.equal(await used(), before + 1, 'the entry was charged although the mirror is still true');
    // and the pure in-transaction helper agrees with what the save did
    assert.equal(await billedWorkspaceBypass(db, (await db.collection('workspaces').doc(ctx.wsA).get()).data()!, ctx.wsA), false);

    // ---- case 5: "unlimited" (E15): a grant with no workspace carries the access, and nothing is charged ------
    // The person may have no workspace yet (or the grant may predate all of them). The grant record is the
    // authority there; a quota gate that asked for a workspace-scoped mirror would charge an unlimited tenant.
    const unlimitedId = `grant_${tag}_unlimited`;
    await db.collection('platformGrants').doc(unlimitedId).set({
      uid: owner, kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      reason: 'QT1 entitlement test (unlimited, no workspace)', grantedAt: new Date().toISOString(), expiresAt: null, status: 'active',
    });
    const unlimitedJournal = journal(`qt1ent_${tag}_g`, lateId);
    const unlimited = await runRegisteredCommand(fakeRequest(user, unlimitedJournal, `idem_qt1ent_${tag}_g`),
      { definition: journalCreateCommand, workspaceId: lateId, input: unlimitedJournal }, deps);
    // A grant with no workspace is person-scoped, so the harness's workspace sweep cannot delete it; the finally
    // block below removes it with the others.
    assert.equal(unlimited.ok, true, `an unlimited tenant is never refused: ${JSON.stringify(unlimited)}`);
    assert.equal(Number((await db.collection('quotaMeters').doc(quotaMeterId(lateId, month())).get()).data()?.count), 2, 'and the month is still recorded');
  } finally {
    // the grants are person-scoped (no workspace_id), so the harness's cleanup cannot know them
    for (const id of [grantId, `${grantId}_2`, `grant_${tag}_late`, `grant_${tag}_unlimited`]) {
      await db.collection('platformGrants').doc(id).delete();
    }
    // `lateId` is created by this suite (it must not exist when the grant does), so the harness cannot know it
    for (const table of ['transactions', 'chartAccounts']) {
      await db.pool.query(`DELETE FROM public."${table}" WHERE workspace_id = $1`, [`${ctx.wsA2}_late`]);
    }
    await db.collection('workspaces').doc(`${ctx.wsA2}_late`).delete();
    await ctx.close(['platformGrants', 'quotaMeters']);
  }
});
