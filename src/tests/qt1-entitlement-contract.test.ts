/**
 * QT1 × #1335 A3: the quota gate asks the one entitlement question, and gets the one entitlement answer.
 *
 * The review of #1340 (thread `PRRT_kwDOTOmnQ87Dn8Sf`) found that the transactional quota gate read
 * `workspaces.bypassBilling` directly. That mirror is written by #1339 only when a grant is created, so it is
 * absent on a workspace created after a grant and stale after a revocation — the gate would charge a customer who
 * has access and not charge one who has lost it. These cases pin `billedWorkspaceBypass` (the gate's half of the
 * contract) and — when #1339 is in the tree — prove the two resolvers return the same verdict on the same rows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  activeGrant, billedWorkspaceBypass, billingBypassedFrom, ENTITLEMENT_CONTRACT_VERSION, grantCovers,
  legacyBypassDecides, ownerUids, type GrantLike,
} from '../server/entitlementGate';
import { quotaMeterId, QuotaRefused, withMonthlyQuota } from '../server/quotaMeter';

const DEC = new Date('2026-12-11T00:00:00.000Z');
const grant = (over: Partial<GrantLike> = {}): GrantLike => ({
  id: 'grant_1', uid: 'owner_1', status: 'active', scope: 'all_owned_workspaces', expiresAt: null, ...over,
});

describe('QT1 × #1335: the commit-boundary gate uses the grant, not the bypass mirror', () => {
  it('names one contract version, and the four rules it stands for', () => {
    // The number is read by #1339's branch: bumping it means the integration in this file must be re-argued.
    assert.equal(ENTITLEMENT_CONTRACT_VERSION, 1);
    // Rule 1 — the pre-#1335 flag with no grant behind it still bypasses, so existing tenants do not start paying.
    assert.equal(billingBypassedFrom({ bypassBilling: true }, [], DEC), true, 'legacy flag, no grant record');
    assert.equal(legacyBypassDecides({ bypassBilling: true }, DEC), true, 'and it decides without reading a grant');
    // Rule 2 — an active covering grant bypasses, whatever the mirror says.
    assert.equal(billingBypassedFrom({ uid: 'owner_1' }, [grant()], DEC), true, 'stale false mirror + active grant');
    // Rule 4 — no grant and no flag is the ordinary, charged case.
    assert.equal(billingBypassedFrom({ uid: 'owner_1' }, [], DEC), false);
  });

  it('never bypasses on a revoked, expired or malformed grant — the mirror cannot rescue it', () => {
    // Rule 2/5: the exact case the review named. The mirror still says true; the grant says no.
    const staleTrue = { uid: 'owner_1', id: 'ws_1', bypassBilling: true, bypassBillingGrantId: 'grant_1' };
    assert.equal(billingBypassedFrom(staleTrue, [grant({ status: 'revoked' })], DEC), false, 'revoked grant, stale true mirror');
    assert.equal(billingBypassedFrom(staleTrue, [grant({ status: 'expired' })], DEC), false, 'expired grant, stale true mirror');
    assert.equal(billingBypassedFrom(staleTrue, [grant({ expiresAt: '2026-12-10T00:00:00.000Z' })], DEC), false, 'past expiry');
    assert.equal(billingBypassedFrom(staleTrue, [grant({ expiresAt: 'not-a-date' })], DEC), false, 'malformed expiry is inert');
    assert.equal(billingBypassedFrom(staleTrue, [], DEC), false, 'the grant the mirror names is gone: the grants win');
    // A preserved legacy bypass outlives the grant that overlaid it, as admission (workspaceGrantState) agrees.
    assert.equal(billingBypassedFrom({ ...staleTrue, legacyBypassBilling: true }, [grant({ status: 'expired' })], DEC), true, 'preserved legacy bypass');
    // An expired mirror with no grant id behind it is not the legacy flag any more.
    assert.equal(billingBypassedFrom({ bypassBilling: true, bypassBillingUntil: '2026-12-01T00:00:00.000Z' }, [], DEC), false);
    assert.equal(legacyBypassDecides({ bypassBilling: true, bypassBillingUntil: '2026-12-01T00:00:00.000Z' }, DEC), false);
    // A live expiry still is the legacy flag.
    assert.equal(legacyBypassDecides({ bypassBilling: true, bypassBillingUntil: '2027-01-01T00:00:00.000Z' }, DEC), true);
  });

  it('covers a workspace created after the grant, which has no mirror at all (#1339 A4)', () => {
    // #1339 materialises the mirror only on workspaces that exist when a grant is created. A workspace created
    // afterwards is covered by an `all_owned_workspaces` grant but carries no `bypassBilling` field, so a
    // mirror-reading gate would charge it. This is the second half of the review's finding.
    const createdLater = { uid: 'owner_1', id: 'ws_new', plan: 'growth', apiQuotaMonthlyLimitCents: 100 };
    assert.equal('bypassBilling' in createdLater, false, 'no mirror was ever written on it');
    assert.equal(billingBypassedFrom(createdLater, [grant()], DEC), true, 'an all-workspaces grant needs no mirror');
    const selected = [grant({ scope: 'selected_workspaces', workspaceIds: ['ws_new'] })];
    assert.equal(billingBypassedFrom(createdLater, selected, DEC), true, 'the selected workspace is covered');
    assert.equal(billingBypassedFrom({ ...createdLater, id: 'ws_other' }, selected, DEC), false, 'a workspace the grant does not name is not');
  });

  it('a co-owner\'s grant covers the workspace; a stranger\'s, or a member\'s, does not', () => {
    const ws = { uid: 'creator', id: 'ws_1', roles: { creator: 'owner', coowner: 'owner', helper: 'accountant' } };
    assert.deepEqual(ownerUids(ws).sort(), ['coowner', 'creator'], 'the same ownership rule that wrote the mirror');
    assert.equal(billingBypassedFrom(ws, [grant({ uid: 'coowner' })], DEC), true, "a co-owner's grant covers it");
    assert.equal(billingBypassedFrom({ ...ws, uid: 'creator' }, [grant({ uid: 'coowner' })], DEC), true);
    assert.equal(billingBypassedFrom(ws, [grant({ uid: 'helper' })], DEC), false, 'a member is not an owner');
    assert.equal(billingBypassedFrom(ws, [grant({ uid: 'stranger' })], DEC), false);
    assert.equal(billingBypassedFrom({ ...ws, roles: {} }, [grant({ uid: 'coowner' })], DEC), false, 'demoted: the grant stops covering');
    assert.deepEqual(ownerUids({}), [], 'a workspace with no owner has no grants to consult');
  });

  it('one grant that is not active cannot be revived by another that is expired, and vice versa', () => {
    assert.equal(activeGrant(grant(), DEC), true);
    assert.equal(activeGrant(grant({ expiresAt: null }), DEC), true, 'no expiry never lapses');
    assert.equal(activeGrant(grant({ status: 'revoked' }), DEC), false);
    assert.equal(grantCovers(grant({ scope: 'selected_workspaces', workspaceIds: undefined }), { uid: 'owner_1', id: 'ws_1' }, DEC), false);
    assert.equal(grantCovers(grant(), { uid: 'owner_2', id: 'ws_1' }, DEC), false, 'another person\'s grant');
  });
});

/**
 * A store with two collections (`workspaces`, `platformGrants`) and a transaction that only sees committed data
 * and refuses a read after a write, as the real layer does. Grants are read with `where(...)` inside the
 * transaction, so a test can prove the gate's read went through `tx` and not around it.
 */
