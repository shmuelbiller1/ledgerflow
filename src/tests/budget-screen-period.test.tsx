/** The Budgets screen compares a budget with the spending of the same period, never of the whole history. */
import './helpers/dom';
import test, { afterEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen } from '@testing-library/react';
import BudgetManager from '../components/planning/BudgetManager';
import { budgetNow } from '../lib/availableBudget';
import type { SavedBudget } from '../lib/budgetActual';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [makeChartAccount({ id: 'paper', name: 'Paper', type: 'expense' }), makeChartAccount({ id: 'fees', name: 'Course fees', type: 'income' }), makeChartAccount({ id: 'cash', name: 'Cash', type: 'asset' })];
const entry = (id: string, date: string, accountId: string, cents: number, more: object = {}) => makeTransaction({ id, date, totalAmountCents: Math.abs(cents),
  lines: [{ accountId, amountCents: cents, ...more }, { accountId: 'cash', amountCents: -cents }] });
const budget = (more: Partial<SavedBudget> = {}) => ({ id: 'b', uid: 'u', targetType: 'account', targetId: 'paper', period: 'monthly', amountCents: 10_000, startDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', ...more }) as SavedBudget;
const today = '2026-12-20';
const now = (b: SavedBudget, transactions: ReturnType<typeof entry>[], homeCurrency = 'USD') => budgetNow({ budget: b, accounts, transactions, today, homeCurrency });

describe('one budget, one period', () => {
  const spending = [entry('oct', '2026-10-03', 'paper', 9_000), entry('nov', '2026-11-30', 'paper', 8_000), entry('dec', '2026-12-01', 'paper', 3_000), entry('back', '2026-12-05', 'paper', -500)];
  test('a month counts that month, less what came back', () => {
    assert.deepEqual([now(budget(), spending)?.spentCents, now(budget(), spending)?.budgetCents, now(budget(), spending)?.period], [2_500, 10_000, 'December 2026']);
  });
  test('a quarter, a year, and a budget made for one month', () => {
    assert.equal(now(budget({ period: 'quarterly' }), spending)?.spentCents, 19_500);
    assert.equal(now(budget({ period: '2026' }), spending)?.spentCents, 19_500);
    assert.deepEqual([now(budget({ period: '2026-10' }), spending)?.spentCents, now(budget({ period: '2026-10' }), spending)?.budgetCents], [9_000, 10_000]);
  });
  test('one that starts later shows its first period with nothing spent', () => {
    assert.deepEqual([now(budget({ startDate: '2027-02-01' }), spending)?.spentCents, now(budget({ startDate: '2027-02-01' }), spending)?.period], [0, 'February 2027']);
  });
  test('income counts as earned, not as a negative', () => {
    assert.equal(now(budget({ targetId: 'fees' }), [entry('sale', '2026-12-02', 'fees', -7_000)])?.spentCents, 7_000);
  });
  test('the entries are looked up once, not searched again for every entry counted', () => {
    const many = [...spending];
    many.find = () => { throw new Error('searched the whole list'); };
    assert.equal(now(budget(), many)?.spentCents, 2_500);
  });
  test('an account that is not there gives no figure', () => {
    assert.equal(now(budget({ targetId: 'gone' }), spending), null);
    assert.equal(now(budget({ targetId: '' }), spending), null);
  });
  test('a label budget counts only that label in that month', () => {
    const tagged = budget({ metadata: { label: { dimensionId: 'project', value: 'Alpha' } } } as never);
    assert.equal(now(tagged, [entry('a', '2026-12-02', 'paper', 4_000, { dimensions: { project: 'Alpha' } }), entry('b', '2026-12-03', 'paper', 6_000, { dimensions: { project: 'Beta' } }), entry('c', '2026-11-03', 'paper', 1_000, { dimensions: { project: 'Alpha' } })])?.spentCents, 4_000);
  });
});

describe('on the screen', () => {
  afterEach(() => { cleanup(); mock.timers.reset(); });
  test('last month is not counted, the period is named, and exactly used up is not over', () => {
    mock.timers.enable({ apis: ['Date'], now: new Date(`${today}T12:00:00Z`) });
    setComponentWorkspace('owner', 'JPY');
    markComponentCollectionsLoaded('budgets', 'accounts', 'transactions');
    useLedgerStore.setState({ accounts, budgets: [budget()], transactions: [entry('nov', '2026-11-30', 'paper', 8_000), entry('dec', '2026-12-01', 'paper', 10_000)] } as never);
    render(<BudgetManager />);
    assert.ok(screen.getByText('Every month · December 2026'));
    assert.equal(screen.getByText('Spent').nextElementSibling?.textContent, '¥10,000');
    assert.ok(screen.getByText('100.0% used'));
    assert.ok(screen.getByText('Left: ¥0'));
    assert.equal(screen.queryByText('Over budget'), null);
  });
  test('a budget of nothing that was spent from is over, without a made-up percentage', () => {
    mock.timers.enable({ apis: ['Date'], now: new Date(`${today}T12:00:00Z`) });
    setComponentWorkspace('owner', 'JPY');
    markComponentCollectionsLoaded('budgets', 'accounts', 'transactions');
    useLedgerStore.setState({ accounts, budgets: [budget({ amountCents: 0 })], transactions: [entry('dec', '2026-12-01', 'paper', 700)] } as never);
    render(<BudgetManager />);
    assert.ok(screen.getByText('Over budget'));
    assert.ok(screen.getByText('Over by ¥700'));
    assert.equal(screen.queryByText(/% used/), null);
  });
});
