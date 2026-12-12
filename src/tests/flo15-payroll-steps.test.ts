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

  async function setup(t: TestContext) {
    const f = await sandboxFixture(live, t, {
      prefix: 'flo15pay',
      workspace: { payrollPosting: true },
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
  });

  test('undoing a run that was never posted is refused while drafting and leaves nothing', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    await assert.rejects(f.add('payroll.undo', { payRunId: f.id('missing') }));
    assert.equal(await f.count('payRuns'), 0);
  });
});
