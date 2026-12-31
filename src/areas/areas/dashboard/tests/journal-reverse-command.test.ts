import test from 'node:test';
import assert from 'node:assert/strict';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { runRegisteredCommand, previewCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId, type TestCounters } from './helpers/commandTestUtils';
import { calculateFilteredTotals, isPostable } from '../lib/txFilters';
import type { ChartAccount, Transaction } from '../types';

process.env.SYSTEM_SALT ||= 'journal-reverse-test-salt-0123456789abcdef';

function setup() {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD', members: [owner.uid, 'viewer'], roles: { viewer: 'viewer' } });
  for (const id of ['cash', 'expense']) db.seed(`chartAccounts/${id}`, { id, workspaceId, name: id, type: id === 'cash' ? 'asset' : 'expense' });
  db.seed('transactions/entry', { id: 'entry', workspaceId, uid: owner.uid, date: '2026-01-05', description: 'Supplies', currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual', totalAmountCents: 100, lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }] });
  return db;
}
const input = { id: 'entry', reversalDate: '2026-02-01', reason: 'Mistake' };
const counters = (): TestCounters => ({ runs: 0, previews: 0, audits: 0, afterCommit: 0 });
const run = (db: MemoryDb, values = input, operationId?: string, c = counters()) => runRegisteredCommand(fakeRequest(owner, values, operationId), { definition: withLegacyInputIdempotencyHash(journalReverseCommand), workspaceId, input: values }, runnerDependencies(db, c));

test('reversal creates the opposite lines, links the original, audits and replays once', async () => {
  const db = setup(); const c = counters();
  const preview = await previewCommand(fakeRequest(owner, input), { definition: journalReverseCommand, workspaceId, input }, runnerDependencies(db));
  assert.equal(preview.ok, true); assert.equal(db.entries('transactions').length, 1);
  const first = await run(db, input, 'reverse-1', c);
  assert.equal(first.ok, true, !first.ok ? first.message : ''); if (!first.ok) return;
  const result = first.data as { reversal: { id: string; lines: Array<{ amountCents: number }> }; replacement: unknown };
  assert.deepEqual(result.reversal.lines.map(l => l.amountCents), [-100, 100]);
  assert.equal(db.read('transactions/entry')?.reversalEventId, result.reversal.id);
  assert.ok(db.read(`transactions/${result.reversal.id}`)); assert.equal(result.replacement, null); assert.equal(c.audits, 1);
  const again = await run(db, input, 'reverse-1', c);
  assert.equal(again.ok && again.replayed, true); assert.equal(db.entries('transactions').length, 2); assert.equal(c.audits, 1);
  const duplicate = await run(db, input);
  assert.equal(duplicate.ok, false); if (!duplicate.ok) assert.match(duplicate.message, /already been reversed/);
});

test('In/Out totals after a reversal: effective activity nets to zero and all activity shows both sides', async () => {
  const db = setup();
  const result = await run(db);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  const transactions = db.entries('transactions').map(e => ({ id: e.id, ...e.data }) as unknown as Transaction);
  const accounts = [
    { id: 'cash', workspaceId, name: 'Cash', type: 'asset', category: 'Cash' },
    { id: 'expense', workspaceId, name: 'Supplies', type: 'expense', category: 'Operating' },
  ] as ChartAccount[];
  const all = calculateFilteredTotals(transactions, accounts, 'USD');
  const effective = calculateFilteredTotals(transactions, accounts, 'USD', { includeReversed: false });
  assert.equal(transactions.length, 2, 'the entry and its reversal are both booked');
  assert.deepEqual([all.inflowCents, all.outflowCents], [100, 100], 'all activity shows the reversal and the original');
  assert.deepEqual([effective.inflowCents, effective.outflowCents], [0, 0], 'a reversed pair adds nothing in effective activity');
});

test('a bank line matched to a reversed entry goes back with the bank\'s correction, and a withdrawn line is deleted', async () => {
  const db = setup();
  db.seed('bankLines/mod', { id: 'mod', workspaceId, status: 'matched', matchedTransactionId: 'entry', date: '2026-01-05', description: 'Old', amountCents: -100, currency: 'USD', bankChange: 'modified', bankCorrection: { date: '2026-01-06', description: 'New', amountCents: -120, currency: 'USD' } });
  db.seed('bankLines/gone', { id: 'gone', workspaceId, status: 'matched', matchedTransactionId: 'entry', date: '2026-01-05', description: 'Gone', amountCents: -100, currency: 'USD', bankChange: 'removed' });
  const result = await run(db, { ...input, reversalDate: '2026-01-05' });
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  const mod = db.read('bankLines/mod');
  assert.deepEqual([mod?.status, mod?.date, mod?.description, mod?.amountCents, mod?.matchedTransactionId ?? null, mod?.matchedPaymentId ?? null, mod?.bankChange ?? null, mod?.bankCorrection ?? null],
    ['pending', '2026-01-06', 'New', -120, null, null, null, null]);
  assert.equal(db.read('bankLines/gone'), undefined, 'a line the bank withdrew does not come back to To review');
});

test('a bank correction dated in a closed period refuses to free the line and writes nothing', async () => {
  const db = setup();
  db.seed('transactions/entry', { ...db.read('transactions/entry')!, date: '2026-02-05' });
  db.seed('bankLines/mod', { id: 'mod', workspaceId, status: 'matched', matchedTransactionId: 'entry', date: '2026-02-05', description: 'Old', amountCents: -100, currency: 'USD', bankChange: 'modified', bankCorrection: { date: '2026-01-20', description: 'New', amountCents: -100, currency: 'USD' } });
  seedWorkspace(db, workspaceId, { lockDate: '2026-01-31' });
  const result = await run(db, { ...input, reversalDate: '2026-02-05' });
  assert.equal(result.ok, false);
  if (!result.ok) { assert.equal(result.status, 409); assert.match(result.message, /Period Locked/i); }
  const line = db.read('bankLines/mod');
  assert.deepEqual([line?.status, line?.date, line?.matchedTransactionId], ['matched', '2026-02-05', 'entry']);
  assert.equal(db.read('transactions/entry')?.reversalEventId, undefined);
  assert.equal(db.entries('transactions').length, 1);
});

test('a draft journal entry cannot create a live reversal', async () => {
  const db = setup();
  db.seed('transactions/entry', { ...db.read('transactions/entry')!, status: 'draft' });
  const result = await run(db);
  assert.equal(result.ok, false);
  if (!result.ok) { assert.equal(result.status, 409); assert.match(result.message, /not a live posted entry/); }
  assert.equal(db.entries('transactions').length, 1, 'the draft remains the only transaction');
  assert.equal(db.read('transactions/entry')?.reversalEventId, undefined);
});

test('documents, locked dates, different workspaces and viewers are refused without writes', async () => {
  const db = setup();
  db.seed('transactions/entry', { ...db.read('transactions/entry')!, metadata: { invoiceId: 'inv' } });
  const doc = await run(db); assert.equal(doc.ok, false); if (!doc.ok) assert.equal(doc.status, 409);
  assert.equal(db.entries('transactions').length, 1);
  db.seed('transactions/entry', { ...db.read('transactions/entry')!, metadata: {} });
  seedWorkspace(db, workspaceId, { lockDate: '2026-02-28' });
  const locked = await run(db); assert.equal(locked.ok, false); if (!locked.ok) { assert.equal(locked.status, 400); assert.match(locked.message, /Period Locked/i); }
  seedWorkspace(db, workspaceId);
  const mismatch = await run(db, { ...input, requestedWorkspaceId: 'other' } as typeof input); assert.equal(mismatch.ok, false); if (!mismatch.ok) assert.equal(mismatch.status, 403);
  seedWorkspace(db, workspaceId, { members: [owner.uid, 'viewer'], roles: { viewer: 'viewer' } });
  const viewer = await runRegisteredCommand(fakeRequest({ uid: 'viewer' }, input), { definition: journalReverseCommand, workspaceId, input }, runnerDependencies(db));
  assert.equal(viewer.ok, false); if (!viewer.ok) assert.equal(viewer.status, 403);
  assert.equal(db.entries('transactions').length, 1);
});


test('a replacement is born as a fresh correction, never with caller-supplied reversal or document ownership', async () => {
  const db = setup();
  const values = {
    ...input,
    replacement: {
      description: 'Corrected supplies', currency: 'USD', totalAmountCents: 100,
      status: 'completed', type: 'actual',
      reversalEventId: 'forged-reversal',
      metadata: { reversalEventId: 'forged-meta', invoiceId: 'foreign-invoice', billId: 'foreign-bill', memo: 'keep me' },
      lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }],
    },
  } as never;
  const result = await run(db, values);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  if (!result.ok) return;
  const replacementId = (result.data as { replacement?: { id: string } }).replacement?.id;
  assert.ok(replacementId);
  const replacement = db.read(`transactions/${replacementId}`)! as { reversalEventId?: string; metadata?: Record<string, unknown> };
  assert.equal(replacement.reversalEventId, undefined);
  assert.equal(replacement.metadata?.reversalEventId, undefined);
  assert.equal(replacement.metadata?.invoiceId, undefined);
  assert.equal(replacement.metadata?.billId, undefined);
  assert.equal(replacement.metadata?.memo, 'keep me');
});

