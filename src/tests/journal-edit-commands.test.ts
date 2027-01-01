import test from 'node:test';
import assert from 'node:assert/strict';
import { journalDeleteCommand, journalEditCommand, withDottedMetadata } from '../server/commands/journalEdit';
import { journalCreateCommand } from '../server/commands/ledger';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { isPostable } from '../lib/txFilters';
import type { Transaction } from '../types';
import { runRegisteredCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import type { AnyCommandDefinition } from '../server/commands/types';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId, type TestCounters } from './helpers/commandTestUtils';

function setup(status = 'completed') {
  const db = new MemoryDb(); seedWorkspace(db, workspaceId);
  for (const id of ['cash', 'expense']) db.seed(`chartAccounts/${id}`, { id, workspaceId, name: id, type: id === 'cash' ? 'asset' : 'expense' });
  db.seed('transactions/entry', { id: 'entry', workspaceId, uid: owner.uid, date: '2026-01-05', description: 'Supplies', currency: 'USD', exchangeRate: 1, status, type: 'actual', totalAmountCents: 100, updatedAt: '2026-01-01T00:00:00Z', lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }] });
  return db;
}
const counters = (): TestCounters => ({ runs: 0, previews: 0, audits: 0, afterCommit: 0 });
const run = (db: MemoryDb, command: AnyCommandDefinition, input: unknown, key?: string, c = counters()) => runRegisteredCommand(fakeRequest(owner, input, key), { definition: withLegacyInputIdempotencyHash(command), workspaceId, input }, runnerDependencies(db, c));

test('partial edit writes and audits once on retry, while rejecting stale versions', async () => {
  const db = setup(); const c = counters();
  const input = { id: 'entry', partialUpdate: { notes: 'checked' }, expectedUpdatedAt: '2026-01-01T00:00:00Z' };
  const first = await run(db, journalEditCommand, input, 'edit-1', c);
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  assert.equal(db.read('transactions/entry')?.notes, 'checked'); assert.equal(c.audits, 1);
  const replay = await run(db, journalEditCommand, input, 'edit-1', c);
  assert.equal(replay.ok && replay.replayed, true); assert.equal(c.audits, 1);
  const stale = await run(db, journalEditCommand, { ...input, ifMatch: true });
  assert.equal(stale.ok, false); if (!stale.ok) { assert.equal(stale.status, 412); assert.equal(stale.message, 'version_conflict'); assert.ok((stale.error as { currentTransaction?: unknown }).currentTransaction); }
});

test('partial edit keeps financial guards for documents and posted entries', async () => {
  const db = setup(); db.seed('transactions/entry', { ...db.read('transactions/entry')!, metadata: { invoiceId: 'invoice-1' } });
  const flag = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { isFlagged: true } }); assert.equal(flag.ok, true);
  const doc = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { status: 'void' } }); assert.equal(doc.ok, false); if (!doc.ok) assert.equal(doc.status, 409);
  const fields = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { lines: [] } }); assert.equal(fields.ok, false);
  assert.equal(db.read('transactions/entry')?.status, 'completed');
});

test('full edits are validated and recheck the entry, workspace and period at commit', async () => {
  const db = setup(); const transaction = { ...db.read('transactions/entry')!, description: 'Corrected' };
  const first = await run(db, journalEditCommand, { id: 'entry', transaction });
  assert.equal(first.ok, true, !first.ok ? String(first.error || first.message) : ''); assert.equal(db.read('transactions/entry')?.description, 'Corrected');
  db.beforeTransaction = () => { db.beforeTransaction = undefined; seedWorkspace(db, workspaceId, { lockDate: '2026-02-01' }); };
  const closed = await run(db, journalEditCommand, { id: 'entry', transaction: { ...transaction, description: 'late' } });
  assert.equal(closed.ok, false); assert.equal(db.read('transactions/entry')?.description, 'Corrected');
});

test('delete only removes a draft, keeps a deletion audit and replays safely', async () => {
  const db = setup('draft'); const c = counters();
  const first = await run(db, journalDeleteCommand, { id: 'entry' }, 'delete-1', c);
  assert.equal(first.ok, true); assert.equal(db.read('transactions/entry'), undefined); assert.equal(c.audits, 1);
  const replay = await run(db, journalDeleteCommand, { id: 'entry' }, 'delete-1', c);
  assert.equal(replay.ok && replay.replayed, true); assert.equal(c.audits, 1);
  const posted = setup(); const refused = await run(posted, journalDeleteCommand, { id: 'entry' });
  assert.equal(refused.ok, false); if (!refused.ok) assert.equal(refused.status, 403); assert.ok(posted.read('transactions/entry'));
});


