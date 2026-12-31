import assert from 'node:assert/strict';
import test from 'node:test';
import { planCurrencyMove, type MoveBooks, type MoveChoice } from '../lib/moveHomeCurrency';
import type { Bill, ChartAccount, Invoice, Transaction } from '../types';

const account = (id: string, type: string, name: string, more: object = {}) => ({ id, type, name, code: id, workspaceId: 'w', balanceCents: 0, ...more }) as unknown as ChartAccount;
const ACCOUNTS = [
  account('bank', 'asset', 'Checking', { subtype: 'Checking', role: 'cash' }),
  account('ar', 'asset', 'Accounts Receivable', { role: 'ar' }),
  account('ap', 'liability', 'Accounts Payable', { role: 'ap' }),
  account('oven', 'asset', 'Equipment', { role: 'asset' }),
  account('card', 'liability', 'Credit card', { role: 'liability' }),
  account('capital', 'equity', 'Owner capital', { role: 'equity' }),
  account('obe', 'equity', 'Opening Balance Equity', { role: 'equity' }),
  account('sales', 'income', 'Sales', { role: 'revenue' }),
];
let n = 0;
const entry = (lines: Array<[string, number, object?]>, more: object = {}) => ({
  id: `t${n++}`, workspaceId: 'w', date: '2026-06-15', status: 'completed',
  lines: lines.map(([accountId, amountCents, extra]) => ({ accountId, amountCents, ...extra })), ...more,
}) as unknown as Transaction;
const invoice = (amountCents: number, more: object = {}) => ({ id: `i${n++}`, status: 'sent', customerId: 'c', amountCents, date: '2026-06-10', ...more }) as unknown as Invoice;
const books = (more: Partial<MoveBooks> = {}): MoveBooks => ({ from: 'USD', accounts: ACCOUNTS, transactions: [], invoices: [], bills: [], ...more });
const toEur: MoveChoice = { to: 'EUR', date: '2026-07-01', rates: { USD: 0.9 } };
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const line = (plan: ReturnType<typeof planCurrencyMove>, id: string) => plan.entries.flatMap(e => e.lines.map(l => ({ ...l, currency: e.currency }))).filter(l => l.accountId === id);

test('balances cross at the confirmed rate, the bank keeps its dollars, and past profit becomes what the owner has', () => {
  const plan = planCurrencyMove(books({
    transactions: [entry([['bank', 1000_00], ['capital', -1000_00]]), entry([['bank', 500_00], ['sales', -500_00]]), entry([['oven', 200_00], ['card', -200_00]])],
  }), toEur);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(line(plan, 'bank'), [{ accountId: 'bank', amountCents: 1500_00, baseAmountCents: 1350_00, currency: 'USD' }]);
  assert.deepEqual(line(plan, 'oven'), [{ accountId: 'oven', amountCents: 180_00, baseAmountCents: 180_00, currency: 'EUR' }]);
  assert.equal(line(plan, 'capital')[0].amountCents, -900_00);
  assert.equal(line(plan, 'sales').length, 0, 'income does not cross');
  assert.equal(sum(line(plan, 'obe').map(l => l.baseAmountCents)), -450_00, 'the $500 of profit, at the rate');
  assert.deepEqual([plan.oldNetCents, plan.newNetCents], [1500_00, 1350_00]);
});

test('every entry adds up to zero in its own currency and in the new one, for each label too', () => {
  const labelled = (branch: string) => ({ dimensions: { location: branch } });
  const plan = planCurrencyMove(books({
    transactions: [
      entry([['bank', 333_33, labelled('north')], ['sales', -333_33, labelled('north')]]),
      entry([['bank', 100_01, labelled('south')], ['oven', 0], ['sales', -100_01, labelled('south')]]),
      entry([['oven', 77_77, labelled('south')], ['card', -77_77, labelled('south')]]),
    ],
  }), { ...toEur, rates: { USD: 0.8537 } });
  assert.deepEqual(plan.blockers, []);
  for (const each of plan.entries) {
    for (const branch of ['north', 'south']) {
      const own = each.lines.filter(l => l.dimensions?.location === branch);
      assert.equal(sum(own.map(l => l.amountCents)), 0);
      assert.equal(sum(own.map(l => l.baseAmountCents)), 0);
    }
  }
  assert.deepEqual(line(plan, 'bank').map(l => [l.dimensions?.location, l.amountCents]), [['north', 333_33], ['south', 100_01]]);
});

test('an unpaid invoice stays in its own currency, with only what is still owed', () => {
  const home = invoice(100_00, { amountPaidCents: 40_00 });
  const already = invoice(50_00, { currency: 'EUR', exchangeRate: 1.2 });
  const bill = { id: 'b', status: 'pending', vendorId: 'v', amountCents: 30_00, date: '2026-06-01' } as unknown as Bill;
  const plan = planCurrencyMove(books({
    invoices: [home, already, invoice(9_00, { status: 'draft' }), invoice(9_00, { status: 'paid', amountPaidCents: 9_00 })], bills: [bill],
    transactions: [entry([['ar', 120_00], ['sales', -120_00]]), entry([['ap', -30_00], ['card', 30_00]])],
  }), toEur);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.documents.map(d => [d.currency, d.exchangeRate, d.openCents, d.baseCents]), [['USD', 0.9, 60_00, 54_00], ['EUR', 1, 50_00, 50_00], ['USD', 0.9, 30_00, 27_00]]);
  assert.equal(line(plan, 'ar').length + line(plan, 'ap').length, 0, 'the documents bring these, so they are not counted twice');
});

