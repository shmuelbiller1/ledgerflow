/**
 * OPEN-148 (BL1, GitHub #1329): a bank line is cleared only by a posted entry.
 *
 * Before the fix both match paths (`reconciliations.bankline` and the `reconciliations.reconcile`
 * batch) checked the workspace, the cash leg and its direction, but not whether the entry ever
 * reached the books. A −$50.00 withdrawal matched to a void, draft, deleted or ghost entry with a
 * −$50.00 Checking leg answered 200, and the close checklist then counted the line as done.
 * A client could also set a bank line's status to `reconciled` with no reconciliation.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import {
  completeReconciliationCommand,
  reconcileCommand,
  updateBankLineCommand,
} from '../areas/banking/commands/reconciliations';
import { executeCommand } from '../server/utils/commandExecutor';
import { BankLineUpdateSchema } from '../schemas';
import { fakeRequest, MemoryDb, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';

const WS = 'ws-open148';
const OWNER = 'owner-148';
const BANK = `${WS}_bank`;
const SUPPLIES = `${WS}_supplies`;
const LINE = `${WS}_line`;
// −$50.00 in USD cents
const WITHDRAWAL = -5000;

function seed(db: MemoryDb): void {
  seedWorkspace(db, WS, { name: 'BL1 Co', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' } });
  db.seed(`chartAccounts/${BANK}`, { workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash' });
  db.seed(`chartAccounts/${SUPPLIES}`, { workspaceId: WS, name: 'Supplies', type: 'expense', category: 'Expense' });
  db.seed(`bankLines/${LINE}`, { workspaceId: WS, accountId: BANK, date: '2026-10-20', status: 'pending', amountCents: WITHDRAWAL, currency: 'USD' });
  const entry = (id: string, extra: Record<string, unknown>) => db.seed(`transactions/${id}`, {
    workspaceId: WS, uid: OWNER, date: '2026-10-18', description: id, currency: 'USD', type: 'actual', status: 'completed',
    totalAmountCents: 5000,
    lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: WITHDRAWAL }],
    ...extra,
  });
  entry(`${WS}_posted`, {});
  entry(`${WS}_void`, { status: 'void' });
  entry(`${WS}_draft`, { status: 'draft' });
  entry(`${WS}_deleted`, { status: 'failed', deletedAt: '2026-10-19T00:00:00Z' });
  entry(`${WS}_ghost`, { metadata: { isGhost: true } });
}

const UNPOSTED = ['void', 'draft', 'deleted', 'ghost'].map(kind => `${WS}_${kind}`);

async function invoke(db: MemoryDb, definition: AnyCommandDefinition, input: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  let status = 200;
  let body: unknown;
  const response = {
    status(code: number) { status = code; return this; },
    json(payload: unknown) { body = payload; return this; },
  } as never;
  await executeCommand(fakeRequest({ uid: OWNER, email: `${OWNER}@example.test` } as never, input), response, {
    definition,
    workspaceId: WS,
    input,
    formatResponse: outcome => (outcome.ok
      ? { status: 200, body: { status: 'ok', ...(outcome.data as Record<string, unknown>) } }
      : { status: outcome.status, body: { error: outcome.message } }),
  }, runnerDependencies(db));
  return { status, body: body as Record<string, unknown> };
}

test('single-line match: a void, draft, deleted or ghost entry cannot clear a bank line', async () => {
  const db = new MemoryDb();
  seed(db);
  for (const id of UNPOSTED) {
    const r = await invoke(db, updateBankLineCommand, { workspaceId: WS, id: LINE, data: { status: 'matched', matchedTransactionId: id } });
    assert.equal(r.status, 409, `${id}: ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.error), /Only a posted entry can clear a bank line/);
    assert.equal(db.read(`bankLines/${LINE}`)?.status, 'pending', `${id}: nothing written`);
    assert.equal(db.read(`bankLines/${LINE}`)?.matchedTransactionId, undefined, `${id}: no match stored`);
  }
  // a pending line may still hold an unposted target as a suggestion; matching it is what is refused
  const held = await invoke(db, updateBankLineCommand, { workspaceId: WS, id: LINE, data: { status: 'pending', matchedTransactionId: `${WS}_draft` } });
  assert.equal(held.status, 200, JSON.stringify(held.body));
  const promote = await invoke(db, updateBankLineCommand, { workspaceId: WS, id: LINE, data: { status: 'matched' } });
  assert.equal(promote.status, 409, 'the stored target is checked when the status alone is sent');
  assert.equal(db.read(`bankLines/${LINE}`)?.status, 'pending');

  const ok = await invoke(db, updateBankLineCommand, { workspaceId: WS, id: LINE, data: { status: 'matched', matchedTransactionId: `${WS}_posted` } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(db.read(`bankLines/${LINE}`)?.status, 'matched');
});

test('batch match: an unposted entry is refused, and the same request cannot revive or void it', async () => {
  const db = new MemoryDb();
  seed(db);
  const batch = (operations: unknown[]) => invoke(db, reconcileCommand, { workspaceId: WS, operations });
  for (const id of UNPOSTED) {
    const r = await batch([
      { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: id } },
      { id, type: 'updateTransaction', data: { status: 'reconciled' } },
    ]);
    assert.equal(r.status, 409, `${id}: ${JSON.stringify(r.body)}`);
    assert.equal(db.read(`bankLines/${LINE}`)?.status, 'pending', `${id}: line untouched`);
    assert.notEqual(db.read(`transactions/${id}`)?.status, 'reconciled', `${id}: entry not revived`);
  }
  // voiding the posted entry in the same request as the match is refused too
  const voided = await batch([
    { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: `${WS}_posted` } },
    { id: `${WS}_posted`, type: 'updateTransaction', data: { status: 'void' } },
  ]);
  assert.notEqual(voided.status, 200, JSON.stringify(voided.body));
  assert.equal(db.read(`bankLines/${LINE}`)?.status, 'pending');
  assert.equal(db.read(`transactions/${WS}_posted`)?.status, 'completed');

  const ok = await batch([
    { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: `${WS}_posted` } },
    { id: `${WS}_posted`, type: 'updateTransaction', data: { status: 'reconciled' } },
  ]);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(db.read(`bankLines/${LINE}`)?.status, 'matched');
  assert.equal(db.read(`transactions/${WS}_posted`)?.status, 'reconciled');
});

test('completing a reconciliation refuses a deleted or ghost entry and marks nothing', async () => {
  const db = new MemoryDb();
  seed(db);
  for (const id of [`${WS}_deleted`, `${WS}_ghost`]) {
    const r = await invoke(db, completeReconciliationCommand, {
      workspaceId: WS, accountId: BANK, statementDate: '2026-10-31', statementBalanceCents: WITHDRAWAL, reconciledTransactionIds: [id],
    });
    assert.notEqual(r.status, 200, `${id}: ${JSON.stringify(r.body)}`);
    assert.notEqual(db.read(`transactions/${id}`)?.status, 'reconciled', `${id}: not marked reconciled`);
    assert.equal(db.entries('reconciliations').length, 0, `${id}: no reconciliation record`);
  }
});

test("a client cannot set a bank line's status to reconciled", () => {
  assert.equal(BankLineUpdateSchema.safeParse({ status: 'reconciled' }).success, false);
  for (const status of ['matched', 'unmatched', 'excluded', 'pending', 'ignored']) {
    assert.equal(BankLineUpdateSchema.safeParse({ status }).success, true, status);
  }
});

test("the refusal never reveals another workspace's entry (audit on #1395)", async () => {
  const db = new MemoryDb();
  seed(db);
  const OTHER = 'ws-open148-other';
  db.seed(`workspaces/${OTHER}`, { uid: 'someone-else', name: 'Other', currency: 'USD', members: ['someone-else'] });
  db.seed(`transactions/${OTHER}_entry`, {
    workspaceId: OTHER, uid: 'someone-else', date: '2026-10-18', description: 'theirs', currency: 'USD', type: 'actual', status: 'void',
    lines: [{ accountId: 'x', amountCents: 5000 }, { accountId: 'y', amountCents: -5000 }],
  });
  // the bank line first: its check runs before the create is refused as already existing
  const r = await invoke(db, reconcileCommand, { workspaceId: WS, operations: [
    { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: `${OTHER}_entry` } },
    { id: `${OTHER}_entry`, type: 'createTransaction', data: { date: '2026-10-18', description: 'mine', currency: 'USD', lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: WITHDRAWAL }] } },
  ] });
  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.doesNotMatch(String(r.body.error), /void|draft|posted entry/i, 'the answer does not depend on the other workspace\'s entry status');
  assert.equal(db.read(`transactions/${OTHER}_entry`)?.description, 'theirs', 'their entry untouched');
  assert.equal(db.read(`bankLines/${LINE}`)?.status, 'pending');
});
