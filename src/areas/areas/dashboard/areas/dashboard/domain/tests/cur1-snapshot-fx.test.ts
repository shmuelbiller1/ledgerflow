import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { balancesAsOf, buildSnapshot, freshSnapshot, rebuildSnapshots, snapshotId } from '../server/services/balanceSnapshots';
import { profitByLabel } from '../server/reports/byLabel';
import { CUR1_CASES, cur1Accounts, cur1Entry } from './helpers/cur1Fixtures';
import { withCorruptFixtureAllowed } from './helpers/balanceRouteHarness';

const url = process.env.LF_TEST_DATABASE_URL;
describe('CUR-1b: real PostgreSQL label snapshots conserve home minor units', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const workspaces: string[] = [];
  before(async () => { process.env.DATABASE_URL = url; const { getDb } = await import('../server/db/firestore'); db = getDb(); });
  after(async () => {
    if (!db) return;
    for (const ws of workspaces) for (const table of ['periodBalances', 'transactions', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`DELETE FROM public."${table}" WHERE workspace_id=$1 OR id=$1`, [ws]);
    }
    await db.terminate();
  });
  for (const c of CUR1_CASES) test(`${c.books}: live, saved, delta and legacy-snapshot paths agree`, async () => {
    const ws = `cur1_${randomUUID()}`;
    workspaces.push(ws);
    await db.collection('workspaces').doc(ws).set({ uid: 'u', name: 'CUR-1 book', currency: c.books });
    const accounts = cur1Accounts.map(a => ({ ...a, id: `${ws}_${a.id}`, workspaceId: ws }));
    for (const a of accounts) await db.collection('chartAccounts').doc(a.id).set(a);
    const entry = cur1Entry(c, { id: `${ws}_entry`, workspaceId: ws });
    entry.lines = entry.lines.map(l => ({ ...l, accountId: `${ws}_${l.accountId}` }));
    // Deliberately seed a legacy foreign entry without stored home amounts, bypassing
    // modern write-time home filling. The entry itself is balanced in source units.
    const save = async (t: typeof entry) => withCorruptFixtureAllowed(db.pool, client => client.query(
      'INSERT INTO public.transactions (id,data) VALUES ($1,$2::jsonb)', [t.id, JSON.stringify(t)]));
    await save(entry);
    const check = (got: Awaited<ReturnType<typeof balancesAsOf>>, multiplier = 1) => {
      assert.equal(got.accounts[accounts[0].id], c.whole * multiplier);
      const live = profitByLabel(accounts, [entry], 'project', '2026-03-01', '2026-03-31', c.books);
      for (const [i, name] of ['Alpha', 'Beta'].entries()) {
        assert.equal(got.byLabel?.project?.[name]?.[accounts[0].id], c.parts[i] * multiplier);
        assert.equal(got.byLabel?.project?.[name]?.[accounts[0].id], live.columns.find(col => col.value === name)!.expense * multiplier);
      }
    };
    const before = await balancesAsOf(db, ws, '2026-03-31', { byLabel: true });
    assert.equal(before.snapshot, null);
    check(before);
    await buildSnapshot(db, ws, '2026-03-01', 'cur1-test');
    const saved = await balancesAsOf(db, ws, '2026-03-31', { byLabel: true });
    assert.equal(saved.snapshot?.asOf, '2026-03-01');
    assert.equal(saved.entriesRead, 0);
    check(saved);
    await save({ ...entry, id: `${ws}_delta`, date: '2026-03-02' });
    const delta = await balancesAsOf(db, ws, '2026-03-31', { byLabel: true });
    assert.equal(delta.entriesRead, 1);
    check(delta, 2);
    // Existing split-aware snapshots can contain the old part-by-part FX error.
    // Remove the new version marker and corrupt their label bucket: never reuse it by label.
    await db.pool.query(`UPDATE public."periodBalances" SET data = (data - 'labelHomeShares') || $2::jsonb WHERE id=$1`,
      [snapshotId(ws, '2026-03-01'), JSON.stringify({ byLabel: { project: { Alpha: { [accounts[0].id]: 9999 } } } })]);
    const legacy = await balancesAsOf(db, ws, '2026-03-31', { byLabel: true });
    assert.equal(legacy.snapshot, null);
    check(legacy, 2);
    assert.ok((await balancesAsOf(db, ws, '2026-03-31')).snapshot, 'unfiltered account snapshots remain usable');
    await buildSnapshot(db, ws, '2026-03-01', 'cur1-rebuild');
    check(await balancesAsOf(db, ws, '2026-03-31', { byLabel: true }), 2);
    for (const suffix of ['entry', 'delta']) await save({ ...entry, id: `${ws}_reverse_${suffix}`, date: '2026-03-03',
      lines: entry.lines.map(l => ({ ...l, amountCents: -l.amountCents })) });
    const cancelled = await balancesAsOf(db, ws, '2026-03-31', { byLabel: true });
    assert.equal(cancelled.accounts[accounts[0].id] || 0, 0, 'legacy reversal cancels the converted whole');
    for (const name of ['Alpha', 'Beta']) assert.equal(cancelled.byLabel?.project?.[name]?.[accounts[0].id] || 0, 0,
      'legacy reversal cancels each saved-plus-delta label bucket');

  });
  for (const [books, rate] of [['USD', 1.1], ['JPY', 110], ['KWD', 0.11]] as const) {
    test(`${books}: pre-rounding snapshots never mix old account balances with new reversal deltas`, async () => {
      const ws = `cur1_rounding_${randomUUID()}`;
      workspaces.push(ws);
      await db.collection('workspaces').doc(ws).set({ uid: 'u', name: 'Pre-rounding cache', currency: books });
      const accounts = cur1Accounts.map(a => ({ ...a, id: `${ws}_${a.id}`, workspaceId: ws }));
      for (const a of accounts) await db.collection('chartAccounts').doc(a.id).set(a);
      // EUR -.05 at the chosen major-unit rate = -5.5 book minor units → -6.
      // The prior Math.round cache held expense -5, cash +6, earnings +5.
      const entry = cur1Entry(CUR1_CASES[0], { id: `${ws}_entry`, workspaceId: ws, exchangeRate: rate });
      entry.lines = entry.lines.map((l, i) => ({ ...l, accountId: accounts[i].id, amountCents: i === 0 ? -5 : 5 }));
      const save = async (t: typeof entry) => withCorruptFixtureAllowed(db.pool, client => client.query(
        'INSERT INTO public.transactions (id,data) VALUES ($1,$2::jsonb)', [t.id, JSON.stringify(t)]));
      await save(entry);
      await buildSnapshot(db, ws, '2026-03-01', 'rounding-fixture');
      const expense = accounts[0].id;
      const cash = accounts[1].id;
      const oldRounding = { accounts: { [expense]: -5, [cash]: 6 }, retainedEarnings: 5,
        credits: { [expense]: 5 }, byLabel: { project: { Alpha: { [expense]: -3 }, Beta: { [expense]: -2 }, Unassigned: { [cash]: 6 } } } };
      const restoreOldCache = () => db.pool.query(`UPDATE public."periodBalances" SET data = (data - 'homeRoundingVersion') || $2::jsonb WHERE id=$1`, [
        snapshotId(ws, '2026-03-01'), JSON.stringify(oldRounding),
      ]);
      await restoreOldCache();
      assert.equal(await freshSnapshot(db, ws, '2026-03-31'), null, 'shared snapshot consumer rejects old rounding for every read');
      for (const byLabel of [false, true]) {
        const live = await balancesAsOf(db, ws, '2026-03-31', { byLabel });
        assert.equal(live.snapshot, null);
        assert.equal(live.accounts[expense], -6);
        assert.equal(live.accounts[cash], 6);
        assert.equal(live.retainedEarnings, 6);
        assert.equal(live.credits?.[expense], 6);
        if (byLabel) for (const value of ['Alpha', 'Beta']) assert.equal(live.byLabel?.project?.[value]?.[expense], -3);
      }
      assert.deepEqual(await rebuildSnapshots(db, ws, 'rounding-rebuild'), { built: ['2026-03-01'] });
      assert.deepEqual(await rebuildSnapshots(db, ws, 'rounding-rebuild'), { built: [] });
      assert.ok(await freshSnapshot(db, ws, '2026-03-31'), 'rebuilt rounding version is usable');
      const rebuilt = await balancesAsOf(db, ws, '2026-03-31');
      assert.equal(rebuilt.entriesRead, 0);
      assert.equal(rebuilt.accounts[expense], -6);
      assert.equal(rebuilt.retainedEarnings, 6);
      await save({ ...entry, id: `${ws}_reverse`, date: '2026-03-02', lines: entry.lines.map(l => ({ ...l, amountCents: -l.amountCents })) });
      for (const byLabel of [false, true]) {
        const cancelled = await balancesAsOf(db, ws, '2026-03-31', { byLabel });
        assert.ok(cancelled.snapshot);
        assert.equal(cancelled.entriesRead, 1);
        assert.equal(cancelled.accounts[expense] || 0, 0);
        assert.equal(cancelled.accounts[cash] || 0, 0);
        assert.equal(cancelled.retainedEarnings, 0);
        if (byLabel) for (const value of ['Alpha', 'Beta']) assert.equal(cancelled.byLabel?.project?.[value]?.[expense] || 0, 0);
      }
      // Reintroduce an old cache while a new-semantics delta exists: full recompute must still cancel.
      await restoreOldCache();
      for (const byLabel of [false, true]) {
        const cancelled = await balancesAsOf(db, ws, '2026-03-31', { byLabel });
        assert.equal(cancelled.snapshot, null);
        assert.equal(cancelled.entriesRead, 2);
        assert.equal(cancelled.accounts[expense] || 0, 0);
        assert.equal(cancelled.accounts[cash] || 0, 0);
        assert.equal(cancelled.retainedEarnings, 0);
      }
    });
  }

});
