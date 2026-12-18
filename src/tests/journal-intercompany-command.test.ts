import test from 'node:test';
import assert from 'node:assert/strict';
import { journalIntercompanyCommand } from '../server/commands/journalIntercompany';
import { runRegisteredCommand, previewCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';

const source = 'ws-source'; const target = 'ws-target';
const input = { sourceWorkspaceId: source, targetWorkspaceId: target, amountCents: 500, date: '2026-02-01', sourceAccountId: 'source-cash', targetAccountId: 'target-cash' };
function setup() {
  const db = new MemoryDb();
  db.seed(`workspaces/${source}`, { uid: owner.uid, name: 'Source', currency: 'USD' });
  db.seed(`workspaces/${target}`, { uid: owner.uid, name: 'Target', currency: 'USD' });
  db.seed('chartAccounts/source-cash', { id: 'source-cash', workspaceId: source, name: 'Cash', type: 'asset', subtype: 'cash' });
  db.seed('chartAccounts/target-cash', { id: 'target-cash', workspaceId: target, name: 'Cash', type: 'asset', subtype: 'cash' });
  return db;
}
const counters = (): TestCounters => ({ runs: 0, previews: 0, audits: 0, afterCommit: 0 });
const run = (db: MemoryDb, value = input, key?: string, c = counters()) => runRegisteredCommand(fakeRequest(owner, value, key), { definition: withLegacyInputIdempotencyHash(journalIntercompanyCommand), workspaceId: source, input: value }, runnerDependencies(db, c));

test('enforced book axes refuse unlabelled transfers, reject unknown labels and accept per-book labels', async () => {
  const db = setup();
  const strictDims = [{ id: 'property', name: 'Property', role: 'attributed', enforceOnPost: true }];
  db.seed(`workspaces/${source}`, { uid: owner.uid, name: 'Source', currency: 'USD', dimensions: strictDims });
  db.seed(`workspaces/${target}`, { uid: owner.uid, name: 'Target', currency: 'USD', dimensions: strictDims });
  const missing = await run(db);
  assert.equal(missing.ok, false, 'both strict books require their labels');
  assert.equal(db.entries('transactions').length, 0);
  const unknown = await run(db, { ...input, sourceDimensions: { bogus: 'x' }, targetDimensions: { property: 't2' } } as typeof input, 'transfer-unknown');
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.status, 400);
  assert.equal(db.entries('transactions').length, 0);
  const partial = await run(db, { ...input, sourceDimensions: { property: 's1' } } as typeof input, 'transfer-partial');
  assert.equal(partial.ok, false, 'a missing target label refuses the whole transfer');
  assert.equal(db.entries('transactions').length, 0);
  const result = ids(await run(db, { ...input, sourceDimensions: { property: 's1' }, targetDimensions: { property: 't2' } } as typeof input, 'transfer-labelled'));
  const sourceEntry = db.read(`transactions/${result.sourceTxId}`) as { lines: Array<{ dimensions?: Record<string, string> }> };
  const targetEntry = db.read(`transactions/${result.targetTxId}`) as { lines: Array<{ dimensions?: Record<string, string> }> };
  assert.deepEqual(sourceEntry.lines.map(l => l.dimensions), [{ property: 's1' }, { property: 's1' }]);
  assert.deepEqual(targetEntry.lines.map(l => l.dimensions), [{ property: 't2' }, { property: 't2' }]);
});

test('intercompany creates reciprocal entries and audits both books exactly once on retry', async () => {
  const db = setup(); const c = counters();
  const preview = await previewCommand(fakeRequest(owner, input), { definition: journalIntercompanyCommand, workspaceId: source, input }, runnerDependencies(db));
  assert.equal(preview.ok, true, !preview.ok ? String(preview.error || preview.message) : ''); assert.equal(db.entries('transactions').length, 0);
  const first = await run(db, input, 'transfer-1', c); assert.equal(first.ok, true, !first.ok ? String(first.error || first.message) : '');
  if (!first.ok) return;
  const result = first.data as { sourceTxId: string; targetTxId: string; sharedIdentityHash: string };
  const from = db.read(`transactions/${result.sourceTxId}`)!; const to = db.read(`transactions/${result.targetTxId}`)!;
  assert.equal(from.workspaceId, source); assert.equal(to.workspaceId, target);
  assert.equal((from.metadata as Record<string, unknown>).targetTxId, result.targetTxId);
  assert.equal((to.metadata as Record<string, unknown>).sourceTxId, result.sourceTxId);
  assert.equal(db.entries('auditLogs').length, 1); assert.equal(c.audits, 1);
  const replay = await run(db, input, 'transfer-1', c); assert.equal(replay.ok && replay.replayed, true);
  assert.equal(db.entries('transactions').length, 2); assert.equal(db.entries('auditLogs').length, 1); assert.equal(c.audits, 1);
});