test('a consolidation elimination journal can be reversed and its marker stays on both new entries', async () => {
  const db = setup();
  db.seed('transactions/entry', { ...db.read('transactions/entry')!, metadata: { consolidationOnly: true, isElimination: true } });
  const result = await run(db, { ...input, replacement: {
    date: '2026-02-01', description: 'Corrected elimination', currency: 'USD', status: 'completed', type: 'actual',
    lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }],
  } } as typeof input);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  if (!result.ok) return;
  const data = result.data as { reversal: { id: string }; replacement: { id: string } };
  for (const id of [data.reversal.id, data.replacement.id]) {
    const row = db.read(`transactions/${id}`) as { metadata?: Record<string, unknown> };
    assert.equal(row.metadata?.consolidationOnly, true);
    assert.equal(isPostable(row as unknown as Transaction), false);
  }
  assert.equal(db.read('transactions/entry')?.reversalEventId, data.reversal.id);
});

test('strict labels enabled later still allow the exact reversal while the replacement stays strict', async () => {
  const db = setup();
  seedWorkspace(db, workspaceId, { currency: 'USD', members: [owner.uid, 'viewer'], roles: { viewer: 'viewer' }, dimensions: [{ id: 'property', name: 'Property', role: 'attributed', enforceOnPost: true }] });
  const unlabelled = await run(db, { ...input, replacement: { date: '2026-02-01', description: 'Unlabelled replacement', lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }] } } as typeof input);
  assert.equal(unlabelled.ok, false);
  assert.equal(db.entries('transactions').length, 1, 'a strict rejection of the replacement writes nothing');
  assert.equal(db.read('transactions/entry')?.reversalEventId, undefined);
  const result = await run(db, { ...input, replacement: { date: '2026-02-01', description: 'Labelled replacement', lines: [{ accountId: 'expense', amountCents: 100, dimensions: { property: 'p1' } }, { accountId: 'cash', amountCents: -100, dimensions: { property: 'p1' } }] } } as typeof input);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  if (!result.ok) return;
  const data = result.data as { reversal: { id: string }; replacement: { id: string } };
  const reversal = db.read(`transactions/${data.reversal.id}`) as { type: string; lines: Array<{ dimensions?: Record<string, string> }> };
  const replacement = db.read(`transactions/${data.replacement.id}`) as { lines: Array<{ dimensions?: Record<string, string> }> };
  assert.equal(reversal.type, 'reversal');
  assert.deepEqual(reversal.lines.map(l => l.dimensions), [undefined, undefined], 'the reversal mirrors the legacy entries labels');
  assert.deepEqual(replacement.lines.map(l => l.dimensions), [{ property: 'p1' }, { property: 'p1' }]);
});
