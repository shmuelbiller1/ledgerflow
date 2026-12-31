/**
 * Hana (Harbour Street, by contract) 48,000.00 a year: 4,000.00 a month, nothing withheld.
 * Mio (Mill Lane, an employee in Texas) 12,000.00 a year: 1,000.00 a month, too little for federal tax. Social Security
 *   62.00 and Medicare 14.50 are withheld, 923.50 is paid; the bakery owes the same 76.50, FUTA 6.00 and SUTA 27.00: 109.50.
 * Ren has no branch: 6,000.00 a year by contract, 500.00 a month.
 * Two receipts wait in Undeposited Funds: 300.00 (100.00 H, 200.00 M) and 50.00 (H), and go to the bank together.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';
import { heldByBranch } from './helpers/heldByBranch';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };
const BRANCHES = [H.location, M.location];
const OPTIONS = { timeout: 120_000 };

describe('pay and deposits keep their branch', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('own-pay'); });
  after(async () => { await app?.stop(); });

  test('a pay run under each person\'s branch, and receipts taken to the bank under theirs', OPTIONS, async () => {
    const c = await app.company({ name: 'Larkfield Corner', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await c.run('chartaccount.create', { code: '1015', name: 'Undeposited Funds', type: 'asset', category: 'Undeposited Funds' });
    await c.importRows('accounts', [['2310', 'Payroll owed', 'liability'], ['6610', 'Wages', 'expense'], ['6620', 'Payroll taxes', 'expense']].map(([code, name, type]) => ({ code, name, type })));
    await c.readChart();
    await c.importRows('customers', [{ name: 'Alder & Finch' }]);
    await c.entry('2026-01-02', 'Owner puts money in', [['1010', 20_000_00, H], ['1010', 20_000_00, M], ['3000', -20_000_00, H], ['3000', -20_000_00, M]]);
    const person = (id: string, salaryCents: number, workerType: string) => c.run('employee.create', { id: `${c.id}_${id}`, name: id, salaryCents, payFrequency: 'Monthly', filingStatus: 'Single', workerType, state: 'TX' });
    await person('hana', 48_000_00, 'contractor');
    await person('mio', 12_000_00, 'employee');
    await person('ren', 6_000_00, 'contractor');
    await c.run('employee.update', { id: `${c.id}_hana`, dimensions: H });
    await c.run('employee.update', { id: `${c.id}_mio`, dimensions: M });
    await c.run('payroll.posting', { enabled: true });
    const run = await c.run('payroll.run', { date: '2026-01-30', bankAccountId: c.account('1010'), wagesAccountId: c.account('6610'), taxExpenseAccountId: c.account('6620'), liabilitiesAccountId: c.account('2310') });
    assert.deepEqual(await heldByBranch(c, '6610', '2026-01-31'), { 'Harbour Street': 4_000_00, 'Mill Lane': 1_000_00, none: 500_00 });
    assert.deepEqual(await heldByBranch(c, '6620', '2026-01-31'), { 'Mill Lane': 109_50 });
    assert.deepEqual(await heldByBranch(c, '2310', '2026-01-31'), { 'Mill Lane': -186_00 }); // 76.50 withheld and 109.50
    assert.deepEqual(await heldByBranch(c, '1010', '2026-01-31'), { 'Harbour Street': 16_000_00, 'Mill Lane': 19_076_50, none: -500_00 });

    const holding = c.account('1015');
    const paid: string[] = [];
    for (const [number, lines] of [['INV-1', [['4000', 100_00, H], ['4000', 200_00, M]]], ['INV-2', [['4000', 50_00, H]]]] as Array<[string, Array<[string, number, Record<string, string>]>]>) {
      const invoice = await c.invoice(number, 'Alder & Finch', '2026-01-10', '2026-02-10', lines);
      const amountCents = lines.reduce((sum, [, cents]) => sum + cents, 0);
      await c.run('payment.receive', { paymentDate: '2026-01-20', amountCents, cashAccountId: holding, allocations: [{ documentId: invoice, documentType: 'invoice', amountCents }] });
    }
    paid.push(...(await c.rows('payments')).map(p => String(p.id)));
    assert.deepEqual(await heldByBranch(c, '1015', '2026-01-31'), { 'Harbour Street': 150_00, 'Mill Lane': 200_00 });
    await c.run('payment.deposit', { bankAccountId: c.account('1010'), date: '2026-01-31', paymentIds: paid });
    assert.deepEqual(await heldByBranch(c, '1015', '2026-01-31'), {});
    assert.deepEqual(await heldByBranch(c, '1010', '2026-01-31'), { 'Harbour Street': 16_150_00, 'Mill Lane': 19_276_50, none: -500_00 });
    await c.booksAgree('2026-01-01', '2026-01-31', 'location', BRANCHES, { ownBalance: true });

    await c.run('payroll.undo', { payRunId: run.payRunId });
    assert.deepEqual(await heldByBranch(c, '6610', '2026-12-31'), {});
    assert.deepEqual(await heldByBranch(c, '1010', '2026-12-31'), { 'Harbour Street': 20_150_00, 'Mill Lane': 20_200_00 });
  });
});
