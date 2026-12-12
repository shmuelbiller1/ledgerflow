/**
 * FLO-15, the payroll area (high risk): Flo may draft a pay run and the undo of one. Both post or void the payroll
 * entry, so both are `risk: 'high'`: the acceptance gate takes each alone, after the person confirms, from a
 * two-step sign-in. Approving or sending back a run (the two-person rule), the approval and estimated-posting
 * switches, and the provider file import stay out.
 *
 * Worked figures (USD books, 2 decimals): one contractor paid USD 72,000.00 a year = 7_200_000 cents, monthly:
 * 7_200_000 / 12 = 600_000 cents = USD 6,000.00 gross. A contractor has nothing withheld and no employer tax,
 * so the net is also 600_000 cents: wages debited 600_000, the bank credited 600_000, and nothing to liabilities.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test, type TestContext } from 'node:test';
import { sandboxFixture, stepOf } from './helpers/floSandbox';
import { stepCommand, stepCommandNames, stepRisk } from '../server/commands/sandboxStepCommands';
import { Firestore } from '../server/db/firestore';

const url = process.env.LF_TEST_DATABASE_URL;
const CLOSED = ['payroll.approve', 'payroll.reject', 'payroll.approval', 'payroll.posting', 'payroll.import'];

test('FLO-15: a pay run and its undo draft as high-risk steps; decisions, switches and the file import stay out', () => {
  assert.deepEqual(stepCommandNames().filter(name => name.startsWith('payroll.')), ['payroll.run', 'payroll.undo']);
  for (const name of ['payroll.run', 'payroll.undo']) assert.equal(stepRisk(name), 'high', name);
  for (const name of CLOSED) assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
});

describe('FLO-15 payroll against PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext, workspace: Record<string, unknown> = {}) {
    const f = await sandboxFixture(live, t, {
      prefix: 'flo15pay',
      workspace: { payrollPosting: true, ...workspace },
      tables: ['payRuns', 'employees', 'notifications', 'outboxEvents'],
    });
    for (const [key, name, type] of [['wages', 'Wages', 'expense'], ['ptax', 'Payroll tax', 'expense'], ['liab', 'Payroll liabilities', 'liability']]) {
      await live.doc(`chartAccounts/${f.id(key)}`).create({ id: f.id(key), workspaceId: f.workspaceId, name, type, category: type === 'liability' ? 'Liabilities' : 'Operating', code: key, currency: 'USD', isActive: true, balanceCents: 0 });
    }
    await live.doc(`employees/${f.id('dev')}`).create({
      workspaceId: f.workspaceId, uid: f.owner.uid, name: 'Dev', role: 'Contractor', workerType: 'contractor', salaryCents: 7_200_000,
      payFrequency: 'Monthly', status: 'Active', filingStatus: 'Single', state: 'TX', createdAt: '2026-01-01',
    });
    return f;
  }
  const run = (f: Awaited<ReturnType<typeof setup>>) => ({
    date: '2026-10-01', bankAccountId: f.id('bank'), wagesAccountId: f.id('wages'), taxExpenseAccountId: f.id('ptax'), liabilitiesAccountId: f.id('liab'),
  });

  test('a drafted pay run posts nothing live; accepted after confirmation it posts the worked entry', { timeout: 25_000 }, async t => {
    const f = await setup(t);
    const drafted = await f.add('payroll.run', run(f));
    const step = stepOf(drafted, 'payroll.run');
    assert.equal(step.state, 'pending');
    // the person confirms a posting they can see: the date, the people, every total in its currency and the entry
    const preview = step.preview as { lines: string[]; effectiveDate?: string; accounts?: Array<{ accountId: string; amountCents: number }>; postingBasis?: string; ledgerHash?: string };
    assert.equal(preview.effectiveDate, '2026-10-01');
    assert.match(preview.lines[0], /Pay date 2026-10-01; 1 person/);
    assert.match(preview.lines[1], /Gross \$6,000\.00.*withheld \$0\.00.*net paid \$6,000\.00.*total cost \$6,000\.00/);
    assert.ok(preview.lines.some(line => line.includes(f.id('wages')) && line.includes('$6,000.00')), 'the wages debit line is shown');
    assert.ok(preview.lines.some(line => line.includes(f.id('bank')) && line.includes('-$6,000.00')), 'the bank credit line is shown');
    assert.deepEqual(Object.fromEntries((preview.accounts ?? []).filter(a => a.amountCents !== 0).map(a => [a.accountId, a.amountCents])),
      { [f.id('wages')]: 600_000, [f.id('bank')]: -600_000 });
    assert.equal(typeof preview.postingBasis, 'string', 'the reviewed figures are fingerprinted');
    assert.equal(typeof preview.ledgerHash, 'string');
    assert.equal(await f.count('transactions'), 0, 'the draft posts nothing to the live books');
    assert.equal(await f.count('payRuns'), 0, 'and saves no live pay run');

    const choose = { kind: 'accept', revision: drafted.revision, stepIds: [step.id] } as const;
    await assert.rejects(f.change(choose), { code: 'SANDBOX_HIGH_RISK_CONFIRM' }, 'confirming the person is required');
    await assert.rejects(f.change({ ...choose, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED', status: 403 });
    const accepted = await f.change({ ...choose, confirmHighRisk: step.id }, f.confirmed);
    assert.equal(accepted.outcome, 'accepted');

    const runs = (await live.collection('payRuns').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => d.data());
    assert.equal(runs.length, 1);
    assert.deepEqual([runs[0].status, runs[0].date, runs[0].employeeCount, runs[0].grossCents], ['processed', '2026-10-01', 1, 600_000]);
    const entry = await f.data(`transactions/${String(runs[0].transactionId)}`);
    const by = Object.fromEntries((entry!.lines as Array<{ accountId: string; amountCents: number }>)
      .filter(line => line.amountCents !== 0).map(line => [line.accountId, line.amountCents]));
    // USD 6,000.00 = 600_000 cents: wages debit, bank credit, nothing withheld for a contractor
    assert.deepEqual(by, { [f.id('wages')]: 600_000, [f.id('bank')]: -600_000 });

    // undoing that run is drafted with the run and the entry it voids in view, and voids nothing until accepted
    const [runRow] = (await live.collection('payRuns').where('workspaceId', '==', f.workspaceId).get()).docs;
    const undo = await f.add('payroll.undo', { payRunId: runRow.id });
    const undoStep = stepOf(undo, 'payroll.undo');
    const undoPreview = undoStep.preview as { lines: string[]; effectiveDate?: string; accounts?: Array<{ accountId: string; amountCents: number }> };
    assert.equal(undoPreview.effectiveDate, '2026-10-01');
    assert.match(undoPreview.lines[0], /Undo the pay run of 2026-10-01: its entry is voided/);
    assert.match(undoPreview.lines[1], /Gross \$6,000\.00.*net paid \$6,000\.00/);
    assert.ok(undoPreview.lines.some(line => line.includes(f.id('bank')) && line.includes('-$6,000.00')), 'the voided bank line is shown');
    assert.equal((await f.data(`transactions/${String(runs[0].transactionId)}`))?.status, 'completed', 'the draft voids nothing live');
  });

  test('with approval required, a drafted run says it will wait, notifies nobody, and accepted saves it to wait', { timeout: 25_000 }, async t => {
    const f = await setup(t, { twoPersonRule: true });
    const drafted = await f.add('payroll.run', run(f));
    const step = stepOf(drafted, 'payroll.run');
    const preview = step.preview as { lines: string[]; effects: Array<{ kind: string; action: string }> };
    assert.ok(preview.lines.some(line => /nothing is posted/.test(line)), preview.lines.join(' | '));
    assert.deepEqual(preview.effects, [{ kind: 'notification', action: 'payroll.approval_requested' }], 'the notification is an intended effect');
    assert.equal(await f.count('notifications'), 0, 'drafting notifies nobody');
    const accepted = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(accepted.outcome, 'accepted');
    const runs = (await live.collection('payRuns').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => d.data());
    assert.deepEqual(runs.map(row => row.status), ['awaiting_approval']);
    assert.equal(await f.count('transactions'), 0, 'nothing posted until an owner approves it');
  });

  test('undoing a run that was never posted is refused while drafting and leaves nothing', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    await assert.rejects(f.add('payroll.undo', { payRunId: f.id('missing') }));
    assert.equal(await f.count('payRuns'), 0);
  });
});
