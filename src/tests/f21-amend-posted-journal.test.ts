/**
 * F-21: Amend a posted journal entry.
 * Planted fictional books: Cedar Porch Studio, a small design studio; all names and amounts are invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { journalAmendCommand } from '../areas/accounting/server/journalAmend';
import { runRegisteredCommand, previewCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId, type TestCounters } from './helpers/commandTestUtils';
import { computeProfitAndLoss, computeTrialBalance } from '../server/reports/computeReports';
import { profitAndLoss } from '../areas/reports/domain/profitAndLoss';
import { isPostable } from '../lib/txFilters';
import type { ChartAccount, Transaction } from '../types';

process.env.SYSTEM_SALT ||= 'f21-amend-test-salt-0123456789abcdef';

const accounts: ChartAccount[] = [
  { id: 'studio-cash', workspaceId, name: 'Studio Checking', type: 'asset', category: 'Cash', code: '1010' },
  { id: 'studio-supplies', workspaceId, name: 'Studio Supplies', type: 'expense', category: 'Expenses', code: '5100' },
  { id: 'studio-rent', workspaceId, name: 'Studio Rent', type: 'expense', category: 'Expenses', code: '5200' },
  { id: 'studio-sales', workspaceId, name: 'Design Income', type: 'income', category: 'Revenue', code: '4000' },
] as ChartAccount[];

function setup(status = 'completed') {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD', members: [owner.uid, 'viewer'], roles: { viewer: 'viewer' }, name: 'Cedar Porch Studio' });
  for (const account of accounts) db.seed(`chartAccounts/${account.id}`, { ...account });
  db.seed('transactions/porch-1', {
    id: 'porch-1', workspaceId, uid: owner.uid, date: '2026-01-05', description: 'Paper and ink',
    currency: 'USD', exchangeRate: 1, status, type: 'journal', totalAmountCents: 10000,
    lines: [{ accountId: 'studio-supplies', accountName: 'Studio Supplies', amountCents: 10000 }, { accountId: 'studio-cash', accountName: 'Studio Checking', amountCents: -10000 }],
  });
  return db;
}
const counters = (): TestCounters => ({ runs: 0, previews: 0, audits: 0, afterCommit: 0 });
const run = (db: MemoryDb, input: Record<string, unknown>, c = counters()) =>
  runRegisteredCommand(fakeRequest(owner, input), { definition: journalAmendCommand, workspaceId, input }, runnerDependencies(db, c));
const post = (lines = [{ accountId: 'studio-supplies', amountCents: 12000 }, { accountId: 'studio-cash', amountCents: -12000 }]) => ({
  id: 'porch-1', reason: 'Supply receipt was 120 not 100', date: '2026-01-09', description: 'Paper and ink, corrected',
  lines,
});

test('F-21: a correct amendment posts both the reversal and the corrected copy with linked ids and audit', async () => {
  const db = setup();
  const c = counters();
  const preview = await previewCommand(fakeRequest(owner, post()), { definition: journalAmendCommand, workspaceId, input: post() }, runnerDependencies(db));
  assert.equal(preview.ok, true, !preview.ok ? preview.message : '');
  if (preview.ok) {
    assert.match(preview.preview.lines.join('\n'), /Old total: \$100\.00/);
    assert.match(preview.preview.lines.join('\n'), /New total: \$120\.00/);
    assert.match(preview.preview.lines.join('\n'), /Studio Supplies: \+\$20\.00/);
  }
  assert.equal(db.entries('transactions').length, 1, 'preview writes nothing');

  const result = await run(db, post(), c);
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  if (!result.ok) return;
  const data = result.data as { originalId: string; reversal: Transaction; correction: Transaction; reason: string };
  assert.equal(data.originalId, 'porch-1');
  assert.equal(c.audits, 1);
  assert.equal(db.entries('transactions').length, 3);
  const original = db.read('transactions/porch-1') as unknown as Transaction;
  const reversal = db.read(`transactions/${data.reversal.id}`) as unknown as Transaction;
  const correction = db.read(`transactions/${data.correction.id}`) as unknown as Transaction;
  assert.equal(original.reversalEventId, reversal.id, 'original points to its reversal');
  assert.equal(reversal.type, 'reversal');
  assert.equal(reversal.metadata?.isReversal, true);
  assert.equal(reversal.metadata?.reversesTxId, 'porch-1');
  assert.equal(reversal.metadata?.isAmendment, true);
  assert.equal(reversal.metadata?.amendmentCorrectedId, correction.id);
  assert.equal(reversal.metadata?.amendmentReason, 'Supply receipt was 120 not 100');
  assert.equal(reversal.metadata?.amendedBy, owner.uid);
  assert.equal(reversal.date, '2026-01-05');
  assert.deepEqual(reversal.lines.map(l => l.amountCents), [-10000, 10000]);
  assert.equal(correction.date, '2026-01-09');
  assert.equal(correction.description, 'Paper and ink, corrected');
  assert.deepEqual(correction.lines.map(l => l.amountCents), [12000, -12000]);
  assert.equal(correction.metadata?.isCorrection, true);
  assert.equal(correction.metadata?.isAmendment, true);
  assert.equal(correction.metadata?.correctsTxId, 'porch-1');
  assert.equal(correction.metadata?.amendmentReversalId, reversal.id);
  assert.equal(correction.metadata?.amendmentReason, 'Supply receipt was 120 not 100');
  assert.equal(correction.metadata?.amendedBy, owner.uid);
  assert.ok(correction.metadata?.amendedAt);
  assert.notEqual(reversal.id, correction.id);
  assert.equal(isPostable(reversal), true);
  assert.equal(isPostable(correction), true);
});

test('F-21: amendment in a locked period is refused and names the blocker and next step', async () => {
  const db = setup();
  seedWorkspace(db, workspaceId, { lockDate: '2026-01-31', members: [owner.uid], name: 'Cedar Porch Studio' });
  const result = await run(db, post());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 409);
    assert.match(result.message, /locked period/i);
    assert.match(result.message, /Reopen that period|open period/i);
  }
  assert.equal(db.entries('transactions').length, 1);
  assert.equal((db.read('transactions/porch-1') as unknown as Transaction).reversalEventId, undefined);

  const open = setup();
  const correctedLocked = await run(open, { ...post(), date: '2026-01-20' });
  assert.equal(correctedLocked.ok, true, 'sanity: open period correction works');
  const second = setup();
  seedWorkspace(second, workspaceId, { lockDate: '2026-01-31', members: [owner.uid], name: 'Cedar Porch Studio' });
  second.seed('transactions/porch-1', { ...(second.read('transactions/porch-1') as object), date: '2026-02-10' });
  const lockedCorrection = await run(second, { ...post(), date: '2026-01-20' });
  assert.equal(lockedCorrection.ok, false);
  if (!lockedCorrection.ok) {
    assert.match(lockedCorrection.message, /corrected entry date.*locked period/i);
    assert.match(lockedCorrection.message, /open period/i);
  }
  assert.equal(second.entries('transactions').length, 1);
});

test('F-21: amending an amendment is refused and names why', async () => {
  const db = setup();
  const first = await run(db, post());
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const correctionId = (first.data as { correction: Transaction }).correction.id;
  const second = await run(db, { ...post(), id: correctionId, date: '2026-01-12', lines: [{ accountId: 'studio-supplies', amountCents: 12500 }, { accountId: 'studio-cash', amountCents: -12500 }] });
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.match(second.message, /itself an amendment/i);
    assert.match(second.message, /not allowed/i);
  }
  assert.equal(db.entries('transactions').length, 3);
});

test('F-21: an already amended entry is refused and names the latest corrected entry', async () => {
  const db = setup();
  const first = await run(db, post());
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const correctionId = (first.data as { correction: Transaction }).correction.id;
  const again = await run(db, { ...post(), date: '2026-01-12' });
  assert.equal(again.ok, false);
  if (!again.ok) {
    assert.equal(again.status, 409);
    assert.match(again.message, /already amended/i);
    assert.ok(again.message.includes(correctionId), `refusal names the latest corrected entry: ${again.message}`);
    assert.match(again.message, new RegExp(`amend entry ${correctionId} instead`, 'i'));
  }
  assert.equal(db.entries('transactions').length, 3);
});

test('F-21: an unbalanced corrected entry is refused without posting either entry', async () => {
  const db = setup();
  const result = await run(db, post([{ accountId: 'studio-supplies', amountCents: 12000 }, { accountId: 'studio-cash', amountCents: -11900 }]));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 400);
    assert.match(result.message, /does not balance/i);
    assert.match(result.message, /Make debits equal credits/i);
  }
  assert.equal(db.entries('transactions').length, 1);
  assert.equal((db.read('transactions/porch-1') as unknown as Transaction).reversalEventId, undefined);
});

test('F-21: a failed second entry leaves nothing posted', async () => {
  const db = setup();
  const result = await run(db, post([{ accountId: 'studio-supplies', amountCents: 12000 }, { accountId: 'account-that-does-not-exist', amountCents: -12000 }]));
  assert.equal(result.ok, false, 'the second entry is refused by validation');
  assert.equal(db.entries('transactions').length, 1, 'no reversal was left behind');
  const original = db.read('transactions/porch-1') as unknown as Transaction;
  assert.equal(original.reversalEventId, undefined);
  assert.equal(original.totalAmountCents, 10000, 'the original is untouched');
});

test('F-21: payments and bank items keep their own paths and are refused with the path named', async () => {
  const db = setup();
  db.seed('transactions/porch-1', { ...(db.read('transactions/porch-1') as object), metadata: { type: 'payment-posting', paymentId: 'pay-7' } });
  const payment = await run(db, post());
  assert.equal(payment.ok, false);
  if (!payment.ok) {
    assert.match(payment.message, /payment/i);
    assert.match(payment.message, /Payments/i);
    assert.match(payment.message, /payment\.void|payment\.receive|own path/i);
  }
  assert.equal(db.entries('transactions').length, 1);
  db.seed('transactions/porch-1', { ...(db.read('transactions/porch-1') as object), metadata: {}, type: 'bank_import' });
  const bank = await run(db, post());
  assert.equal(bank.ok, false);
  if (!bank.ok) {
    assert.match(bank.message, /bank item/i);
    assert.match(bank.message, /Bank → To review|Bank reconciliation/i);
  }
  assert.equal(db.entries('transactions').length, 1);
});

test('F-21: reports count only the corrected amount, with no double counting when original and correction share a period', async () => {
  const db = setup();
  const result = await run(db, post([{ accountId: 'studio-rent', amountCents: 12000 }, { accountId: 'studio-cash', amountCents: -12000 }]));
  assert.equal(result.ok, true, !result.ok ? result.message : '');
  const transactions = db.entries('transactions').map(entry => ({ ...entry.data, id: entry.id }) as Transaction);
  const trial = computeTrialBalance(accounts, transactions, '2026-01-31', undefined, 'USD');
  const rent = trial.accounts.find(row => row.id === 'studio-rent');
  const supplies = trial.accounts.find(row => row.id === 'studio-supplies');
  assert.equal(rent?.netSigned, 12000, 'the corrected rent is counted once');
  assert.equal(supplies?.netSigned, 0, 'the replaced supplies amount is gone');
  const statement = computeProfitAndLoss(accounts, transactions, '2026-01-01', '2026-01-31', 'USD');
  assert.equal(statement.expense.total, 12000, 'P&L counts the corrected total only');
  const browser = profitAndLoss(transactions, accounts, '2026-01-01', '2026-01-31', 'USD');
  assert.equal(browser.expense.total, 12000, 'browser P&L also counts the corrected amount once');
  const correction = result.ok ? (result.data as { correction: Transaction }).correction : undefined;
  assert.ok(correction);
  assert.equal(transactions.filter(tx => isPostable(tx)).length, 3, 'original, reversal and corrected all stay in the trail');
});
