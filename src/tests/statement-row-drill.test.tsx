/** The entries behind one account's row on a statement are that account's: never a namesake's, never a draft. */
import './helpers/dom';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProfitAndLossSection } from '../components/ledger/ProfitAndLossAccountRows';
import { BalanceSheetAccountRows } from '../components/ledger/BalanceSheetAccountRows';
import { makeChartAccount } from './fixtures';
import type { Transaction } from '../types';

afterEach(cleanup);
const entry = (id: string, accountId: string, status = 'completed') => ({ id, date: '2026-03-01', status, type: 'actual', totalAmountCents: 100, lines: [{ accountId, accountName: 'Store', amountCents: 100 }] }) as unknown as Transaction;
const transactions = [entry('first', 'a'), entry('second', 'b'), entry('draft', 'a', 'draft')];
const account = { ...makeChartAccount({ id: 'a', code: '1', name: 'Store', type: 'expense' }), balance: 100 };
const shared = { rows: [{ kind: 'account', key: 'a', depth: 0, hasChildren: false, member: account }] as never, subtotals: new Map(), isComparative: false, greenWhen: 'up' as const, formatCurrency: String, collapsedGroups: new Set<string>(), onToggleGroup: () => {}, transactions };
const opened = (rows: (open: (target: { transactions: Transaction[] }) => void) => React.ReactElement) => {
  const seen: string[][] = [];
  render(rows(target => { seen.push(target.transactions.map(t => t.id)); }));
  fireEvent.click(screen.getByText('Store'));
  return seen;
};

test('profit and loss', () => assert.deepEqual(opened(open => <ProfitAndLossSection {...shared} title="Expenses" totalCents={100} priorTotalCents={0} twoColumns={false} drillSign={1} startDate="2026-01-01" endDate="2026-12-31" onDrillDown={open} />), [['first']]));
test('balance sheet', () => assert.deepEqual(opened(open => <BalanceSheetAccountRows {...shared} balances={{ a: 100 }} priorBalances={{}} fallbackCategory="" asOfDate="2026-12-31" onDrillDown={open} />), [['first']]));
