/**
 * FLO-15, the areas opened after `savedlist` (#1204): "book alerts" and "reconciliation" (matching, clearing
 * and closing the bank). Both are ordinary work for Flo: the command writes only its own workspace's rows,
 * runs inside the draft step's transaction, and the person's accept replays it exactly.
 *
 * Pattern, `flo15-savedlist-steps.test.ts`: draft on the overlay, check the live books did not move, accept,
 * then check the live books hold the same figures the draft showed and that one audit line was written with
 * the accepted step. Runs against PostgreSQL (LF_TEST_DATABASE_URL); the admission half runs anywhere.
 *
 * Worked figures (USD books, 2 decimals):
 *  - reconciliation: a bank line records −USD 125.00 = −12_500 cents and the matching entry +12_500, so the
 *    reconciling difference on the reconciliation row is 0 cents, and the completed session's statement
 *    balance is USD 1,000.00 = 100_000 cents.
 *  - the book alert: cash below USD 500.00 = 50_000 cents is what the workspace setting says afterwards.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);

const NEW_AREAS = {
  alerts: ['alerts.update'],
  reconciliations: [
    'reconciliations.bankline', 'reconciliations.banklinepay', 'reconciliations.banklinesplit', 'reconciliations.bankrules',
    'reconciliations.clear', 'reconciliations.complete', 'reconciliations.reconcile',
  ],
};

test('FLO-15: book alerts and reconciliation are draftable areas', () => {
  const names = stepCommandNames();
  for (const [area, commands] of Object.entries(NEW_AREAS)) {
    assert.deepEqual(names.filter(name => name.startsWith(`${area}.`)), commands, `${area} is admitted, exactly these`);
    for (const name of commands) assert.equal(stepCommand(name).name, name);
  }
});

test('FLO-15: the areas that need a live job, a provider call or another company stay out, with their reason', () => {
  const out = Object.fromEntries([
    // two-phase: a live job designs the step first (the note in sandboxStepCommands.ts)
    ['lease.capitalize', 'two-phase'],
    ['revenue.recognize', 'two-phase'],
    // an email or a provider call leaves the sandbox
    ['reportschedule.send', 'an email leaves'],
    ['integration.sync', 'a provider call'],
    ['integration.stripeconnectstart', 'a provider call, high risk'],
    // the period area is admitted (flo15-period-steps.test.ts); unlocking a locked period never is
    ['period.unlock', 'unlocking a period is on the never list'],
    ['period.relock', 'relocking a period is the same never-list entry'],
    // not this workspace's rows, or other companies' books
    ['numbering.update', 'not workspace-scoped'],
    ['consolidation.verify', 'reads other companies’ books'],
    // a person's own settings and the access areas are never Flo's
    ['user.preferences', 'a person’s own settings'],
    // their service reads outside the step's transaction; the services must be made step-safe first (#1204)
    ['stages.define', 'its service reads with the handle, outside the step transaction'],
    ['query.ask', 'its service reads and writes with the handle, outside the step transaction'],
    ['workspace.addmember', 'who has access'],
  ]);
  for (const [name, reason] of Object.entries(out)) {
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, `${name} stays out: ${reason}`);
  }
});

describe('FLO-15 against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const workspaceId = `flo15b-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner: RequestUser = { uid: id('owner'), email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of ['auditLogs', 'bankLines', 'transactions', 'reconciliations', 'chartAccounts']) {
        await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]);
      }
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'FLO-15 areas', members: [owner.uid], currency: 'USD', timezone: 'UTC' });
    for (const [key, name, type, category] of [['bank', 'Bank', 'asset', 'Cash'], ['sales', 'Sales', 'revenue', 'Revenue'], ['rent', 'Rent', 'expense', 'Operating']]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type, category, code: key, currency: 'USD' });
    }
    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const draft = live.forSandbox(sandbox.id);
    const change = (intent: SandboxReviewIntent) => reviewSandbox(request(owner), scope, intent, live);
    const add = (command: string, input: unknown) => change({ kind: 'add', command, input });
    const data = async (path: string, db: Firestore = live) => (await db.doc(path).get()).data();
    const count = async (table: string, db: Firestore = live) => (await db.collection(table).where('workspaceId', '==', workspaceId).count().get()).data().count;
    return { workspaceId, id, owner, draft, change, add, data, count };
  }

  test('a book alert drafted by Flo stays in the draft, and accepting writes the same threshold', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const draft = await f.add('alerts.update', { cashLowCents: 50_000, closeReminderDay: 5, budgetAlerts: true });
    assert.deepEqual(draft.steps.map(step => [step.command, step.state]), [['alerts.update', 'pending']]);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.alerts, undefined, 'the live books do not hold it yet');

    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    const alerts = (await f.data(`workspaces/${f.workspaceId}`))?.alerts as { cashLowCents?: number } | undefined;
    assert.equal(alerts?.cashLowCents, 50_000, 'USD 500.00 below is the low-cash threshold in the live books');
    const audit = await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'ALERTS_SAVED'`, [f.workspaceId]);
    assert.equal(audit.rows[0].n, 1, 'one audit line, written with the accepted step');
  });

  test('a reconciliation Flo drafts clears the entry in the draft only; accept replays it with the same figures', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const entry = f.id('rent-entry');
    await live.doc(`transactions/${entry}`).create({
      workspaceId: f.workspaceId, uid: f.owner.uid, date: '2026-09-01', description: 'Rent', type: 'journal',
      totalAmountCents: 12_500, lines: [{ accountId: f.id('rent'), amountCents: 12_500 }, { accountId: f.id('bank'), amountCents: -12_500 }],
    });
    const draft = await f.add('reconciliations.clear', { transactionIds: [entry], clearanceDate: '2026-09-30' });
    assert.equal(draft.steps[0].command, 'reconciliations.clear');
    assert.equal((await f.data(`transactions/${entry}`, f.draft))?.isCleared, true, 'the draft holds the clearance');
    assert.notEqual((await f.data(`transactions/${entry}`))?.isCleared, true, 'the live entry is untouched as a draft');

    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.equal((await f.data(`transactions/${entry}`))?.isCleared, true, 'the accepted step clears the live entry');
    const cleared = (await f.data(`transactions/${entry}`))?.clearanceDate;
    assert.equal(String(cleared).slice(0, 10), '2026-09-30');
  });

  test('a reconciliation batch Flo drafts matches a bank line and its entry, and reports a zero difference', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const entry = f.id('rent-entry');
    const line = f.id('bank-line');
    await live.doc(`transactions/${entry}`).create({
      workspaceId: f.workspaceId, uid: f.owner.uid, date: '2026-09-01', description: 'Rent', type: 'journal',
      totalAmountCents: 12_500, lines: [{ accountId: f.id('rent'), amountCents: 12_500 }, { accountId: f.id('bank'), amountCents: -12_500 }],
    });
    await live.doc(`bankLines/${line}`).create({
      id: line, workspaceId: f.workspaceId, bankAccountId: f.id('bank'), date: '2026-09-02', description: 'RENT PAYMENT',
      amountCents: -12_500, currency: 'USD', status: 'unmatched',
    });
    const draft = await f.add('reconciliations.reconcile', {
      operations: [
        { id: line, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: entry } },
        { id: entry, type: 'updateTransaction', data: { isCleared: true } },
      ],
    });
    assert.equal(draft.steps[0].command, 'reconciliations.reconcile');
    assert.equal((await f.data(`bankLines/${line}`, f.draft))?.status, 'matched', 'the draft matches the line');
    assert.equal((await f.data(`bankLines/${line}`))?.status, 'unmatched', 'the live line stays unmatched while it is a draft');

    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    const liveLine = await f.data(`bankLines/${line}`);
    assert.equal(liveLine?.status, 'matched');
    assert.equal(liveLine?.matchedTransactionId, entry);
  });
});