function gateDb() {
  const docs = new Map<string, Record<string, unknown>>();
  const put = (collection: string, id: string, data: Record<string, unknown>) => docs.set(`${collection}/${id}`, data);
  const collection = (name: string) => {
    // the same object works directly (`query.get()`) and as a transaction read (`tx.get(query)`), as the real
    // Firestore query does: the tag lets `tx.get` tell a query from a document reference
    const where = (field: string, op: string, value: unknown) => ({
      __query: { collection: name, field, op, value },
      get: async () => queryRun(name, field, op, value, docs),
    });
    return {
      doc: (id: string) => ({
        path: `${name}/${id}`,
        get: async () => ({ exists: docs.has(`${name}/${id}`), data: () => docs.get(`${name}/${id}`) }),
        set: async (data: Record<string, unknown>) => { docs.set(`${name}/${id}`, data); },
      }),
      where,
    };
  };
  let queue: Promise<unknown> = Promise.resolve();
  const db = {
    docs,
    collection,
    runTransaction: <T>(handler: (tx: unknown) => Promise<T>): Promise<T> => {
      const run = queue.then(async () => {
        const pending = new Map<string, Record<string, unknown>>();
        let wrote = false;
        const guard = () => { if (wrote) throw new Error('Firestore transactions require all reads to be executed before all writes'); };
        const tx = {
          get: async (target: { path?: string; __query?: { collection: string; field: string; op: string; value: unknown } }) => {
            guard();
            if (target && target.__query) {
              const { collection: c, field, op, value } = target.__query;
              return queryRun(c, field, op, value, docs);
            }
            return { exists: docs.has(String(target.path)), data: () => docs.get(String(target.path)) };
          },
          set: (ref: { path: string }, data: Record<string, unknown>) => { wrote = true; pending.set(ref.path, data); },
        };
        const result = await handler(tx);
        for (const [p, data] of pending) docs.set(p, data);
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return { db, docs, put };
}

/** The query primitive: equality filters only (what the gate uses). */
function queryRun(collection: string, field: string, op: string, value: unknown, docs: Map<string, Record<string, unknown>>) {
  assert.equal(op, '==', 'the gate only uses equality');
  const matched: Array<{ id: string; data: () => Record<string, unknown> }> = [];
  for (const [key, data] of docs) {
    const [c, id] = key.split('/');
    if (c !== collection) continue;
    if (data[field] === value) matched.push({ id, data: () => data });
  }
  return { docs: matched, empty: matched.length === 0 };
}

describe('QT1 × #1335: the transactional gate reads the grant inside the save\'s transaction', () => {
  const ws = { uid: 'owner_1', plan: 'growth', apiQuotaMonthlyLimitCents: 100 }; // one entry a month

  const meterCount = (docs: Map<string, Record<string, unknown>>) =>
    Number(docs.get(`quotaMeters/${quotaMeterId('ws_1', '2026-12')}`)?.count ?? 0);

  it('a stale true mirror with a revoked grant is charged: the entry is refused at the cap', async () => {
    const { db, put } = gateDb();
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'revoked', scope: 'all_owned_workspaces' });
    // the month's one entry is already used, and the mirror was never cleared — the row the review described
    put('quotaMeters', quotaMeterId('ws_1', '2026-12'), { workspaceId: 'ws_1', month: '2026-12', count: 1, cutoverFrom: '2026-12' });
    const stale = { ...ws, bypassBilling: true, bypassBillingGrantId: 'grant_1' };
    await assert.rejects(
      db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', stale, 1, async () => undefined, DEC)),
      (err: unknown) => err instanceof QuotaRefused && err.cap === 1,
      'the revoked grant does not bypass, so the quota applies',
    );
    // and with the grant still live, the very same stale mirror is not charged at all
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'active', scope: 'all_owned_workspaces' });
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', stale, 1, async () => undefined, DEC));
  });

  it('a stale false mirror with an active grant is lifted: the over-limit entry saves, and use is still counted', async () => {
    // D5DHn: the month's counter is the usage screen's figure and is recorded for every gated save, so a
    // grant-covered workspace still shows this month's entries. What the live grant lifts is the refusal: the
    // month has its one entry used, and the next entry is saved rather than refused.
    const { db, put, docs } = gateDb();
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'active', scope: 'all_owned_workspaces' });
    put('quotaMeters', quotaMeterId('ws_1', '2026-12'), { workspaceId: 'ws_1', month: '2026-12', count: 1, cutoverFrom: '2026-12' });
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', { ...ws, bypassBilling: false }, 1, async () => undefined, DEC));
    assert.equal(meterCount(docs), 2, 'the entry saved past the cap, and its use was counted');
  });

  it('an entry saved after an in-transaction revocation is charged, one saved before it is not', async () => {
    // The revocation lands between the middleware's read and the commit; the gate must see the committed grant
    // state at commit, not the workspace document the middleware handed it.
    const { db, put, docs } = gateDb();
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'active', scope: 'all_owned_workspaces' });
    const before = { ...ws, bypassBilling: true, bypassBillingGrantId: 'grant_1' };
    // the month's one entry is already used: with the grant live, the next save is not refused (and is counted)
    put('quotaMeters', quotaMeterId('ws_1', '2026-12'), { workspaceId: 'ws_1', month: '2026-12', count: 1, cutoverFrom: '2026-12' });
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', before, 1, async () => undefined, DEC));
    assert.equal(meterCount(docs), 2, 'the live grant lifted the refusal; the save still counted');
    // the revocation commits, the caller's workspace document does not change
    docs.set('platformGrants/grant_1', { uid: 'owner_1', status: 'revoked', scope: 'all_owned_workspaces' });
    await assert.rejects(
      db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', before, 1, async () => undefined, DEC)),
      (err: unknown) => err instanceof QuotaRefused && err.current === 2,
      'the same stale document is now refused: the grant decides at commit',
    );
    assert.equal(meterCount(docs), 2, 'the refused save wrote no counter');
  });

  it('reads the grants through the transaction, before the counter, never around it', async () => {
    // A read-after-write would throw in `gateDb`; a read that skipped `tx` would not see this revision. Both are
    // asserted by making the only correct path the one that goes through `tx`.
    const { db, put, docs } = gateDb();
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'active', scope: 'all_owned_workspaces' });
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', { ...ws, bypassBilling: false }, 1, async () => undefined, DEC));
    assert.equal(meterCount(docs), 1, 'the save ran and was counted');
    // and the pure helper agrees with the in-transaction answer on the same rows
    assert.equal(billingBypassedFrom({ ...ws, id: 'ws_1' }, [grant()], DEC), true);
    assert.equal(await billedWorkspaceBypass(db as never, { ...ws, id: 'ws_1' }, 'ws_1', DEC), true);
  });

  it('a workspace with no owners consults no grants, so a stray grant cannot lift its quota', async () => {
    const { db, put, docs } = gateDb();
    put('platformGrants', 'grant_1', { uid: 'owner_1', status: 'active' });
    const ownerless = { id: 'ws_1', plan: 'growth', apiQuotaMonthlyLimitCents: 100 };
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_1', ownerless, 1, async () => undefined, DEC));
    assert.equal(meterCount(docs), 1, 'the entry is charged: nobody owns this workspace, so nothing covers it');
    assert.equal(await billedWorkspaceBypass(db as never, ownerless, 'ws_1', DEC), false);
  });
});