test('a full edit of a posted entry cannot rewrite its ledger lines or figures in place', async () => {
  const db = setup();
  const row = db.read('transactions/entry')!;
  const rewritten = await run(db, journalEditCommand, {
    id: 'entry',
    transaction: { ...row, lines: [{ accountId: 'expense', amountCents: 250 }, { accountId: 'cash', amountCents: -250 }], totalAmountCents: 250 },
  });
  assert.equal(rewritten.ok, false);
  if (!rewritten.ok) assert.equal(rewritten.status, 409);
  assert.equal((db.read('transactions/entry')!.lines as Array<{ amountCents: number }>)[0].amountCents, 100);
});

test('a draft entry still accepts a full financial rewrite', async () => {
  const db = setup('draft');
  const row = db.read('transactions/entry')!;
  const changed = await run(db, journalEditCommand, {
    id: 'entry',
    transaction: { ...row, lines: [{ accountId: 'expense', amountCents: 250 }, { accountId: 'cash', amountCents: -250 }], totalAmountCents: 250 },
  });
  assert.equal(changed.ok, true, !changed.ok ? changed.message : '');
  assert.equal((db.read('transactions/entry')!.lines as Array<{ amountCents: number }>)[0].amountCents, 250);
});

test('server-owned metadata markers are stripped on create and edit, and kept when already stored', async () => {
  const db = setup('draft');
  const row = db.read('transactions/entry')!;
  const created = await run(db, journalCreateCommand, {
    transaction: {
      id: 'created_ghost', workspaceId, date: '2026-01-05', description: 'Ordinary', currency: 'USD',
      status: 'draft', type: 'actual', totalAmountCents: 100,
      lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }],
      metadata: { memo: 'keep', isGhost: true, isYearEndClose: true },
    },
  });
  assert.equal(created.ok, true, !created.ok ? created.message : '');
  const storedCreated = db.read('transactions/created_ghost')!.metadata as Record<string, unknown>;
  assert.equal(storedCreated.memo, 'keep');
  assert.equal(storedCreated.isGhost, undefined);
  assert.equal(storedCreated.isYearEndClose, undefined);

  const full = await run(db, journalEditCommand, {
    id: 'entry', transaction: { ...row, metadata: { ...(row.metadata as Record<string, unknown> || {}), isGhost: true, isYearEndClose: true } },
  });
  assert.equal(full.ok, true, !full.ok ? full.message : '');
  const storedFull = db.read('transactions/entry')!.metadata as Record<string, unknown>;
  assert.equal(storedFull.isGhost, undefined);
  assert.equal(storedFull.isYearEndClose, undefined);

  const partial = await run(db, journalEditCommand, {
    id: 'entry', partialUpdate: { metadata: { memo: 'x', isGhost: true, isYearEndClose: true }, 'metadata.isGhost': false },
  });
  assert.equal(partial.ok, true, !partial.ok ? partial.message : '');
  const storedPartial = db.read('transactions/entry')!.metadata as Record<string, unknown>;
  assert.equal(storedPartial.memo, 'x');
  assert.equal(storedPartial.isGhost, undefined);
  assert.equal(storedPartial.isYearEndClose, undefined);

  const hidden = db.read('transactions/entry')!;
  db.seed('transactions/entry', { ...hidden, status: 'draft', metadata: { memo: 'm', isGhost: true, isYearEndClose: true } });
  const edited = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { description: 'Changed', metadata: { memo: 'n', isGhost: false, isYearEndClose: false } } });
  assert.equal(edited.ok, true, !edited.ok ? edited.message : '');
  const preserved = db.read('transactions/entry')!.metadata as Record<string, unknown>;
  assert.equal(preserved.memo, 'n');
  assert.equal(preserved.isGhost, true, 'stored marker is preserved against a clear attempt');
  assert.equal(preserved.isYearEndClose, true);
});

test('a full edit cannot use an account removed or moved after preparation', async () => {
  const db = setup(); const transaction = { ...db.read('transactions/entry')!, description: 'Correction' };
  db.beforeTransaction = () => { db.beforeTransaction = undefined; db.seed('chartAccounts/cash', { id: 'cash', workspaceId: 'another-workspace', name: 'Cash' }); };
  const outcome = await run(db, journalEditCommand, { id: 'entry', transaction });
  assert.equal(outcome.ok, false); assert.equal(db.read('transactions/entry')?.description, 'Supplies');
});