test('both workspaces and currencies are checked, including at commit', async () => {
  const db = setup(); db.seed(`workspaces/${target}`, { uid: 'other', name: 'Target', currency: 'USD' });
  const forbidden = await run(db); assert.equal(forbidden.ok, false); if (!forbidden.ok) assert.equal(forbidden.status, 403); assert.equal(db.entries('transactions').length, 0);
  db.seed(`workspaces/${target}`, { uid: owner.uid, name: 'Target', currency: 'EUR' });
  const currency = await run(db); assert.equal(currency.ok, false); if (!currency.ok) assert.equal(currency.status, 400);
  db.seed(`workspaces/${target}`, { uid: owner.uid, name: 'Target', currency: 'USD' });
  db.beforeTransaction = () => { db.beforeTransaction = undefined; db.seed(`workspaces/${target}`, { uid: 'other', name: 'Target', currency: 'USD' }); };
  const changed = await run(db); assert.equal(changed.ok, false); if (!changed.ok) assert.equal(changed.status, 403);
  assert.equal(db.entries('transactions').length, 0);
});

test('a changed chart between preparation and commit refuses both sides', async () => {
  const db = setup();
  db.beforeTransaction = () => { db.beforeTransaction = undefined; db.seed('chartAccounts/target-cash', { id: 'target-cash', workspaceId: target, name: 'Renamed', type: 'asset', subtype: 'cash' }); };
  const changed = await run(db); assert.equal(changed.ok, false); if (!changed.ok) assert.equal(changed.status, 409);
  assert.equal(db.entries('transactions').length, 0);
});

test('a replay does not expose target information after target access is revoked', async () => {
  const db = setup(); const first = await run(db, input, 'transfer-revoke'); assert.equal(first.ok, true);
  db.seed(`workspaces/${target}`, { uid: 'other', currency: 'USD' });
  const retry = await run(db, input, 'transfer-revoke'); assert.equal(retry.ok, false); assert.equal(db.entries('transactions').length, 2);
});

// IC1 (#1322): the clearing account is the partner company's and the direction's, never the first "Intercompany" account
const third = 'ws-third';
const clearingLine = (db: MemoryDb, txId: string, workspaceId: string) => {
  const entry = db.read(`transactions/${txId}`)! as { lines: Array<{ accountId: string; amountCents: number }> };
  const line = entry.lines.find(l => (db.read(`chartAccounts/${l.accountId}`) as { role?: string; name?: string } | undefined)?.name?.startsWith('Intercompany'))!;
  const account = db.read(`chartAccounts/${line.accountId}`) as Record<string, unknown>;
  assert.equal(account.workspaceId, workspaceId);
  return { line, account };
};
const ids = (result: Awaited<ReturnType<typeof run>>) => {
  assert.equal(result.ok, true, !result.ok ? String(result.error || result.message) : '');
  return (result as { data: { sourceTxId: string; targetTxId: string } }).data;
};

test('IC1: with three companies, A→B and A→C use two different Due From accounts in A', async () => {
  const db = setup();
  db.seed(`workspaces/${third}`, { uid: owner.uid, name: 'Third', currency: 'USD' });
  db.seed('chartAccounts/third-cash', { id: 'third-cash', workspaceId: third, name: 'Cash', type: 'asset', subtype: 'cash' });
  const toTarget = ids(await run(db));
  const toThird = ids(await run(db, { ...input, targetWorkspaceId: third, targetAccountId: 'third-cash' }, 'transfer-third'));
  const first = clearingLine(db, toTarget.sourceTxId, source);
  const second = clearingLine(db, toThird.sourceTxId, source);
  assert.notEqual(first.account.id, second.account.id, 'a separate account per partner');
  assert.equal(first.account.intercompanyPartnerId, target);
  assert.equal(second.account.intercompanyPartnerId, third);
  assert.equal(second.account.name, 'Intercompany Due From Third');
  assert.equal(first.account.code, '1300');
  assert.equal(second.account.code, '1301', 'the second partner account takes the next free code, not 1300 again');
  assert.equal(first.line.amountCents, 500); assert.equal(second.line.amountCents, 500);
  const receivedByThird = clearingLine(db, toThird.targetTxId, third);
  assert.equal(receivedByThird.account.type, 'liability');
  assert.equal(receivedByThird.account.intercompanyPartnerId, source);
});

test('IC1: a transfer back the other way debits a Due From account, not the Due To liability', async () => {
  const db = setup();
  const there = ids(await run(db));
  const backInput = { sourceWorkspaceId: target, targetWorkspaceId: source, amountCents: 200, date: '2026-02-02', sourceAccountId: 'target-cash', targetAccountId: 'source-cash' };
  const back = ids(await runRegisteredCommand(fakeRequest(owner, backInput, 'transfer-back'), { definition: withLegacyInputIdempotencyHash(journalIntercompanyCommand), workspaceId: target, input: backInput }, runnerDependencies(db, counters())));
  const owedToSource = clearingLine(db, there.targetTxId, target).account;
  const owedBySource = clearingLine(db, back.sourceTxId, target);
  assert.equal(owedToSource.type, 'liability');
  assert.equal(owedBySource.account.type, 'asset');
  assert.notEqual(owedBySource.account.id, owedToSource.id);
  assert.equal(owedBySource.line.amountCents, 200, 'the asset is debited');
});

