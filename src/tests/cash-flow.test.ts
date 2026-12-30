/**
 * Cash flow statement (computeCashFlow, used by the server report and the Cash Flow screen): money
 * in and out of bank/cash accounts, by what it was for. Every number below is worked out by hand,
 * and net change must equal the change in the cash accounts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cashFlowSection, computeCashFlow, isCashFlowCashAccount, scopeCashFlowToLabels } from '../server/reports/computeReports';
import { parseLabelExpression, resolveLabelExpression } from '../lib/labelExpression';
import { minorToMajor } from '../lib/currencyMinorUnits';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { DimensionNode, Transaction, TransactionLine } from '../types';

const acc = (id: string, type: 'asset' | 'liability' | 'equity' | 'income' | 'expense', category: string, name = id, code = '9999') =>
  makeChartAccount({ id, type, category, name, code });
const accounts = [
  acc('bank', 'asset', 'Cash', 'Operating Bank', '1000'),
  acc('savings', 'asset', 'Cash', 'Savings', '1010'),
  makeChartAccount({ id: 'undeposited', type: 'asset', category: 'Other', name: 'Undeposited Funds', subtype: 'undeposited_funds', code: '1050' }),
  acc('ar', 'asset', 'Receivables', 'Accounts Receivable', '1200'),
  acc('inventory', 'asset', 'Inventory', 'Inventory', '1300'),
  acc('equipment', 'asset', 'Fixed Assets', 'Equipment', '1500'),
  acc('accumdep', 'asset', 'Fixed Assets', 'Accumulated Depreciation', '1590'),
  acc('tax', 'liability', 'Tax', 'Sales Tax Payable', '2100'),
  acc('loan', 'liability', 'Debt', 'Bank Loan', '2500'),
  acc('equity', 'equity', 'Equity', 'Owner Drawings', '3000'),
  acc('sales', 'income', 'Sales', 'Sales', '4000'),
  acc('rent', 'expense', 'Overhead', 'Rent', '6000'),
  acc('depexp', 'expense', 'Overhead', 'Depreciation', '6100'),
];

let n = 0;
const entry = (lines: Array<[string, number]>, extra: Partial<Transaction> = {}) =>
  makeTransaction({ id: `t${++n}`, date: '2026-05-10', description: `entry ${n}`, lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })), ...extra });

const ledger = [
  entry([['ar', 11000], ['sales', -10000], ['tax', -1000]]),                    // invoice: no cash
  entry([['undeposited', 11000], ['ar', -11000]]),                              // customer pays: +110.00 operating
  entry([['bank', 11000], ['undeposited', -11000]]),                            // deposit: cash to cash
  entry([['tax', 1000], ['bank', -1000]]),                                       // sales tax paid: −10.00 operating
  entry([['inventory', 3000], ['bank', -3000]]),                                 // stock bought: −30.00 operating
  entry([['rent', 2000], ['bank', -2000]], { currency: 'EUR', exchangeRate: 1.5 }), // rent €20 at 1.5: −30.00 operating
  entry([['equipment', 20000], ['bank', -20000]]),                               // equipment: −200.00 investing
  entry([['bank', 50000], ['loan', -50000]]),                                    // loan received: +500.00 financing
  entry([['equity', 5000], ['bank', -5000]]),                                    // owner draws: −50.00 financing
  entry([['savings', 4000], ['bank', -4000]]),                                   // transfer: nothing
  entry([['depexp', 700], ['accumdep', -700]]),                                  // depreciation: no cash
  entry([['bank', 99900], ['sales', -99900]], { status: 'draft' }),             // not posted
  entry([['bank', 77700], ['sales', -77700]], { date: '2025-12-31' }),          // before the period
];

test('each kind of entry lands in the right section, in the base currency', () => {
  const cf = computeCashFlow(accounts, ledger, '2026-01-01', '2026-12-31', 'USD');
  assert.deepEqual({ total: cf.operating.total, inflow: cf.operating.inflow, outflow: cf.operating.outflow }, { total: 4000, inflow: 11000, outflow: 7000 });
  assert.deepEqual({ total: cf.investing.total, inflow: cf.investing.inflow, outflow: cf.investing.outflow }, { total: -20000, inflow: 0, outflow: 20000 });
  assert.deepEqual({ total: cf.financing.total, inflow: cf.financing.inflow, outflow: cf.financing.outflow }, { total: 45000, inflow: 50000, outflow: 5000 });
  assert.equal(cf.netChange, 29000);
  assert.deepEqual(cf.investing.items, [{ name: 'entry 7', amount: -20000 }]);
  assert.deepEqual(cf.financing.items.map(i => i.amount), [50000, -5000]);
});

test('net change equals the change in the bank, savings and undeposited accounts', () => {
  const cash = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  assert.deepEqual([...cash].sort(), ['bank', 'savings', 'undeposited']);
  const inPeriod = ledger.filter(t => t.status !== 'draft' && t.date >= '2026-01-01');
  const cashChange = inPeriod.reduce((sum, t) => sum + t.lines.filter(l => cash.has(l.accountId))
    .reduce((s, l) => s + Math.round(l.amountCents * (t.exchangeRate ?? 1)), 0), 0);
  assert.equal(computeCashFlow(accounts, ledger, '2026-01-01', '2026-12-31', 'USD').netChange, cashChange);
});

test('sections by account: equity and debt finance, fixed assets invest, the rest operates', () => {
  const section = (id: string) => cashFlowSection(accounts.find(a => a.id === id)!);
  assert.equal(section('equity'), 'financing');
  assert.equal(section('loan'), 'financing');
  assert.equal(section('equipment'), 'investing');
  assert.equal(section('tax'), 'operating');
  assert.equal(section('inventory'), 'operating');
  assert.equal(section('ar'), 'operating');
  assert.equal(cashFlowSection(makeChartAccount({ type: 'liability', category: 'Long Term Liabilities', name: 'Note' })), 'financing');
  assert.equal(cashFlowSection(makeChartAccount({ type: 'liability', category: 'Credit Card', name: 'Visa' })), 'operating');
});

test('no dates means every posted entry', () => {
  assert.equal(computeCashFlow(accounts, ledger, undefined, undefined, 'USD').netChange, 29000 + 77700);
});

test('a year with an owner deposit, a loan, equipment bought and a loan payment: right sections and closing cash agrees', () => {
  const accountsWithOpening = [
    makeChartAccount({ id: 'bank', type: 'asset', category: 'Cash', name: 'Operating Bank', code: '1000', openingBalanceCents: 10_000 }),
    makeChartAccount({ id: 'equipment', type: 'asset', category: 'Fixed Assets', name: 'Equipment', code: '1500' }),
    makeChartAccount({ id: 'loan', type: 'liability', category: 'Long Term Liabilities', name: 'Bank Loan', code: '2500' }),
    makeChartAccount({ id: 'equity', type: 'equity', category: 'Equity', name: 'Owner Capital', code: '3000' }),
    makeChartAccount({ id: 'interest', type: 'expense', category: 'Overhead', name: 'Interest', code: '6200' }),
  ];
  const year = [
    makeTransaction({ id: 'owner-deposit', date: '2026-01-05', description: 'Owner deposit', lines: [{ accountId: 'bank', amountCents: 500_000 }, { accountId: 'equity', amountCents: -500_000 }] }),
    makeTransaction({ id: 'loan-taken', date: '2026-02-10', description: 'Loan received', lines: [{ accountId: 'bank', amountCents: 200_000 }, { accountId: 'loan', amountCents: -200_000 }] }),
    makeTransaction({ id: 'equipment-bought', date: '2026-03-15', description: 'Equipment bought', lines: [{ accountId: 'equipment', amountCents: 120_000 }, { accountId: 'bank', amountCents: -120_000 }] }),
    makeTransaction({ id: 'loan-payment', date: '2026-06-30', description: 'Loan payment', lines: [{ accountId: 'loan', amountCents: 20_000 }, { accountId: 'interest', amountCents: 2_000 }, { accountId: 'bank', amountCents: -22_000 }] }),
  ];
  const cf = computeCashFlow(accountsWithOpening, year, '2026-01-01', '2026-12-31', 'USD');
  assert.equal(cf.financing.total, 500_000 + 200_000 - 20_000, 'owner deposit and loan in, principal repaid out');
  assert.equal(cf.investing.total, -120_000, 'equipment bought is investing');
  assert.equal(cf.operating.total, -2_000, 'interest paid is operating');
  assert.equal(cf.unexplained.total, 0);
  const opening = accountsWithOpening.filter(isCashFlowCashAccount).reduce((sum, a) => sum + (a.openingBalanceCents ?? 0), 0);
  const cashLines = year.reduce((sum, t) => sum + t.lines.filter(l => l.accountId === 'bank').reduce((s, l) => s + l.amountCents, 0), 0);
  const closing = opening + cf.netChange;
  assert.equal(closing, opening + cashLines, 'closing cash equals the bank balance in the books');
  assert.deepEqual([cf.financing.total, cf.investing.total, cf.operating.total].reduce((a, b) => a + b, 0), cf.netChange);
});

test('money moving between two of the business\'s own bank accounts adds no cash flow', () => {
  const twoBanks = [
    makeChartAccount({ id: 'bank1', type: 'asset', category: 'Cash', name: 'Bank 1', code: '1000' }),
    makeChartAccount({ id: 'bank2', type: 'asset', category: 'Cash', name: 'Bank 2', code: '1010' }),
  ];
  const transfer = makeTransaction({ id: 'transfer', date: '2026-04-01', description: 'Bank to bank transfer',
    lines: [{ accountId: 'bank2', amountCents: 75_000 }, { accountId: 'bank1', amountCents: -75_000 }] });
  const cf = computeCashFlow(twoBanks, [transfer], '2026-01-01', '2026-12-31', 'USD');
  assert.deepEqual([cf.operating.total, cf.investing.total, cf.financing.total, cf.unexplained.total, cf.netChange], [0, 0, 0, 0, 0]);
  assert.equal(cf.operating.inflow + cf.investing.inflow + cf.financing.inflow + cf.unexplained.inflow, 0);
  assert.equal(cf.operating.outflow + cf.investing.outflow + cf.financing.outflow + cf.unexplained.outflow, 0);
});

test('three-currency check: running total and closing cash equal the bank and cash balances (USD, ILS, JPY)', () => {
  const rows: string[] = [];
  for (const currency of ['USD', 'ILS', 'JPY'] as const) {
    const chart = [
      makeChartAccount({ id: 'bank', type: 'asset', category: 'Cash', name: 'Bank', code: '1000', openingBalanceCents: 20_000 }),
      makeChartAccount({ id: 'equipment', type: 'asset', category: 'Fixed Assets', name: 'Equipment', code: '1500' }),
      makeChartAccount({ id: 'loan', type: 'liability', category: 'Long Term Liabilities', name: 'Loan', code: '2500' }),
      makeChartAccount({ id: 'equity', type: 'equity', category: 'Equity', name: 'Owner Capital', code: '3000' }),
    ];
    const year = [
      makeTransaction({ id: 'dep', date: '2026-01-05', currency, description: 'Owner deposit', lines: [{ accountId: 'bank', amountCents: 100_000 }, { accountId: 'equity', amountCents: -100_000 }] }),
      makeTransaction({ id: 'loan', date: '2026-02-05', currency, description: 'Loan', lines: [{ accountId: 'bank', amountCents: 50_000 }, { accountId: 'loan', amountCents: -50_000 }] }),
      makeTransaction({ id: 'buy', date: '2026-03-05', currency, description: 'Equipment', lines: [{ accountId: 'equipment', amountCents: 30_000 }, { accountId: 'bank', amountCents: -30_000 }] }),
      makeTransaction({ id: 'pay', date: '2026-04-05', currency, description: 'Loan payment', lines: [{ accountId: 'loan', amountCents: 10_000 }, { accountId: 'bank', amountCents: -10_000 }] }),
    ];
    const cf = computeCashFlow(chart, year, '2026-01-01', '2026-12-31', currency);
    const opening = 20_000;
    const running = opening + cf.operating.total + cf.investing.total + cf.financing.total + cf.unexplained.total;
    const closing = opening + cf.netChange;
    const bankBalance = opening + year.reduce((sum, t) => sum + t.lines.filter(l => l.accountId === 'bank').reduce((s, l) => s + l.amountCents, 0), 0);
    rows.push(`${currency}: opening ${minorToMajor(opening, currency)} | running ${minorToMajor(running, currency)} | closing ${minorToMajor(closing, currency)} | bank ${minorToMajor(bankBalance, currency)}`);
    assert.equal(running, closing, `${currency}: running total equals closing cash`);
    assert.equal(closing, bankBalance, `${currency}: closing cash equals the bank balance`);
    assert.equal(closing, 130_000, `${currency}: same minor units, different currency digits only on display`);
  }
  console.log(['Cash flow running total and closing cash side by side:', ...rows].join('\n'));
});

test('company label filter: shows that company only, puts unmatched cash on the unexplained line, and an empty filter is empty', () => {
  const chart = [
    makeChartAccount({ id: 'bank', type: 'asset', category: 'Cash', name: 'Bank', code: '1000' }),
    makeChartAccount({ id: 'sales', type: 'income', category: 'Sales', name: 'Sales', code: '4000' }),
    makeChartAccount({ id: 'groceries', type: 'expense', category: 'Overhead', name: 'Groceries', code: '6000' }),
  ];
  const nodes = [
    { id: 'A', dimensionId: 'world', description: 'Alpha Ltd' },
    { id: 'B', dimensionId: 'world', description: 'Beta Ltd' },
    { id: 'C', dimensionId: 'world', description: 'Gamma Ltd (no entries)' },
  ] as DimensionNode[];
  const dims = { dimensions: [{ id: 'world', name: 'Company' }], nodes, homeCurrency: 'USD' };
  const tx = (id: string, date: string, lines: Array<[string, number, string | undefined]>) => makeTransaction({ id, date, description: id,
    lines: lines.map(([accountId, amountCents, world]) => ({ accountId, amountCents, ...(world ? { dimensions: { world } } : {}) } as unknown as TransactionLine)) });
  const ledger2 = [
    // Alpha's own sale: fully labelled Alpha, operating +1,000.00
    tx('a-sale', '2026-01-10', [['bank', 100_000, 'A'], ['sales', -100_000, 'A']]),
    // Beta's sale: Beta only
    tx('b-sale', '2026-01-11', [['bank', 80_000, 'B'], ['sales', -80_000, 'B']]),
    // Alpha's cash paid for groceries booked outside Alpha (previously refused the whole report): unexplained -50.00
    tx('a-groceries', '2026-01-12', [['bank', -5_000, 'A'], ['groceries', 5_000, 'B']]),
    // Alpha's bank to Alpha's bank transfer: no cash flow
    tx('a-transfer', '2026-01-13', [['bank', -2_000, 'A'], ['bank', 2_000, 'A']]),
  ];
  const exprA = resolveLabelExpression(parseLabelExpression('world=A'), dims);
  const scopedA = scopeCashFlowToLabels(chart, ledger2, exprA, 'USD', { startDate: '2026-01-01', endDate: '2026-12-31' });
  const a = computeCashFlow(chart, scopedA, '2026-01-01', '2026-12-31', 'USD');
  assert.equal(a.operating.total, 100_000, 'Alpha keeps its own sale, not Beta\'s');
  assert.equal(a.unexplained.total, -5_000, 'Alpha\'s cash with no matching line is its own unexplained line');
  assert.equal(a.netChange, 95_000);
  const alphaCashBalance = ledger2.reduce((sum, t) => sum + t.lines.filter(l => l.accountId === 'bank' && l.dimensions?.world === 'A').reduce((s, l) => s + l.amountCents, 0), 0);
  assert.equal(a.netChange, alphaCashBalance, 'closing cash equals Alpha\'s labelled bank balance (opening 0)');
  const exprB = resolveLabelExpression(parseLabelExpression('world=B'), dims);
  const b = computeCashFlow(chart, scopeCashFlowToLabels(chart, ledger2, exprB, 'USD'), '2026-01-01', '2026-12-31', 'USD');
  assert.equal(b.operating.total, 80_000, 'Beta gets only its sale');
  const exprC = resolveLabelExpression(parseLabelExpression('world=C'), dims);
  const c = computeCashFlow(chart, scopeCashFlowToLabels(chart, ledger2, exprC, 'USD'), '2026-01-01', '2026-12-31', 'USD');
  assert.deepEqual([c.operating.total, c.investing.total, c.financing.total, c.unexplained.total, c.netChange], [0, 0, 0, 0, 0], 'a filter that finds nothing is empty, not an error');
});

test('General Ledger: opening balance from earlier entries, running balance by the account\'s side, posted only', async () => {
  const { computeGeneralLedger } = await import('../server/reports/computeReports');
  const gl = computeGeneralLedger(accounts, ledger, '2026-05-01', '2026-05-31', 'bank', undefined, 'USD');
  const bank = gl.accounts[0];
  assert.equal(gl.accounts.length, 1);
  assert.equal(bank.openingBalanceCents, 77700); // the 2025 entry
  assert.equal(bank.periodDebitsCents, 11000 + 50000);
  assert.equal(bank.periodCreditsCents, 1000 + 3000 + 3000 + 20000 + 5000 + 4000);
  assert.equal(bank.endingBalanceCents, 77700 + 25000);
  assert.equal(bank.entries.length, 8); // the draft is left out
  const sales = computeGeneralLedger(accounts, ledger, '2026-01-01', '2026-12-31', 'sales', undefined, 'USD').accounts[0];
  assert.equal(sales.openingBalanceCents, 77700); // income grows with credits
  assert.equal(sales.endingBalanceCents, 77700 + 10000);
});