test('yen and dinars keep their own decimals', () => {
  const plan = planCurrencyMove(books({ from: 'JPY', transactions: [entry([['oven', 150_000], ['card', -150_000]])] }), { to: 'KWD', date: '2026-07-01', rates: { JPY: 0.002 } });
  assert.deepEqual(plan.blockers, []);
  assert.equal(line(plan, 'oven')[0].baseAmountCents, 300_000, '150,000 yen is 300.000 dinars');
});

test('a bank account in a third currency keeps it and needs its own rate', () => {
  const pounds = account('gbp', 'asset', 'London bank', { role: 'cash', currency: 'GBP' });
  const held = books({
    accounts: [...ACCOUNTS, pounds],
    transactions: [entry([['gbp', 100_00, { baseAmountCents: 130_00 }], ['sales', -100_00, { baseAmountCents: -130_00 }]], { currency: 'GBP', exchangeRate: 1.3 })],
  });
  const without = planCurrencyMove(held, toEur);
  assert.deepEqual([without.blockers, without.missingRates], [['rate'], ['GBP']]);
  const plan = planCurrencyMove(held, { ...toEur, rates: { USD: 0.9, GBP: 1.15 } });
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(line(plan, 'gbp'), [{ accountId: 'gbp', amountCents: 100_00, baseAmountCents: 115_00, currency: 'GBP' }]);
});

test('what cannot cross exactly stops the move', () => {
  const blocked = (more: Partial<MoveBooks>, choice = toEur) => planCurrencyMove(books(more), choice).blockers;
  assert.deepEqual(blocked({}, { ...toEur, to: 'usd' }), ['sameCurrency']);
  assert.deepEqual(blocked({ transactions: [entry([['bank', 5], ['sales', -5]], { date: '2026-07-01' })] }), ['laterEntries']);
  assert.deepEqual(blocked({ transactions: [entry([['bank', 5], ['sales', -5]], { date: '2026-07-01', status: 'void' })] }), []);
  // a customer paid ahead: the ledger has it, no unpaid invoice does
  const ahead = planCurrencyMove(books({ transactions: [entry([['bank', 25_00], ['ar', -25_00]])] }), toEur);
  assert.deepEqual([ahead.blockers, ahead.receivablesGapCents], [['receivables'], -25_00]);
  assert.deepEqual(blocked({ transactions: [entry([['ap', -7_00], ['card', 7_00]])] }), ['payables']);
  assert.deepEqual(blocked({ accounts: ACCOUNTS.filter(a => a.id !== 'obe') }), ['noEquity']);
  assert.deepEqual(blocked({ openDrafts: 1, stockItems: 1, fixedAssets: 1, loans: 1 }), ['drafts', 'stock', 'assets', 'loans']);
  assert.deepEqual(blocked({ transactions: [entry([['oven', 9, { splitAllocations: [{ weight: 1 }] }], ['card', -9]])] }), ['splitLabels']);
  // home money put straight into a pound account: how many pounds it became is not written down
  const pounds = account('gbp', 'asset', 'London bank', { role: 'cash', currency: 'GBP' });
  assert.deepEqual(planCurrencyMove(books({ accounts: [...ACCOUNTS, pounds], transactions: [entry([['gbp', 100], ['bank', -100]])] }), { ...toEur, rates: { USD: 0.9, GBP: 1.1 } }).blockers, ['bankCurrency']);
});

test('BUG-13: a cent missing on bills is not excused by an invoice in another currency', () => {
  const foreign = invoice(50_00, { currency: 'EUR', exchangeRate: 1.2 }); // 60.00 in the books
  const bill = { id: 'b', status: 'pending', vendorId: 'v', amountCents: 30_00, date: '2026-06-01' } as unknown as Bill;
  const plan = (ar: number, ap: number) => planCurrencyMove(books({
    invoices: [foreign], bills: [bill], transactions: [entry([['ar', ar], ['sales', -ar]]), entry([['ap', -ap], ['card', ap]])],
  }), toEur).blockers;
  assert.deepEqual(plan(60_00, 30_00), []);
  assert.deepEqual(plan(60_01, 30_00), [], 'the foreign invoice may be a cent off from its own rounding');
  assert.deepEqual(plan(60_00, 30_01), ['payables']);
});

test('BUG-13: an unpaid document of the day of the move or later stops it through its entry', () => {
  const later = invoice(100_00, { date: '2026-07-02' });
  assert.deepEqual(planCurrencyMove(books({ invoices: [later], transactions: [entry([['ar', 100_00], ['sales', -100_00]], { date: '2026-07-02' })] }), toEur).blockers, ['laterEntries']);
  assert.deepEqual(planCurrencyMove(books({ invoices: [later] }), toEur).blockers, ['receivables']);
});