test('a stale version cannot expose an entry from a different workspace', async () => {
  const db = setup(); db.seed('transactions/entry', { ...db.read('transactions/entry')!, workspaceId: 'private-workspace', payee: 'sensitive' });
  const refused = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { notes: 'x' }, expectedUpdatedAt: 'stale' });
  assert.equal(refused.ok, false);
  if (!refused.ok) { assert.equal(refused.status, 403); assert.equal((refused.error as { currentTransaction?: unknown } | undefined)?.currentTransaction, undefined); }
});


test('a non-admin cannot certify an entry through a partial edit', async () => {
  const db = setup(); const result = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { status: 'certified' } });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.status, 409);
  assert.equal(db.read('transactions/entry')?.status, 'completed');
});

test('consolidationOnly is server-owned, while actual elimination journals keep their stored marker', async () => {
  const db = setup();
  const created = await run(db, journalCreateCommand, { transaction: {
    id: 'created', workspaceId, date: '2026-01-05', description: 'Created', currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual',
    metadata: { consolidationOnly: true, note: 'kept' }, lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }],
  } });
  assert.equal(created.ok, true, !created.ok ? created.message : '');
  const createdEntry = db.read('transactions/created') as { metadata?: Record<string, unknown> } | undefined;
  assert.equal(createdEntry?.metadata?.consolidationOnly, undefined, 'create drops the client marker');
  assert.equal(createdEntry?.metadata?.note, 'kept');
  assert.equal(isPostable(createdEntry as unknown as Transaction), true);

  const partial = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { metadata: { consolidationOnly: true } } });
  assert.equal(partial.ok, true, !partial.ok ? partial.message : '');
  assert.equal((db.read('transactions/entry') as { metadata?: Record<string, unknown> }).metadata?.consolidationOnly, undefined);
  const dotted = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { 'metadata.consolidationOnly': true } });
  assert.equal(dotted.ok, true, !dotted.ok ? dotted.message : '');
  assert.equal((db.read('transactions/entry') as { metadata?: Record<string, unknown> }).metadata?.consolidationOnly, undefined);

  const current = db.read('transactions/entry')!;
  const full = await run(db, journalEditCommand, { id: 'entry', transaction: { ...current, metadata: { consolidationOnly: true, note: 'full' } } });
  assert.equal(full.ok, true, !full.ok ? full.message : '');
  const fullEntry = db.read('transactions/entry') as { metadata?: Record<string, unknown> };
  assert.equal(fullEntry.metadata?.consolidationOnly, undefined, 'full edit drops the client marker');
  assert.equal(fullEntry.metadata?.note, 'full');
  assert.equal(isPostable(fullEntry as unknown as Transaction), true);

  const elimination = { ...db.read('transactions/entry')!, id: 'elimination', metadata: { consolidationOnly: true, isElimination: true, note: 'orig' } };
  db.seed('transactions/elimination', elimination);
  const eliminationPartial = await run(db, journalEditCommand, { id: 'elimination', partialUpdate: { metadata: { note: 'edited' } } });
  assert.equal(eliminationPartial.ok, true, !eliminationPartial.ok ? eliminationPartial.message : '');
  let eliminationEntry = db.read('transactions/elimination') as { metadata?: Record<string, unknown> };
  assert.equal(eliminationEntry.metadata?.consolidationOnly, true, 'partial edit keeps the elimination marker');
  assert.equal(eliminationEntry.metadata?.note, 'edited');
  assert.equal(isPostable(eliminationEntry as unknown as Transaction), false);

  const clearAttempt = await run(db, journalEditCommand, { id: 'elimination', partialUpdate: { metadata: { consolidationOnly: false, note: 'edited2' } } });
  assert.equal(clearAttempt.ok, true, !clearAttempt.ok ? clearAttempt.message : '');
  eliminationEntry = db.read('transactions/elimination') as { metadata?: Record<string, unknown> };
  assert.equal(eliminationEntry.metadata?.consolidationOnly, true, 'partial edit cannot clear the elimination marker');
  for (const metadata of ['not-an-object', [] as unknown[]]) {
    const invalidShape = await run(db, journalEditCommand, { id: 'elimination', partialUpdate: { metadata } });
    assert.equal(invalidShape.ok, true, !invalidShape.ok ? invalidShape.message : '');
    eliminationEntry = db.read('transactions/elimination') as { metadata?: Record<string, unknown> };
    assert.equal(eliminationEntry.metadata?.consolidationOnly, true, `non-object metadata cannot erase the elimination marker: ${JSON.stringify(metadata)}`);
    assert.equal(isPostable(eliminationEntry as unknown as Transaction), false);
  }

  const eliminationRow = db.read('transactions/elimination')!;
  const eliminationFull = await run(db, journalEditCommand, { id: 'elimination', transaction: { ...eliminationRow, metadata: { note: 'full-edit' } } });
  assert.equal(eliminationFull.ok, true, !eliminationFull.ok ? eliminationFull.message : '');
  eliminationEntry = db.read('transactions/elimination') as { metadata?: Record<string, unknown> };
  assert.equal(eliminationEntry.metadata?.consolidationOnly, true, 'full edit keeps the elimination marker');
  assert.equal(eliminationEntry.metadata?.note, 'full-edit');

  const reversed = await run(db, journalReverseCommand, {
    id: 'entry', reversalDate: '2026-02-01', reason: 'correction',
    replacement: {
      date: '2026-02-01', description: 'Fixed', currency: 'USD', status: 'completed', type: 'actual',
      metadata: { consolidationOnly: true, memo: 'keep' }, lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }],
    },
  });
  assert.equal(reversed.ok, true, !reversed.ok ? reversed.message : '');
  if (reversed.ok) {
    const replacementId = (reversed.data as { replacement?: { id: string } }).replacement?.id;
    const replacement = db.read(`transactions/${replacementId}`) as { metadata?: Record<string, unknown> } | undefined;
    assert.equal(replacement?.metadata?.consolidationOnly, undefined, 'a hand-made replacement cannot set the marker');
    assert.equal(replacement?.metadata?.memo, 'keep');
  }
});

