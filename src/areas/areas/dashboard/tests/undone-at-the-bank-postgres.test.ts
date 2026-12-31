/**
 * A pay run or an asset's sale that is undone after the bank showed it. The bank line waits again, for its money is matched
 * to nothing; once the entry is on a finished statement that statement keeps it, and an opposite entry takes it back.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('undone after the bank showed it', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, c: Company, bank: string, accounts: Row, desk: { uid: string; token: string };
  before(async () => {
    app = await startCompanies('undone-bank');
    c = await app.company({ name: 'Fennel & Finch', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['Quay', 'Mill'], ownBalance: true } } });
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for one person
    for (const [code, name, type, category] of [['1015', 'Pay account', 'asset', 'Cash'], ['1610', 'Vans', 'asset', 'Fixed Asset'], ['1690', 'Vans, worn', 'asset', 'Fixed Asset'], ['6710', 'Pay of the staff', 'expense', 'Operating Expense'], ['6720', 'Taxes on pay', 'expense', 'Operating Expense'], ['6830', 'Sold for more or less', 'expense', 'Operating Expense'], ['2710', 'Owed on pay', 'liability', 'Current Liability']]) await c.addAccount(code, name, type, category);
    bank = c.account('1015');
    accounts = { bankAccountId: bank, wagesAccountId: c.account('6710'), taxExpenseAccountId: c.account('6720'), liabilitiesAccountId: c.account('2710') };
    desk = await c.colleague('desk');
    await c.run('workspace.updaterole', { targetUid: desk.uid, role: 'accountant' });
    await c.run('payroll.posting', { enabled: true });
    // a contractor is paid what was agreed: 12,000.00 a year is 1,000.00 a month
    await c.run('employee.create', { id: `${c.id}_p`, name: 'Person One', salaryCents: 1_200_000, payFrequency: 'Monthly', filingStatus: 'Single', workerType: 'contractor' });
    await c.run('employee.update', { id: `${c.id}_p`, dimensions: { location: 'Quay' } });
  });
  after(async () => { await app.stop(); });

  const entryOf = async (id: string) => (await c.rows('transactions')).find(t => t.id === id) as Row;
  const lineOf = async (id: string) => (await c.rows('bankLines')).find(l => l.id === id) as Row;
  const held = async (code: string) => (await c.trialBalance('2026-12-31'))[code] ?? 0;
  const shown = async (id: string, date: string, amountCents: number, entry: string) => {
    await c.run('journal.bulk', { bankLines: [{ id, date, description: `Line ${id}`, amountCents, status: 'pending', accountId: bank }] });
    await c.run('reconciliations.bankline', { id, data: { status: 'matched', matchedTransactionId: entry } });
  };

  test('a pay run: the line waits again, and the run can be made again', async () => {
    const run = await c.run('payroll.run', { date: '2026-03-31', ...accounts });
    await shown(`${c.id}_1`, '2026-03-31', -100_000, run.transactionId);
    await c.run('payroll.undo', { payRunId: run.payRunId });
    assert.equal((await entryOf(run.transactionId)).status, 'void');
    const line = await lineOf(`${c.id}_1`);
    assert.deepEqual([line.status, line.matchedTransactionId ?? null], ['pending', null]);
    const again = await c.run('payroll.run', { date: '2026-03-31', ...accounts });
    await c.run('reconciliations.bankline', { id: line.id, data: { status: 'matched', matchedTransactionId: again.transactionId } });
    assert.equal(await held('1015'), -100_000);
  });

  test('a pay run on a finished statement: the statement keeps it, an opposite entry takes it back', async () => {
    const run = await c.run('payroll.run', { date: '2026-04-30', ...accounts });
    await shown(`${c.id}_2`, '2026-04-30', -100_000, run.transactionId);
    await c.reconcile('1015', '2026-04-30', -200_000);
    await c.run('payroll.undo', { payRunId: run.payRunId });
    const entry = await entryOf(run.transactionId), opposite = await entryOf(entry.reversalEventId);
    assert.notEqual(entry.status, 'void');
    assert.deepEqual([opposite.date, opposite.lines.map((l: Row) => [l.accountId, l.amountCents, l.dimensions.location])], ['2026-04-30', entry.lines.map((l: Row) => [l.accountId, -l.amountCents, 'Quay'])]);
    assert.equal((await lineOf(`${c.id}_2`)).status, 'matched');
    assert.deepEqual([await held('1015'), await held('6710')], [-100_000, 100_000]);
    // it is undone once, and the money that comes back is agreed with the next statement
    assert.ok((await c.refused('payroll.undo', { payRunId: run.payRunId })).status >= 400);
    await c.run('reconciliations.complete', { accountId: bank, statementDate: '2026-05-31', statementBalanceCents: -100_000, reconciledTransactionIds: [opposite.id] });
  });

  test('the sale of an asset, whole or a part of it, before and after its statement', async () => {
    await c.entry('2026-01-05', 'Bought a van', [['1610', 900_000, { location: 'Mill' }], ['1015', -900_000, { location: 'Mill' }]]);
    const id = `${c.id}_van`, start = await held('1015');
    await c.run('record.save', { collection: 'assets', create: true, id, data: { name: 'Van', purchaseDate: '2026-01-05', purchasePriceCents: 900_000, salvageValueCents: 0, usefulLifeYears: 5, depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0, status: 'active', assetAccountId: c.account('1610'), accumulatedAccountId: c.account('1690'), expenseAccountId: c.account('6830'), dimensions: { location: 'Mill' } } });
    let n = 0;
    for (const percent of [undefined, 50]) for (const agreed of [false, true]) {
      const date = `2026-06-0${++n}`, line = `${c.id}_van${n}`;
      const sale = await c.run('asset.dispose', { assetId: id, date, proceedsCents: 300_000, proceedsAccountId: bank, gainLossAccountId: c.account('6830'), ...(percent ? { portionPercent: percent } : {}) });
      await shown(line, date, 300_000, sale.transactionId);
      if (agreed) {
        const done = new Set((await c.rows('reconciliations')).flatMap(r => r.reconciledTransactionIds as string[]));
        const open = (await c.rows('transactions')).filter(t => t.status !== 'void' && t.date <= date && !done.has(t.id) && t.lines.some((l: Row) => l.accountId === bank));
        await c.run('reconciliations.complete', { accountId: bank, statementDate: date, statementBalanceCents: start + 300_000, reconciledTransactionIds: open.map(t => t.id) });
      }
      await c.run('asset.undispose', { assetId: id });
      const entry = await entryOf(sale.transactionId), what = `${percent ?? 100}%, ${agreed ? 'on a statement' : 'at the bank'}`;
      assert.deepEqual([entry.status === 'void', Boolean(entry.reversalEventId), (await lineOf(line)).status], agreed ? [false, true, 'matched'] : [true, false, 'pending'], what);
      assert.deepEqual([await held('1015'), await held('1610')], [start, 900_000], what);
      // the sale and what took it back are both cash of selling an asset
      const flow = await c.report('cash-flow', { startDate: date, endDate: date });
      assert.deepEqual([flow.investing.total, flow.operating.total], [0, 0], what);
      const van = (await c.rows('assets')).find(a => a.id === id) as Row;
      assert.deepEqual([van.status, van.purchasePriceCents], ['active', 900_000], what);
    }
  });

  test('two people at the same moment: one run, one decision', async () => {
    const both = await Promise.all([app.token, desk.token].map(as => c.refused('payroll.run', { date: '2026-08-31', ...accounts }, as)));
    assert.deepEqual(both.map(a => a.status < 300).sort(), [false, true], JSON.stringify(both.map(a => a.body)));
    await c.run('payroll.approval', { required: true });
    const waiting = await c.run('payroll.run', { date: '2026-09-30', ...accounts }, desk.token);
    const [yes, no] = await Promise.all([c.refused('payroll.approve', { payRunId: waiting.payRunId }), c.refused('payroll.reject', { payRunId: waiting.payRunId })]);
    assert.deepEqual([yes.status < 300, no.status < 300].sort(), [false, true]);
    const row = (await c.rows('payRuns')).find(r => r.id === waiting.payRunId) as Row;
    assert.equal(row.status, yes.status < 300 ? 'processed' : 'rejected');
    assert.equal((await c.rows('transactions')).filter(t => t.date === '2026-09-30').length, yes.status < 300 ? 1 : 0);
  });
});
