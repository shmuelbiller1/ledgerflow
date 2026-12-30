/** #912: a document can only be linked to a posted entry of the same books, and only an owner or
 * accountant may link or move accounting evidence. Plain uploaded attachments with tags keep working. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import type { RequestUser } from '../server/auth/requestUser';
import { executeCommand } from '../server/utils/commandExecutor';
import { documentSaveCommand } from '../server/commands/attachments';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';

const ws = 'ws-912';
const book: RequestUser = { uid: 'book-1', email: 'book@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
const accountant: RequestUser = { uid: 'acct-1', email: 'acct@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
const viewer: RequestUser = { uid: 'view-1', email: 'view@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };

function seeded() {
  const db = new MemoryDb();
  db.seed(`workspaces/${ws}`, {
    uid: owner.uid,
    members: [owner.uid, book.uid, accountant.uid, viewer.uid],
    roles: { [book.uid]: 'bookkeeper', [accountant.uid]: 'accountant', [viewer.uid]: 'viewer' },
    currency: 'USD',
  });
  for (const id of ['bill-1', 'bill-2', 'bill-3']) db.seed(`bills/${id}`, { id, workspaceId: ws, status: 'draft' });
  db.seed('transactions/tx-ours', { id: 'tx-ours', workspaceId: ws, description: 'Fuel', status: 'completed' });
  db.seed('transactions/tx-other', { id: 'tx-other', workspaceId: ws, description: 'Hotel', status: 'completed' });
  db.seed('transactions/tx-theirs', { id: 'tx-theirs', workspaceId: 'ws-other', description: 'Elsewhere', status: 'completed' });
  db.seed('documents/receipt-owner', { workspaceId: ws, uid: owner.uid, name: 'fuel.jpg', linkedTransactionId: 'tx-ours' });
  db.seed('documents/receipt-book', { workspaceId: ws, uid: book.uid, name: 'lunch.jpg' });
  db.seed('documents/receipt-accountant', { workspaceId: ws, uid: accountant.uid, name: 'train.jpg' });
  return db;
}
const run = (db: MemoryDb, input: Record<string, unknown>, user: RequestUser) => {
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const req = fakeRequest(user, { workspaceId: ws, input }) as Request;
  return executeCommand(req, captureResponse().response, { definition: documentSaveCommand, workspaceId: ws, input }, runnerDependencies(db, counters));
};

test('a link to an entry that does not exist, belongs to other books, or is not posted is refused', async () => {
  const db = seeded();
  for (const [id, extra] of [
    ['tx-draft', { status: 'draft' }],
    ['tx-failed', { status: 'failed' }],
    ['tx-void', { status: 'void' }],
    ['tx-reversed', { status: 'completed', reversalEventId: 'undo-1' }],
  ] as const) {
    db.seed(`transactions/${id}`, { id, workspaceId: ws, description: id, ...extra });
  }
  for (const target of ['tx-missing', 'tx-theirs', 'tx-draft', 'tx-failed', 'tx-void', 'tx-reversed']) {
    const outcome = await run(db, { id: 'receipt-book', linkedTransactionId: target }, owner);
    assert.equal(outcome.ok, false, target);
    if (!outcome.ok) assert.equal(outcome.code, 'LINK_TARGET_NOT_FOUND');
  }
  assert.equal(db.read('documents/receipt-book')?.linkedTransactionId, undefined);
  assert.equal(db.read('transactions/tx-ours')?.description, 'Fuel', 'refused links do not touch the ledger');
});

test('only an owner or accountant links or moves evidence; a bookkeeper cannot link even their own file', async () => {
  const db = seeded();
  const bookOwn = await run(db, { id: 'receipt-book', linkedTransactionId: 'tx-ours' }, book);
  assert.equal(bookOwn.ok, false);
  if (!bookOwn.ok) assert.equal(bookOwn.code, 'ROLE_REQUIRED');
  const bookMove = await run(db, { id: 'receipt-owner', linkedTransactionId: 'tx-other' }, book);
  assert.equal(bookMove.ok, false);
  if (!bookMove.ok) assert.equal(bookMove.code, 'ROLE_REQUIRED');
  const viewerLink = await run(db, { id: 'receipt-accountant', linkedTransactionId: 'tx-ours' }, viewer);
  assert.equal(viewerLink.ok, false);
  if (!viewerLink.ok) assert.equal(viewerLink.code, 'ROLE_REQUIRED');

  assert.equal((await run(db, { id: 'receipt-accountant', linkedTransactionId: 'tx-ours' }, accountant)).ok, true, 'the accountant may link');
  assert.equal((await run(db, { id: 'receipt-owner', linkedTransactionId: 'tx-other' }, owner)).ok, true, 'the owner may move the link');
  assert.deepEqual(
    [db.read('documents/receipt-book')?.linkedTransactionId, db.read('documents/receipt-accountant')?.linkedTransactionId, db.read('documents/receipt-owner')?.linkedTransactionId],
    [undefined, 'tx-ours', 'tx-other'],
  );
});

test('plain uploaded attachment tags and record links still work for a bookkeeper without touching evidence', async () => {
  const db = seeded();
  const created = await run(db, {
    name: 'receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=',
    mimeType: 'application/pdf', tags: ['Receipt', 'Tax'], linkedCollection: 'bills', linkedId: 'bill-1',
  }, book);
  assert.equal(created.ok, true, created.ok ? '' : created.message);
  const rows = db.entries('documents');
  const saved = rows.find(row => row.id !== 'receipt-owner' && row.id !== 'receipt-book' && row.id !== 'receipt-accountant');
  assert.deepEqual(saved?.data.tags, ['Receipt', 'Tax']);
  assert.equal(saved?.data.linkedTransactionId, undefined);
  const attached = await run(db, { id: 'receipt-book', linkedCollection: 'bills', linkedId: 'bill-3', linkedLabel: 'Bill 3' }, book);
  assert.equal(attached.ok, true, 'a bookkeeper may attach an unlinked file to a record');
  assert.equal(db.read('documents/receipt-book')?.linkedTransactionId, undefined);
});

test('a bookkeeper cannot move the owner\'s record link or swap its file, but may attach an unlinked one', async () => {
  const db = seeded();
  db.seed('documents/receipt-owner-billed', { workspaceId: ws, uid: owner.uid, name: 'invoice.pdf', linkedCollection: 'bills', linkedId: 'bill-1', fileUrl: 'data:a' });
  db.seed('documents/vault-owner', { workspaceId: ws, uid: owner.uid, name: 'scan.pdf', fileUrl: 'data:b' });
  const moved = await run(db, { id: 'receipt-owner-billed', linkedCollection: 'bills', linkedId: 'bill-2' }, book);
  assert.equal(moved.ok, false);
  const swapped = await run(db, { id: 'receipt-owner-billed', fileUrl: 'data:evil' }, book);
  assert.equal(swapped.ok, false);
  assert.deepEqual([db.read('documents/receipt-owner-billed')?.linkedId, db.read('documents/receipt-owner-billed')?.fileUrl], ['bill-1', 'data:a']);
  const attached = await run(db, { id: 'vault-owner', linkedCollection: 'bills', linkedId: 'bill-3', linkedLabel: 'Bill 3' }, book);
  assert.equal(attached.ok, true, 'attaching an unlinked vault file is still allowed');
});