test('partial edit enforces strict dimensions when a draft becomes postable', async () => {
  const db = setup('draft');
  seedWorkspace(db, workspaceId, { dimensions: [{ id: 'property', name: 'Property', role: 'attributed', enforceOnPost: true }] });
  const refused = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { status: 'completed' } });
  assert.equal(refused.ok, false);
  if (!refused.ok) { assert.equal(refused.status, 400); assert.match(refused.message, /strict Property dimension policy/); }
  assert.equal(db.read('transactions/entry')?.status, 'draft');

  const row = db.read('transactions/entry')!;
  db.seed('transactions/entry', { ...row, lines: [
    { accountId: 'expense', amountCents: 100, dimensions: { property: 'p1' } },
    { accountId: 'cash', amountCents: -100, dimensions: { property: 'p1' } },
  ] });
  const posted = await run(db, journalEditCommand, { id: 'entry', partialUpdate: { status: 'completed' } });
  assert.equal(posted.ok, true, !posted.ok ? posted.message : '');
  assert.equal(db.read('transactions/entry')?.status, 'completed');
});

test('withDottedMetadata refuses prototype keys but folds ordinary ones (APP-03)', () => {
  const merged = withDottedMetadata(
    { metadata: { a: 1 } },
    {
      'metadata.__proto__.polluted': 'yes',
      'metadata.constructor.prototype.polluted': 'yes',
      'metadata.deep.value': 2,
    },
  );
  const metadata = merged.metadata as Record<string, unknown>;
  assert.deepEqual(metadata, { a: 1, deep: { value: 2 } }, 'rejected paths (__proto__, constructor.prototype) leave no trace');
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype untouched');
});

test('a dotted-metadata correction cannot pollute prototypes (APP-03)', async () => {
  const db = setup();
  const res = await run(db, journalEditCommand, {
    id: 'entry',
    partialUpdate: {
      'metadata.__proto__.polluted': 'yes',
      'metadata.constructor.prototype.polluted': 'yes',
      metadata: { note: 'kept' },
    },
  });
  assert.equal(res.ok, true, !res.ok ? res.message : '');
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype untouched');
  const entry = db.read('transactions/entry') as { metadata?: Record<string, unknown> } | undefined;
  assert.equal(entry?.metadata?.note, 'kept');
  assert.ok(!JSON.stringify(entry).includes('polluted'), 'nothing polluted was written');
});
