/**
 * AI #1 on #1349 (issue comments 7689260139, 7696403127): budgets by label were matched through the shared-name
 * rule's first match. "House 1" is P1's name and P3's alias, so a budget saved as "House 1" became P1's budget and
 * P1's variance. Now a budget whose label is a name two values share is credited to neither: Profit by Label lists
 * it as not attributed, with the reason and the values it could mean, and leaves it out of the budget total.
 *
 * Worked figures, each budget for January only (the report runs from 1 January to today, so one month each):
 *   actual net income  P1 9,340   P3 3,000                      total 12,340
 *   budgets            P1 1,000 (saved by id)  P3 2,000 (saved as "Beach house", P3's own name)
 *                      "House 1" 5,000 — P1's name and P3's alias: not attributed
 *   budgeted result    P1 1,000   P3 2,000                      total 3,000   (before: P1 6,000, total 8,000)
 *   vs budget          P1 8,340   P3 1,000                      total 9,340   (before: P1 3,340)
 * In USD (cents) and in JPY (no minor unit), so a scale slip in either shows.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { profitByLabel } from '../server/reports/byLabel';
import LabelProfitReportView from '../components/reporting/LabelProfitReportView';
import { budgetedResult, budgetValueKey, unattributedBudgets } from '../lib/budgetByLabel';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { getSupabase } from '../lib/db/client';
import { formatCurrency, getLocalDateISO } from '../lib/utils';
import type { Budget, DimensionNode, Transaction } from '../types';

globalThis.ResizeObserver = window.ResizeObserver;

const year = getLocalDateISO().slice(0, 4);
const accounts = [
  makeChartAccount({ id: 'cash', name: 'Cash', type: 'asset' }),
  makeChartAccount({ id: 'rent-in', name: 'Rent received', type: 'income', code: '4000' }),
];
const nodes = [
  { id: 'P1', dimensionId: 'property', description: 'House 1' },
  { id: 'P3', dimensionId: 'property', description: 'Beach house', aliases: ['House 1'] },
] as DimensionNode[];
const CURRENCIES = [['USD', 100], ['JPY', 1]] as const;

const books = (minor: number) => {
  const rent = (id: string, property: string, major: number) => ({ id, workspaceId: 'w', date: `${year}-01-02`, description: id, status: 'completed', type: 'actual',
    lines: [{ accountId: 'cash', amountCents: major * minor }, { accountId: 'rent-in', amountCents: -major * minor, dimensions: { property } }] }) as unknown as Transaction;
  const budget = (id: string, value: string, major: number) => ({ id, uid: 'u', targetId: 'rent-in', targetType: 'account', period: 'monthly', amountCents: major * minor,
    startDate: `${year}-01-01`, endDate: `${year}-01-31`, createdAt: '', metadata: { label: { dimensionId: 'property', value } } }) as unknown as Budget & { metadata?: unknown };
  return {
    transactions: [rent('p1-rent', 'P1', 9_340), rent('p3-rent', 'P3', 3_000)],
    budgets: [budget('b-p1', 'P1', 1_000), budget('b-beach', 'Beach house', 2_000), budget('b-shared', 'House 1', 5_000)],
  };
};

describe('AI #1 on #1349: a budget saved under a shared name is credited to no value', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  for (const [currency, minor] of CURRENCIES) {
    test(`the budget arithmetic: "House 1" is not P1's budget, and is listed with the values it could mean (${currency})`, () => {
      const { budgets } = books(minor);
      const input = { budgets, accounts, dimensionId: 'property', start: `${year}-01-01`, end: `${year}-03-31`, nodes };
      assert.equal(budgetValueKey('House 1', 'property', nodes), null, 'a shared name means no single value');
      assert.equal(budgetValueKey('P3', 'property', nodes), 'p3', 'an id beats the name rule');
      assert.equal(budgetedResult({ ...input, value: 'P1' }), 1_000 * minor, 'P1: only the budget saved by its id (was 6,000)');
      assert.equal(budgetedResult({ ...input, value: 'P3' }), 2_000 * minor, "P3: the budget saved under its own unique name");
      assert.equal(budgetedResult({ ...input, value: 'House 1' }), 0, 'a column keyed by the shared name gets no budget either');
      assert.deepEqual(unattributedBudgets(input).map(u => [u.value, u.cents, u.candidates.map(n => n.id)]), [['House 1', 5_000 * minor, ['P1', 'P3']]]);
    });

    test(`on screen: P1's budget and variance leave "House 1" out, and the screen says why (${currency})`, async () => {
      const ws = setComponentWorkspace('owner');
      useAuthStore.setState({ workspaces: [{ ...ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] });
      const { transactions, budgets } = books(minor);
      useLedgerStore.setState({ dimensionNodes: nodes as never, budgets: budgets as never, accounts: accounts as never });
      const report = profitByLabel(accounts, transactions, 'property', `${year}-01-01`, getLocalDateISO(), 'USD');
      globalThis.fetch = (async () => new Response(JSON.stringify(report), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
      render(<LabelProfitReportView />);
      const money = (...majors: number[]) => majors.map(m => formatCurrency(m * minor, currency)).join('');
      await waitFor(() => assert.ok(screen.getByRole('columnheader', { name: 'House 1' })));
      assert.ok(screen.getByRole('columnheader', { name: 'Beach house' }));
      const row = (name: string) => screen.getByRole('rowheader', { name }).parentElement!.textContent || '';
      assert.equal(row('Net income'), `Net income${money(9_340, 3_000, 12_340)}`);
      assert.equal(row('Budgeted result'), `Budgeted result${money(1_000, 2_000, 3_000)}`, 'P1 1,000, never 6,000; the total leaves the shared budget out');
      assert.equal(row('Net income vs budget'), `Net income vs budget${money(8_340, 1_000, 9_340)}`);
      const note = screen.getByTestId('label-budget-unattributed').textContent || '';
      assert.match(note, /not attributed to any value \(not in the total\)/);
      assert.ok(note.includes(`“House 1” ${formatCurrency(5_000 * minor, currency)} (House 1, Beach house)`), note);
    });
  }
});