test('IC1: a legacy clearing account named for this partner is kept; one named for another partner is not used', async () => {
  const db = setup();
  db.seed('chartAccounts/legacy-target', { id: 'legacy-target', workspaceId: source, name: 'Intercompany Due From Target', code: '1300', type: 'asset' });
  db.seed('chartAccounts/legacy-other', { id: 'legacy-other', workspaceId: source, name: 'Intercompany Due From Someone Else', type: 'asset' });
  const result = ids(await run(db));
  assert.equal(clearingLine(db, result.sourceTxId, source).account.id, 'legacy-target');
});

// IC1b (#1322, audit of #1413)
test('IC1b: a reused legacy account is tagged with its partner, so a second company with the same name gets its own', async () => {
  const db = setup();
  db.seed('chartAccounts/legacy-target', { id: 'legacy-target', workspaceId: source, name: 'Intercompany Due From Target', code: '1300', type: 'asset' });
  const first = ids(await run(db));
  assert.equal(clearingLine(db, first.sourceTxId, source).account.id, 'legacy-target');
  const tagged = db.read('chartAccounts/legacy-target') as Record<string, unknown>;
  assert.equal(tagged.intercompanyPartnerId, target);
  assert.equal(tagged.role, 'intercompany');
  // another company, also called "Target"
  const twin = 'ws-twin';
  db.seed(`workspaces/${twin}`, { uid: owner.uid, name: 'Target', currency: 'USD' });
  db.seed('chartAccounts/twin-cash', { id: 'twin-cash', workspaceId: twin, name: 'Cash', type: 'asset', subtype: 'cash' });
  const toTwin = ids(await run(db, { ...input, targetWorkspaceId: twin, targetAccountId: 'twin-cash' }, 'transfer-twin'));
  const twinAccount = clearingLine(db, toTwin.sourceTxId, source).account;
  assert.notEqual(twinAccount.id, 'legacy-target', 'the same name does not share the account');
  assert.equal(twinAccount.intercompanyPartnerId, twin);
  assert.equal(twinAccount.code, '1301');
  // the first partner still uses its own account
  const again = ids(await run(db, input, 'transfer-again'));
  assert.equal(clearingLine(db, again.sourceTxId, source).account.id, 'legacy-target');
});

test('IC1b: an archived clearing account is not chosen, and a legacy account with another role is not reused', async () => {
  const db = setup();
  db.seed('chartAccounts/old-tagged', { id: 'old-tagged', workspaceId: source, name: 'Intercompany Due From Target', code: '1300', type: 'asset', role: 'intercompany', intercompanyPartnerId: target, isArchived: true });
  db.seed('chartAccounts/other-role', { id: 'other-role', workspaceId: source, name: 'Intercompany Due From Target', code: '1301', type: 'asset', role: 'ar' });
  const result = ids(await run(db));
  const account = clearingLine(db, result.sourceTxId, source).account;
  assert.ok(!['old-tagged', 'other-role'].includes(String(account.id)), String(account.id));
  assert.equal(account.code, '1302', 'codes 1300 and 1301 are taken');
  assert.equal(account.intercompanyPartnerId, target);
  assert.equal((db.read('chartAccounts/other-role') as Record<string, unknown>).role, 'ar', 'not re-tagged');
});

test('owner review on #1428: a legacy account that holds a transfer with one company is not claimed by another of the same name', async () => {
  const db = setup();
  db.seed('chartAccounts/legacy-target', { id: 'legacy-target', workspaceId: source, name: 'Intercompany Due From Target', code: '1300', type: 'asset' });
  // posted before accounts were tagged: a transfer to a company also named "Target", on the legacy account
  const twin = 'ws-twin';
  db.seed(`workspaces/${twin}`, { uid: owner.uid, name: 'Target', currency: 'USD' });
  db.seed('transactions/old-twin', { id: 'old-twin', workspaceId: source, date: '2026-01-05', status: 'completed', type: 'actual',
    metadata: { isIntercompany: true, targetWorkspaceId: twin }, lines: [{ accountId: 'legacy-target', amountCents: 5000 }, { accountId: 'cash', amountCents: -5000 }] });
  const result = ids(await run(db));
  const account = clearingLine(db, result.sourceTxId, source).account;
  assert.notEqual(account.id, 'legacy-target', 'its balance with the other company is not reclassified');
  assert.equal(account.intercompanyPartnerId, target);
  const legacy = db.read('chartAccounts/legacy-target') as Record<string, unknown>;
  assert.equal(legacy.intercompanyPartnerId, undefined, 'the legacy account is left untagged');
});
