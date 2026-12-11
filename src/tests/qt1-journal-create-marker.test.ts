/**
 * QT1 (#1337, PR-017): `journal.create` is one of the gated paths the API transaction quota meters, so the
 * entry it saves must carry the server's marker — the quota counts the marker, and nothing else names the
 * entry as one of the quota's own. The marker is written by the command, never taken from the client.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { journalCreateCommand } from '../server/commands/ledger';
import { journalEditCommand } from '../server/commands/journalEdit';
import { runRegisteredCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { isManualJournal, MANUAL_JOURNAL_ENTRY_CLASS, MANUAL_JOURNAL_METADATA_KEY } from '../server/journalEntryClass';

function setup() {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  for (const id of ['cash', 'expense']) db.seed(`chartAccounts/${id}`, { id, workspaceId, name: id, type: id === 'cash' ? 'asset' : 'expense' });
  return db;
}

const journal = (id: string, extra: Record<string, unknown> = {}) => ({
  transaction: {
    id, workspaceId, date: '2026-01-05', description: 'Supplies', currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual',
    lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }], ...extra,
  },
});

const run = (db: MemoryDb, input: unknown, key?: string) =>
  runRegisteredCommand(fakeRequest(owner, input, key), { definition: withLegacyInputIdempotencyHash(journalCreateCommand), workspaceId, input }, runnerDependencies(db));

test('QT1: journal.create stamps the manual-journal marker the API quota counts', async () => {
  const db = setup();
  const first = await run(db, journal('entry-1'));
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  const saved = db.read('transactions/entry-1') as { metadata?: Record<string, unknown>; createdAt?: string } | undefined;
  assert.equal(saved?.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS);
  assert.equal(isManualJournal(saved), true);
  assert.ok(saved?.createdAt, 'the entry the quota windows on carries its createdAt');
});

test('QT1: the marker is the server\'s, so a client cannot opt an entry out of the quota', async () => {
  const db = setup();
  const sent = journal('entry-2', { metadata: { [MANUAL_JOURNAL_METADATA_KEY]: 'automation', note: 'kept' } });
  const result = await run(db, sent);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  const saved = db.read('transactions/entry-2') as { metadata?: Record<string, unknown> } | undefined;
  assert.equal(saved?.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS, 'the server overwrites the class');
  assert.equal(saved?.metadata?.note, 'kept', 'the client\'s other metadata is kept');
});

test('QT1: document postings cannot be created here, so they never enter the quota\'s count', async () => {
  const db = setup();
  const refused = await run(db, journal('entry-3', { metadata: { invoiceId: 'inv-1' } }));
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.status, 400);
  assert.equal(db.read('transactions/entry-3'), undefined);
});

test('QT1: an edit cannot un-mark a saved manual journal, so it cannot escape the quota', async () => {
  const db = setup();
  const created = await run(db, journal('entry-4'));
  assert.equal(created.ok, true, !created.ok ? created.message : '');
  // A partial edit that rewrites metadata without the marker, and a full rewrite that omits it.
  const partial = await runRegisteredCommand(
    fakeRequest(owner, { id: 'entry-4', partialUpdate: { metadata: { note: 'edited' } } }),
    { definition: withLegacyInputIdempotencyHash(journalEditCommand), workspaceId, input: { id: 'entry-4', partialUpdate: { metadata: { note: 'edited' } } } },
    runnerDependencies(db));
  assert.equal(partial.ok, true, !partial.ok ? partial.message : '');
  const afterPartial = db.read('transactions/entry-4') as { metadata?: Record<string, unknown> } | undefined;
  assert.equal(afterPartial?.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS, 'the partial edit keeps the marker');
  assert.equal(afterPartial?.metadata?.note, 'edited', 'the client\'s own metadata still lands');

  const full = await runRegisteredCommand(
    fakeRequest(owner, { id: 'entry-4', transaction: journal('entry-4').transaction }),
    { definition: withLegacyInputIdempotencyHash(journalEditCommand), workspaceId, input: { id: 'entry-4', transaction: journal('entry-4').transaction } },
    runnerDependencies(db));
  assert.equal(full.ok, true, !full.ok ? full.message : '');
  const afterFull = db.read('transactions/entry-4') as { metadata?: Record<string, unknown> } | undefined;
  assert.equal(afterFull?.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS, 'a full rewrite keeps the marker too');
});
