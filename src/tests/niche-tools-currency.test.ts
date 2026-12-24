/**
 * #1081: the niche tools are money maths, and they were written for two-decimal dollars. Each of
 * these worked out money by dividing minor units by 100 (and multiplying back for display), which
 * draws a yen book's figures at a hundredth of their size and miscalculates a KWD book by a tenth.
 * The figures below are the same books in three currencies: the ratio must not move.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { LOAN_AMORTIZATION_ALGO, SUBSCRIPTION_AUDIT_ALGO, DEDUCTION_FINDER_ALGO, PROPERTY_PNL_ALGO } from '../lib/algorithms/niche-tools';
import { FENWICK_TIME_TRAVEL_ALGO } from '../lib/algorithms/fenwick';
import { detectRecurrences } from '../lib/algorithms/recurrence';
import { PARETO_ANALYSIS_ALGO } from '../lib/algorithms/pareto-analysis';
import type { ChartAccount, Transaction } from '../types';

const ctxFor = (currency: string, transactions: Transaction[] = [], accounts: ChartAccount[] = []) =>
  buildAlgorithmContext(transactions, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, currency);

const label = (result: ReturnType<typeof LOAN_AMORTIZATION_ALGO.compute>, name: string) =>
  String(result.metrics.find(m => m.label === name)?.value ?? '');

test('the amortization schedule states its figures in the book currency, not dollars by default', () => {
  for (const currency of ['USD', 'JPY', 'KWD']) {
    const result = LOAN_AMORTIZATION_ALGO.compute(ctxFor(currency), { principal: 400_000, annualRate: 6.5, termYears: 30 });
    const payment = label(result, 'Monthly Payment');
    // each book prints its own unit: the dollar sign is for dollars only
    const symbol = currency === 'USD' ? '$' : currency === 'JPY' ? '¥' : 'KWD';
    assert.ok(payment.includes(symbol), `${currency}: expected ${symbol} in ${payment}`);
    if (currency !== 'USD') assert.ok(!payment.includes('$'), `${currency}: no dollar sign — ${payment}`);
    // ...and its own decimal places: 0 for yen, 3 for dinars, 2 for dollars
    const decimals = currency === 'JPY' ? 0 : currency === 'KWD' ? 3 : 2;
    const fraction = (payment.split('.')[1] || '').replace(/\D/g, '');
    assert.equal(fraction.length, decimals, `${currency}: ${decimals} decimal places in ${payment}`);
  }
});

test('the loan principal is not fixed to a 100-minor-unit currency', () => {
  // A ¥40,000,000 loan (40,000,000 minor units) and a $400,000 one are the same "400,000" to the
  // person; the schedule must scale by the book's own minor units, not assume cents.
  const yen = LOAN_AMORTIZATION_ALGO.compute(ctxFor('JPY'), { principal: 40_000_000, annualRate: 6.5, termYears: 30 });
  const dollars = LOAN_AMORTIZATION_ALGO.compute(ctxFor('USD'), { principal: 400_000, annualRate: 6.5, termYears: 30 });
  const yenPayment = Number(label(yen, 'Monthly Payment').replace(/[^\d.]/g, ''));
  const dollarPayment = Number(label(dollars, 'Monthly Payment').replace(/[^\d.]/g, ''));
  assert.ok(Math.abs(yenPayment / dollarPayment - 100) < 1, `¥${yenPayment} should be ~100× $${dollarPayment}`);
});

test('the subscription audit charts the book\'s own major units', () => {
  const accounts: ChartAccount[] = [{ id: 'exp', type: 'expense', category: 'Expense', name: 'Expense' } as ChartAccount];
  const tx = (month: string, cents: number): Transaction => ({ id: month, date: `2026-${month}-01`, description: 'Acme SaaS', status: 'completed', type: 'expense', payee: 'Acme SaaS', totalAmountCents: cents, lines: [{ accountId: 'exp', amountCents: cents }] } as unknown as Transaction);
  const yen = SUBSCRIPTION_AUDIT_ALGO.compute(ctxFor('JPY', [tx('10', 1_000_000), tx('11', 1_000_000), tx('12', 1_000_000)], accounts), {});
  const chart = (yen.charts?.[0]?.data ?? []) as Array<{ payee: string; AnnualEst: number }>;
  assert.equal(chart[0].AnnualEst, 12_000_000, '¥12,000,000 a year is 12,000,000, not 120,000');
  assert.match(String(yen.charts?.[0]?.config && (yen.charts[0].config as { yKeys: Array<{ name: string }> }).yKeys[0].name), /JPY/);
});

test('deductible-expense savings are a share of the amount, in the book\'s minor units', () => {
  const accounts: ChartAccount[] = [{ id: 'exp', type: 'expense', category: 'Expense', name: 'Expense' } as ChartAccount];
  const tx: Transaction = { id: '1', date: '2026-03-01', status: 'completed', type: 'expense', description: 'Office software', totalAmountCents: 1_000_000, lines: [{ accountId: 'exp', amountCents: 1_000_000 }] } as unknown as Transaction;
  const result = DEDUCTION_FINDER_ALGO.compute(ctxFor('KWD', [tx], accounts), { taxRate: 25 });
  const savings = String(result.metrics.find(m => m.label === 'Tax at 25% on them')?.value);
  // 25% of KWD 1,000.000 is KWD 250.000 — a tenth of the amount in a three-decimal book, not a quarter of 10
  assert.match(savings, /250/);
  assert.ok(!savings.includes('$'));
});

test('costs before tax come from the cost accounts, not from words in the text', () => {
  const accounts = [{ id: 'exp', type: 'expense', name: 'Wages' }, { id: 'fund', type: 'equity', name: 'Owner draw' }, { id: 'bank', type: 'asset', category: 'Cash', name: 'Bank' }] as unknown as ChartAccount[];
  const pay = (id: string, account: string, description: string, cents: number) => ({ id, date: '2026-03-01', status: 'completed', description, totalAmountCents: cents, lines: [{ accountId: account, amountCents: cents }, { accountId: 'bank', amountCents: -cents }] }) as unknown as Transaction;
  // it used to count the draw (its text says "rent") and miss the wages (no known word)
  const result = DEDUCTION_FINDER_ALGO.compute(ctxFor('USD', [pay('1', 'exp', 'March payday', 40_000), pay('2', 'fund', 'rent for my home', 90_000)], accounts), { taxRate: 25 });
  assert.deepEqual(result.metrics.map(m => m.value), ['$400.00', 1, '$100.00']);
  assert.match(result.insights![0], /deductible only in part or not at all/);
});

test('the property valuation divides NOI by the cap rate without assuming cents', () => {
  const accounts: ChartAccount[] = [{ id: 'inc', type: 'income', category: 'Revenue', name: 'Revenue' } as ChartAccount];
  const rent: Transaction = { id: '1', date: '2026-03-01', status: 'completed', project: 'Main St', totalAmountCents: 3_300_000, lines: [{ accountId: 'inc', amountCents: -3_300_000 }] } as unknown as Transaction;
  const result = PROPERTY_PNL_ALGO.compute(ctxFor('JPY', [rent], accounts), { targetCapRate: 10 });
  const value = String(result.metrics.find(m => m.label === 'Est. Portfolio Value')?.value);
  // NOI ¥3,300,000 at a 10% cap rate is ¥33,000,000
  assert.match(value.replace(/[,\s]/g, ''), /33000000/);
});

const cashAndExpense = [
  { id: 'bank', type: 'asset', category: 'Cash', role: 'cash', name: 'Operating Bank' },
  { id: 'inc', type: 'income', category: 'Revenue', name: 'Revenue' },
  { id: 'exp', type: 'expense', category: 'Expense', name: 'Expense' },
] as unknown as ChartAccount[];

test('the cash timeline takes expenses away and charts the book\'s own units', () => {
  const entries = [
    { id: '1', date: '2026-03-01', status: 'completed', totalAmountCents: 50_000, lines: [{ accountId: 'bank', amountCents: 50_000 }, { accountId: 'inc', amountCents: -50_000 }] },
    { id: '2', date: '2026-03-02', status: 'completed', totalAmountCents: 20_000, lines: [{ accountId: 'exp', amountCents: 20_000 }, { accountId: 'bank', amountCents: -20_000 }] },
  ] as unknown as Transaction[];
  const result = FENWICK_TIME_TRAVEL_ALGO.compute(ctxFor('JPY', entries, cashAndExpense), { targetDayIndex: 2 });
  assert.match(String(result.metrics.find(m => m.label === 'Change in cash by day 2')?.value), /30,000/, 'adding totals up gave 70,000');
  assert.deepEqual((result.charts?.[0]?.data as Array<{ balance: number }>).map(d => d.balance), [50_000, 30_000], 'not divided by 100');
});

test('an old euro entry with no stored home amount counts in yen in the tools', () => {
  // 100.00 euros at 160 is 16,000 yen; the oldest entries stored a total of 10,000, the euro cents
  const euro = (id: string, date: string) => ({ id, date, status: 'completed', type: 'expense', payee: 'Acme SaaS', description: 'Acme SaaS', currency: 'EUR', exchangeRate: 160, totalAmountCents: 10_000,
    lines: [{ accountId: 'exp', amountCents: 10_000 }, { accountId: 'bank', amountCents: -10_000 }] }) as unknown as Transaction;
  const entries = [euro('1', '2026-10-01'), euro('2', '2026-11-01'), euro('3', '2026-12-01')];
  const audit = SUBSCRIPTION_AUDIT_ALGO.compute(ctxFor('JPY', entries, cashAndExpense), {});
  assert.equal((audit.charts?.[0]?.data as Array<{ AnnualEst: number }>)[0].AnnualEst, 192_000);
  assert.equal(detectRecurrences(entries, 'JPY')[0]?.medianAmount, 16_000);
});

test('the 80/20 tool applies an exchange rate once', () => {
  const entry = { id: '1', date: '2026-03-01', status: 'completed', payee: 'Acme', description: 'Acme', currency: 'USD', exchangeRate: 3.7, totalAmountCents: 37_000,
    lines: [{ accountId: 'exp', amountCents: 10_000, baseAmountCents: 37_000 }, { accountId: 'bank', amountCents: -10_000, baseAmountCents: -37_000 }] } as unknown as Transaction;
  const result = PARETO_ANALYSIS_ALGO.compute(ctxFor('ILS', [entry], cashAndExpense), { analyzeRevenue: 0 });
  assert.equal((result.charts?.[0]?.data as Array<{ Volume: number }>)[0].Volume, 370, 'applied twice it was 1,369');
});
