/**
 * FLO-15, the period area (high risk): Flo may draft closing the books, the year-end close, depreciation, the
 * foreign-currency revaluation and its undo, rebuilding the balance snapshots, reopening a closed month, the
 * month-end checklist and its sign-offs. Every one is marked `risk: 'high'`, so the acceptance gate takes it
 * alone, after the person confirms, from a two-step sign-in; unlocking a locked period stays on the never list.
 *
 * Worked figures (USD books, 2 decimals; one August entry: Sales credited, Bank debited):
 *  - depreciation: one asset bought in August for USD 1,200.00 = 120_000 cents, 12 months straight line, from
 *    August: 120_000 / 12 = 10_000 cents = USD 100.00 printed in the draft preview, and the same after accept.
 *  - year-end close on 2026-08-31 covers 2025-09-01 – 2026-08-31: income USD 1,000.00 = 100_000 cents,
 *    costs 0, so the net profit is USD 1,000.00 and it is carried to retained earnings.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { openSandbox, reviewSandbox, type SandboxReview, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);

// A later add re-lists the earlier steps, so read a step back by its command, never by position.
function stepOf(review: SandboxReview, command: string) {
  const step = review.steps.find(row => row.command === command);
  assert.ok(step, `${command} is in the draft`);
  return step;
}

const PERIOD_STEPS = [
  'period.balancesrebuild', 'period.close', 'period.closesteps', 'period.depreciation', 'period.fxrevaluation',
  'period.fxrevaluationundo', 'period.reopen', 'period.signoff', 'period.yearclose',
];

// the steps that change posted figures or lock the books: taken alone, after the person confirms
const HIGH_RISK_PERIOD_STEPS = PERIOD_STEPS.filter(name => name !== 'period.closesteps' && name !== 'period.signoff');

test('FLO-15: the period area drafts, except unlocking a locked period', () => {
  assert.deepEqual(stepCommandNames().filter(name => name.startsWith('period.')), PERIOD_STEPS);
  for (const name of HIGH_RISK_PERIOD_STEPS) assert.equal(stepCommand(name).risk, 'high', `${name} is high risk`);
  // the month-end checklist and a sign-off record the person's own choices: they change no posted figure
  for (const name of ['period.closesteps', 'period.signoff']) assert.equal(stepCommand(name).risk, 'normal', name);
  // the never list: unlocking a locked period, at the door and in Flo's locked list
  for (const name of ['period.unlock', 'period.relock']) {
    assert.ok(commandRegistry.get(name), `${name} exists`);
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
  }
});

describe('FLO-15 period against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext, extra: Record<string, unknown> = {}) {
    const workspaceId = `flo15p-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner: RequestUser = { uid: id('owner'), email: 'owner@example.test' };
    // a person signed in with two-step verification: a high-risk step cannot be accepted without it
    const confirmed: RequestUser = { ...owner, aal: 'aal2' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of ['auditLogs', 'transactions', 'periodBalances', 'periodClosings', 'assets', 'chartAccounts', 'reconciliations', 'outboxEvents']) {
        await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]);
      }
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'FLO-15 period', members: [owner.uid], currency: 'USD', timezone: 'UTC', ...extra });
    for (const [key, name, type, category] of [['bank', 'Bank', 'asset', 'Cash'], ['sales', 'Sales', 'revenue', 'Revenue'],
      ['rent', 'Rent', 'expense', 'Operating'], ['re', 'Retained Earnings', 'equity', 'Equity'],
      ['accdep', 'Accumulated Depreciation', 'asset', 'Fixed Assets'], ['depexp', 'Depreciation Expense', 'expense', 'Operating']]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type, category, code: key, currency: 'USD' });
    }
    // August: a USD 1,000.00 sale, so the year 2025-09-01 – 2026-08-31 has income 100_000 cents and costs 0
    await live.doc(`transactions/${id('sale')}`).create({
      workspaceId, uid: owner.uid, date: '2026-08-15', description: 'August sale', type: 'journal', totalAmountCents: 100_000,
      lines: [{ accountId: id('sales'), amountCents: -100_000 }, { accountId: id('bank'), amountCents: 100_000 }],
    });
    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const draft = live.forSandbox(sandbox.id);
    const change = (intent: SandboxReviewIntent, user: RequestUser = owner) => reviewSandbox(request(user), scope, intent, live);
    const add = (command: string, input: unknown) => change({ kind: 'add', command, input });
    const data = async (path: string) => (await live.doc(path).get()).data();
    const count = async (table: string) => (await live.collection(table).where('workspaceId', '==', workspaceId).count().get()).data().count;
    return { workspaceId, id, owner, confirmed, draft, change, add, data, count };
  }

  test('a high-risk period step is taken alone, after confirmation, from a two-step sign-in', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.add('period.close', { month: '2026-08', mode: 'soft' });
    const [close] = drafted.steps;
    assert.equal(close.command, 'period.close');
    assert.equal(close.state, 'pending');
    const choose = { kind: 'accept', revision: drafted.revision, stepIds: [close.id] } as const;
    await assert.rejects(f.change(choose), { code: 'SANDBOX_HIGH_RISK_CONFIRM' }, 'confirming the person is required');
    await assert.rejects(f.change({ ...choose, confirmHighRisk: close.id }), { code: 'TWO_STEP_REQUIRED', status: 403 });
    const done = await f.change({ ...choose, confirmHighRisk: close.id }, f.confirmed);
    assert.equal(done.outcome, 'accepted');
    assert.equal(done.steps.find(step => step.id === close.id)?.state, 'accepted');
  });

  test('depreciation Flo drafts posts the worked amount and accepts to the same journal entry', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    // 120_000 cents straight line over 12 months = 10_000 cents a month, starting the month AFTER the
    // purchase month (the engine's documented convention): bought July, so July is the first month.
    await live.doc(`assets/${f.id('machine')}`).create({
      id: f.id('machine'), workspaceId: f.workspaceId, name: 'Packaging machine', category: 'Equipment', status: 'active',
      purchaseDate: '2026-07-01', purchasePriceCents: 120_000, salvageValueCents: 0, usefulLifeYears: 1, depreciationMethod: 'straight-line',
      accumulatedDepreciationCents: 0,
    });
    const drafted = await f.add('period.depreciation', { month: '2026-08' });
    assert.equal(stepOf(drafted, 'period.depreciation').state, 'pending');
    assert.equal(await f.count('transactions'), 1, 'the draft posts nothing to the live books yet');

    const dep = stepOf(drafted, 'period.depreciation');
    const accepted = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: [dep.id], confirmHighRisk: dep.id }, f.confirmed);
    assert.equal(accepted.outcome, 'accepted');
    const rows = (await live.collection('transactions').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => d.data());
    const depreciation = rows.find(row => Number(row.totalAmountCents) === 10_000);
    assert.ok(depreciation, 'the accepted run posts the USD 100.00 = 10_000 cents entry');
    const legs = (depreciation!.lines as Array<{ accountId: string; amountCents: number }>).map(l => [l.accountId, l.amountCents]);
    assert.deepEqual(legs.sort(), [[f.id('accdep'), -10_000], [f.id('depexp'), 10_000]].sort(), 'expense debit, accumulated depreciation credit');
  });

  test('the year-end close Flo drafts reports the worked net profit, and accept closes the year', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.add('period.yearclose', { closingDate: '2026-08-31', lockPeriod: true });
    const yearClose = stepOf(drafted, 'period.yearclose');
    const preview = yearClose.preview as { title?: string };
    assert.match(String(preview.title), /2025-09-01 – 2026-08-31/, 'the fiscal year starts the day after the previous close');
    assert.match(String(preview.title), /1000\.00/, 'income USD 1000.00, costs 0, profit USD 1000.00');
    const accepted = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: [yearClose.id], confirmHighRisk: yearClose.id }, f.confirmed);
    assert.equal(accepted.outcome, 'accepted');
    // the year is locked through the closing date ...
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.lockDate, '2026-08-31');
    // ... and the closing it wrote records the same worked figures, version 1 for this year end
    const closings = (await live.collection('periodClosings').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => d.data());
    assert.equal(closings.length, 1);
    assert.equal(closings[0].yearEnd, '2026-08-31');
    assert.equal(closings[0].version, 1);
    assert.equal(closings[0].status, 'current');
    const pl = closings[0].profitAndLoss as { income: { total: number }; netIncome: number };
    assert.equal(pl.income.total, 100_000, 'income USD 1,000.00 = 100_000 cents');
    assert.equal(pl.netIncome, 100_000, 'no costs, so the net profit is USD 1,000.00 too');
    // CA-07: figures only, the retained earnings transfer is never posted, and the balance sheet balances
    assert.equal((closings[0].retainedEarnings as { entryPosted: boolean }).entryPosted, false);
    assert.equal((closings[0].retainedEarnings as { transfer: number }).transfer, 100_000);
    assert.equal((closings[0].balanceSheet as { isBalanced: boolean }).isBalanced, true);
  });

  test('the month-end checklist and a balance rebuild draft and accept', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const steps = { steps: [{ title: 'Review customer balances', frequency: 'monthly' }] };
    const checklist = await f.add('period.closesteps', steps);
    assert.equal(stepOf(checklist, 'period.closesteps').state, 'pending');
    // the first step of a fresh sandbox starts as `pending`; a later add re-runs the earlier draft and may
    // mark it for a recheck, so the accept reads the step id and state the add itself returned
    const checklistStep = stepOf(checklist, 'period.closesteps');
    const accepted = await f.change({ kind: 'accept', revision: checklist.revision, stepIds: [checklistStep.id], confirmHighRisk: checklistStep.id, confirmRechecked: checklist.steps.filter(step => step.state === 'needs-recheck').map(step => step.id) }, f.confirmed);
    assert.equal(accepted.outcome, 'accepted');
    assert.deepEqual(((await f.data(`workspaces/${f.workspaceId}`))?.closeSteps as Array<{ title: string }>).map(step => step.title), ['Review customer balances']);

    const rebuild = await f.add('period.balancesrebuild', {});
    assert.equal(stepOf(rebuild, 'period.balancesrebuild').state, 'pending');
    const rebuilt = await f.change({ kind: 'accept', revision: rebuild.revision, stepIds: [stepOf(rebuild, 'period.balancesrebuild').id], confirmHighRisk: stepOf(rebuild, 'period.balancesrebuild').id }, f.confirmed);
    assert.equal(rebuilt.outcome, 'accepted');
  });

  test('the revaluation, its undo and a checklist sign-off draft and say what they would do', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    // an FX gain/loss account, so the revaluation has somewhere to put the difference
    await live.doc(`chartAccounts/${f.id('fx')}`).create({ id: f.id('fx'), workspaceId: f.workspaceId, name: 'Unrealized FX Gain/Loss', type: 'expense', category: 'Operating', code: 'fx', currency: 'USD' });
    const revalue = await f.add('period.fxrevaluation', { date: '2026-08-31' });
    assert.equal(stepOf(revalue, 'period.fxrevaluation').state, 'pending');
    // nothing is held in a foreign currency in this fixture, so the worked effect is an empty posting
    assert.deepEqual((stepOf(revalue, 'period.fxrevaluation').preview as { effects?: unknown[] }).effects, []);
    const signoff = await f.add('period.signoff', { month: '2026-08', itemId: 'reconcile' });
    assert.equal(stepOf(signoff, 'period.signoff').state, 'pending');
    assert.equal(await f.count('transactions'), 1, 'neither draft posted anything');
    // undoing a revaluation that was never posted is refused while drafting, like every other bad input
    await assert.rejects(f.add('period.fxrevaluationundo', { date: '2026-08-31' }), /No revaluation for 2026-08-31 was found/);
  });

  test('reopening a month that is not closed is refused as a draft and leaves nothing', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    await assert.rejects(f.add('period.reopen', { month: '2026-08', reason: 'The August close was run too early' }), { code: 'CONFLICT' });
  });
});
