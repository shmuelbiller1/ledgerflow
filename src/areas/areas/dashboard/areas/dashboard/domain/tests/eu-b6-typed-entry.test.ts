/**
 * EU-B6: "paid $40 gas" no longer posts to the first expense account. By hand, in a shekel workspace:
 * - a rule "gas → Fuel": Fuel · ₪40.00 from Bank (rule: Gas);
 * - no rule, "Acme Hosting" filed to Hosting 3 times: Hosting (same as the last 3 times);
 * - nothing known: it asks "Which account…", and posts only after the person chooses;
 * - "#maui" sets Property = Maui house; "@Shell" is the payee; "#nowhere" is said, not dropped.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitsTypedEntry, planTypedEntry, splitTyped } from '../lib/typedEntryPlan';
import { makeChartAccount, makeTransaction } from './fixtures';
import { expenseAccounts } from './helpers/expenseAccounts';
import { formatCurrency } from '../lib/utils';
import type { AutoRule } from '../types';

const accounts = expenseAccounts('office', 'fuel', 'hosting');
const gasRule = { id: 'r1', uid: 'u', name: 'Gas', condition: { descriptionContains: 'gas' }, action: { targetAccountId: 'fuel' }, isActive: true } as unknown as AutoRule;
const nodes = [{ id: 'maui', dimensionId: 'property', description: 'Maui house' }];
const ils = (c: number) => formatCurrency(c, 'ILS');
const base = { amountCents: 4000, isExpense: true, accounts, rules: [] as AutoRule[], history: [], nodes, labelNames: { property: 'Property' }, format: ils, currency: 'ILS' };
const hosting = (n: number) => makeTransaction({ id: `h${n}`, description: 'Acme Hosting', payee: 'Acme Hosting', status: 'completed', totalAmountCents: 4000,
  lines: [{ accountId: 'hosting', accountName: 'Hosting', amountCents: 4000 }, { accountId: 'bank', amountCents: -4000 }] });

test('EU-B6: a bank rule chooses the account; the preview is in shekels', () => {
  const plan = planTypedEntry({ ...base, text: 'paid $40 gas', description: 'gas', rules: [gasRule] });
  assert.deepEqual([plan.question, plan.accountId, plan.because], ['', 'fuel', 'rule: Gas']);
  assert.equal(plan.preview, `Fuel · ${ils(4000)} from Bank`);
  assert.ok(!plan.preview.includes('$'), 'no dollars in a shekel workspace');
});

test("EU-B6: the payee's history, when every earlier entry went to one account", () => {
  const plan = planTypedEntry({ ...base, text: 'paid 40 Acme Hosting', description: 'Acme Hosting', history: [hosting(1), hosting(2), hosting(3)] });
  assert.deepEqual([plan.accountId, plan.because], ['hosting', 'same as the last 3 times']);
});

test('EU-B6: nothing known — it asks, and the chosen account is used', () => {
  const asked = planTypedEntry({ ...base, text: 'paid $40 mystery', description: 'mystery' });
  assert.equal(asked.accountId, undefined, 'never "the first expense account" (Office)');
  assert.match(asked.question, /Which account is "mystery"\?/);
  const chosen = planTypedEntry({ ...base, text: 'paid $40 mystery', description: 'mystery', chosenAccountId: 'office' });
  assert.deepEqual([chosen.question, chosen.accountId, chosen.because], ['', 'office', 'chosen by you']);
});

test('EU-B6: #label and @vendor', () => {
  assert.deepEqual(splitTyped('paid $40 gas #maui @Shell'), { rest: 'paid $40 gas', tags: ['maui'], payee: 'Shell' });
  const plan = planTypedEntry({ ...base, text: 'paid $40 gas #maui #nowhere @Shell', description: 'gas #maui #nowhere @Shell', rules: [gasRule] });
  assert.deepEqual([plan.labels, plan.unknownLabels, plan.payee, plan.description], [{ property: 'maui' }, ['nowhere'], 'Shell', 'gas']);
  assert.equal(plan.preview, `Fuel · Property: Maui house · ${ils(4000)} from Bank`);
});

// The money side (lane B review of EU-B6): never "the first bank account" when there are several. By hand, with a
// Bank, a Chase Checking, a Petty Cash box and an Amex card in a yen workspace:
// - "paid ¥4000 gas" → asks which account the money came from (four candidates, no history);
// - "paid 4000 gas chase" → Chase Checking (its own word in the text); "… amex" → the card; "… cash" → Petty Cash;
// - "… card" with no card account → asks, never the bank; choosing the bank then posts from it;
// - "Acme Hosting" paid twice from Chase → Chase (same account as the last 2 times);
// - income ("received 4000 consulting") is never paid into a card.
const many = [
  ...expenseAccounts('office', 'fuel', 'hosting'),
  makeChartAccount({ id: 'chase', code: '1010', name: 'Chase Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'petty', code: '1020', name: 'Petty Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'amex', code: '2100', name: 'Amex Business Card', type: 'liability', category: 'Credit Card' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Consulting', type: 'income', category: 'Revenue' }),
];
const jpy = (c: number) => formatCurrency(c, 'JPY');
const yenBase = { ...base, amountCents: 4000, accounts: many, format: jpy, currency: 'JPY', rules: [gasRule] };

test('EU-B6 money side: several bank/cash/card accounts and nothing said — it asks', () => {
  const plan = planTypedEntry({ ...yenBase, text: 'paid 4000 gas', description: 'gas' });
  assert.equal(plan.accountId, 'fuel');
  assert.equal(plan.cashAccountId, undefined, 'never the first bank account');
  assert.match(plan.question, /Which account did the money come from\?/);
  assert.deepEqual(plan.moneyAccounts.map(a => a.id), ['bank', 'chase', 'petty', 'amex']);
  assert.equal(plan.preview, `Fuel · ${jpy(4000)} from (choose the account)`);
  const chosen = planTypedEntry({ ...yenBase, text: 'paid 4000 gas', description: 'gas', chosenMoneyAccountId: 'petty' });
  assert.deepEqual([chosen.question, chosen.cashAccountId, chosen.cashBecause], ['', 'petty', 'chosen by you']);
  assert.equal(chosen.preview, `Fuel · ${jpy(4000)} from Petty Cash`);
});

test('EU-B6 money side: the text names the account or its kind', () => {
  const pick = (text: string) => planTypedEntry({ ...yenBase, text, description: 'gas' });
  assert.deepEqual([pick('paid 4000 gas chase').cashAccountId, pick('paid 4000 gas chase').cashBecause], ['chase', 'named in the text']);
  assert.equal(pick('paid 4000 gas amex').cashAccountId, 'amex');
  assert.deepEqual([pick('paid 4000 gas card').cashAccountId, pick('paid 4000 gas card').cashBecause], ['amex', 'the card account']);
  assert.equal(pick('paid 4000 gas cash').cashAccountId, 'petty');
  // "check" names a bank but two are not cash boxes (Bank, Chase Checking): ask which bank
  assert.match(pick('paid 4000 gas by check').question, /Which bank account did the money come from\?/);
});

test('EU-B6 money side: a kind of account the books do not have is asked about, not swapped for the bank', () => {
  const plan = planTypedEntry({ ...base, text: 'paid $40 gas card', description: 'gas', rules: [gasRule] });
  assert.equal(plan.cashAccountId, undefined);
  assert.match(plan.question, /The text says card, but there is no card account/);
  const chosen = planTypedEntry({ ...base, text: 'paid $40 gas card', description: 'gas', rules: [gasRule], chosenMoneyAccountId: 'bank' });
  assert.deepEqual([chosen.question, chosen.cashAccountId], ['', 'bank']);
});

test('EU-B6 money side: one bank account is used and says why; history picks among several', () => {
  const single = planTypedEntry({ ...base, text: 'paid $40 gas', description: 'gas', rules: [gasRule] });
  assert.deepEqual([single.cashAccountId, single.cashBecause], ['bank', 'the only bank or cash account']);
  const fromChase = (n: number) => makeTransaction({ id: `c${n}`, description: 'Acme Hosting', payee: 'Acme Hosting', status: 'completed', totalAmountCents: 4000,
    lines: [{ accountId: 'hosting', amountCents: 4000 }, { accountId: 'chase', amountCents: -4000 }] });
  const plan = planTypedEntry({ ...yenBase, rules: [], text: 'paid 4000 Acme Hosting', description: 'Acme Hosting', history: [fromChase(1), fromChase(2)] });
  assert.deepEqual([plan.accountId, plan.cashAccountId, plan.cashBecause], ['hosting', 'chase', 'same account as the last 2 times']);
});

test('EU-B6 money side: income goes into a bank or cash box, never a card', () => {
  const plan = planTypedEntry({ ...yenBase, rules: [], isExpense: false, text: 'received 4000 consulting', description: 'consulting', chosenAccountId: 'sales' });
  assert.deepEqual(plan.moneyAccounts.map(a => a.id), ['bank', 'chase', 'petty']);
  assert.match(plan.question, /Which account did the money go into\?/);
});

// Codex on #1122: a merchant that shares a word with a money account never overrides the kind the text says.
test('EU-B6 money side: an account name and a different kind in the text — it asks; a payee word never names an account', () => {
  const books = [
    ...expenseAccounts('office', 'fuel'),
    makeChartAccount({ id: 'amazoncard', code: '2110', name: 'Amazon Credit Card', type: 'liability', category: 'Credit Card' }),
    makeChartAccount({ id: 'petty', code: '1020', name: 'Petty Cash', type: 'asset', category: 'Cash' }),
  ];
  const plan = (text: string, extra: Record<string, unknown> = {}) => planTypedEntry({ ...base, accounts: books, rules: [gasRule], text, description: 'gas', ...extra });
  const conflict = plan('paid Amazon 40 gas cash');
  assert.equal(conflict.cashAccountId, undefined, 'never the Amazon card when the text says cash');
  assert.match(conflict.question, /The text names Amazon Credit Card but says cash: which account did the money come from\?/);
  // "@Amazon" is the merchant: with "cash" the cash box is used, and without a kind it asks (bank, card, cash)
  assert.equal(plan('paid 40 gas cash @Amazon').cashAccountId, 'petty');
  const merchant = plan('paid 40 gas @Amazon');
  assert.deepEqual([merchant.payee, merchant.cashAccountId], ['Amazon', undefined]);
  // agreeing name and kind still picks it
  assert.equal(plan('paid 40 gas amazon card').cashAccountId, 'amazoncard');
});

// Codex on #1137: an income account saved as 'revenue' (spreadsheet imports) is an income account, and an
// account chosen for one direction is not used when the entry switches to the other.
test('EU-B6: income saved as "revenue" is offered and used; a choice for the other direction is dropped', () => {
  const books = [...accounts, makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'revenue' })];
  const income = { ...base, accounts: books, isExpense: false, text: 'received 40 consulting', description: 'consulting' };
  assert.equal(fitsTypedEntry(books.find(a => a.id === 'sales'), false), true);
  assert.equal(fitsTypedEntry(books.find(a => a.id === 'office'), false), false);
  assert.deepEqual(planTypedEntry({ ...income, chosenAccountId: 'sales' }).accountId, 'sales');
  const switched = planTypedEntry({ ...income, chosenAccountId: 'office' });
  assert.equal(switched.accountId, undefined, 'the expense account chosen before the switch is not credited');
  assert.match(switched.question, /Which account is "consulting"\?/);
});

// Codex on #1137: a bank rule limited to dates is checked against the entry's date (it used an empty date, so
// no dated rule ever matched), and when the browser holds only part of the entries, history chooses nothing.
test("EU-B6: a dated bank rule applies on the entry's date, and only then", () => {
  const dated = { ...gasRule, id: 'r2', condition: { descriptionContains: 'gas', dateRange: { start: '2026-01-01', end: '2026-12-31' } } } as unknown as AutoRule;
  const inside = planTypedEntry({ ...base, text: 'paid 40 gas', description: 'gas', rules: [dated], date: '2026-06-15' });
  assert.deepEqual([inside.accountId, inside.because], ['fuel', 'rule: Gas']);
  const outside = planTypedEntry({ ...base, text: 'paid 40 gas', description: 'gas', rules: [dated], date: '2027-01-02' });
  assert.equal(outside.accountId, undefined);
});

test('EU-B6: with only part of the entries loaded, the history chooses neither account, and says why', () => {
  const history = [hosting(1), hosting(2), hosting(3)];
  const full = planTypedEntry({ ...base, text: 'paid 40 Acme Hosting', description: 'Acme Hosting', history });
  assert.equal(full.accountId, 'hosting');
  const partial = planTypedEntry({ ...base, text: 'paid 40 Acme Hosting', description: 'Acme Hosting', history, historyIncomplete: true });
  assert.equal(partial.accountId, undefined, 'three loaded entries agreeing prove nothing when others are not loaded');
  assert.match(partial.question, /Which account is "Acme Hosting"\? No rule or history says yet\. Not every earlier entry is loaded, so their accounts are not used\./);
  // a rule still decides: it does not depend on the history
  const ruled = planTypedEntry({ ...base, text: 'paid 40 gas', description: 'gas', rules: [gasRule], history, historyIncomplete: true });
  assert.equal(ruled.accountId, 'fuel');
});