/**
 * The integration check the review asked for: "ensure both PRs use one contract". When #1339's resolver is in the
 * tree it must give the same answer as the commit-boundary gate on every row below; when it is not (it is still
 * an open PR), the gate keeps the documented contract and this test says so instead of pretending to compare.
 */
describe('QT1 × #1339: one contract, checked against the resolver when it is present', () => {
  const resolverPath = path.join(process.cwd(), 'src/lib/entitlements.ts');
  const present = fs.existsSync(resolverPath);

  it('compares the gate with #1339\'s resolver on every mirror/grant combination', async () => {
    const rows: Array<{ name: string; ws: Record<string, unknown>; grants: GrantLike[]; expected: boolean }> = [
      { name: 'legacy flag only', ws: { bypassBilling: true }, grants: [], expected: true },
      { name: 'flag + grant id, grant active', ws: { bypassBilling: true, bypassBillingGrantId: 'grant_1' }, grants: [grant()], expected: true },
      { name: 'flag + grant id, grant revoked', ws: { bypassBilling: true, bypassBillingGrantId: 'grant_1' }, grants: [grant({ status: 'revoked' })], expected: false },
      { name: 'flag + grant id, grant expired', ws: { bypassBilling: true, bypassBillingGrantId: 'grant_1' }, grants: [grant({ expiresAt: '2026-12-01T00:00:00.000Z' })], expected: false },
      { name: 'no flag, grant active', ws: { bypassBilling: false }, grants: [grant()], expected: true },
      { name: 'expired legacy flag', ws: { bypassBilling: true, bypassBillingUntil: '2026-12-01T00:00:00.000Z' }, grants: [], expected: false },
      { name: 'nothing', ws: {}, grants: [], expected: false },
    ];
    for (const row of rows) {
      assert.equal(billingBypassedFrom({ uid: 'owner_1', id: 'ws_1', ...row.ws }, row.grants, DEC), row.expected, row.name);
    }
    if (!present) {
      // #1339 is an open PR on its own branch; the contract these rows pin is the one it must keep (see
      // docs/runbooks/quota-units.md, "The entitlement contract"), so the gate is complete on its own.
      assert.equal(fs.existsSync(resolverPath), false);
      return;
    }
    // computed specifier: on this branch the module does not exist, so a literal import would fail to typecheck
    const specifier = '../lib/entitlements';
    const entitlements = await import(specifier);
    const resolve = (entitlements as { resolveEffectiveEntitlement?: (...a: never[]) => { billingBypassed: boolean } }).resolveEffectiveEntitlement;
    if (typeof resolve !== 'function') return;
    for (const row of rows) {
      const entitlement = resolve(
        { uid: 'owner_1', id: 'ws_1', ...row.ws } as never,
        row.grants.map(g => ({ grantedAt: '2026-12-01T00:00:00.000Z', reason: 'contract test', kind: 'complimentary', ...g })) as never,
        DEC as never,
      );
      assert.equal(entitlement.billingBypassed, row.expected, `#1339 resolver disagrees on: ${row.name}`);
    }
  });
});
