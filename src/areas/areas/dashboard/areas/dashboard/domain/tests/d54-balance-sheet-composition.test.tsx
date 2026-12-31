/**
 * D-54: the balance sheet composition chart (src/lib/balanceSheetComposition.ts, BalanceSheetComposition.tsx).
 *
 * Hand-worked USD books (cents), as on 31 Dec 2026:
 *   assets   cash: bank A 6,000.00 + bank B 4,000.00                 = Cash          1,000,000
 *            equipment 8,000.00 − accumulated depreciation 1,200.00   = Fixed assets    680,000
 *            receivables 2,500.50                                     = Receivables     250,050
 *            suspense 99.99 (no category)                             = Other assets      9,999
 *            total 1,000,000 + 680,000 + 250,050 + 9,999              =               1,940,049
 *   claims   loan 6,000.00 (Debt) 600,000 · payables 1,500.25 150,025 · VAT 439.24 (Tax) 43,924
 *            capital 10,000.00 (Equity) 1,000,000 · profit to date 1,461.00 146,100
 *            total 600,000 + 150,025 + 43,924 + 1,000,000 + 146,100   =               1,940,049
 * Hand-worked KWD books (fils, three decimals):
 *   assets   bank 1.234 + overdraft −2.000 = Cash −0.766 (−766, below zero: table only) · receivables 5.555 (5,555)
 *            total −766 + 5,555 = 4,789
 *   claims   payables 0.789 (789) · capital 5.000 (5,000) · loss to date −1.000 (−1,000) · total 4,789
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { balanceSheetComposition, drawableGroups, EQUITY_GROUP, NOT_APPLIED, OTHER_ASSETS, PROFIT_TO_DATE } from '../lib/balanceSheetComposition';
import BalanceSheetComposition from '../components/ledger/BalanceSheetComposition';
import type { ServerBalanceSheetData } from '../hooks/useFinancialReporting';
import { makeChartAccount } from './fixtures';

globalThis.ResizeObserver = window.ResizeObserver; // recharts measures its box
afterEach(cleanup);

const usAccounts = [
  makeChartAccount({ id: 'bankA', name: 'Bank A', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'bankB', name: 'Bank B', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'equip', name: 'Equipment', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'accdep', name: 'Accumulated depreciation', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'ar', name: 'Receivables', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'suspense', name: 'Suspense', type: 'asset', category: undefined }),
  makeChartAccount({ id: 'loan', name: 'Loan', type: 'liability', category: 'Debt' }),
  makeChartAccount({ id: 'ap', name: 'Payables', type: 'liability', category: 'Payables' }),
  makeChartAccount({ id: 'vat', name: 'VAT payable', type: 'liability', category: 'Tax' }),
  makeChartAccount({ id: 'capital', name: 'Capital', type: 'equity', category: 'Equity' }),
];
const usBooks: ServerBalanceSheetData = {
  assets: { bankA: 600000, bankB: 400000, equip: 800000, accdep: -120000, ar: 250050, suspense: 9999 },
  liabilities: { loan: 600000, ap: 150025, vat: 43924 },
  equity: { capital: 1000000 },
  totalAssets: 1940049, totalLiabilities: 793949, totalEquity: 1000000, netIncome: 146100, totalClaims: 1940049, isBalanced: true,
};
const kwAccounts = [
  makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'overdraft', name: 'Overdraft', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', name: 'Receivables', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'ap', name: 'Payables', type: 'liability', category: 'Payables' }),
  makeChartAccount({ id: 'capital', name: 'Capital', type: 'equity', category: 'Equity' }),
];
const kwBooks: ServerBalanceSheetData = {
  assets: { bank: 1234, overdraft: -2000, ar: 5555 }, liabilities: { ap: 789 }, equity: { capital: 5000 },
  totalAssets: 4789, totalLiabilities: 789, totalEquity: 5000, netIncome: -1000, totalClaims: 4789, isBalanced: true,
};
const shape = (groups: ReturnType<typeof balanceSheetComposition>['assets']) => groups.map(group => [group.category, group.cents, group.accounts]);

describe('D-54 the groups add back to the statement', () => {
  test('USD: assets by category, largest first; a contra account nets inside its group; no category → other', () => {
    const c = balanceSheetComposition(usBooks, usAccounts);
    assert.deepEqual(shape(c.assets), [['Cash', 1000000, 2], ['Fixed Assets', 680000, 2], ['Receivables', 250050, 1], [OTHER_ASSETS, 9999, 1]]);
    assert.equal(c.assetsTotal, usBooks.totalAssets);
  });
  test('USD: the other side is the liabilities by category, then equity, then profit to date', () => {
    const c = balanceSheetComposition(usBooks, usAccounts);
    assert.deepEqual(shape(c.claims), [['Debt', 600000, 1], ['Payables', 150025, 1], ['Tax', 43924, 1], [EQUITY_GROUP, 1000000, 1], [PROFIT_TO_DATE, 146100, 0]]);
    assert.equal(c.claimsTotal, usBooks.totalClaims);
  });
  test('KWD: an overdrawn cash group and a loss stay in the figures; the circle leaves them out', () => {
    const c = balanceSheetComposition(kwBooks, kwAccounts);
    assert.deepEqual(shape(c.assets), [['Receivables', 5555, 1], ['Cash', -766, 2]]);
    assert.deepEqual(shape(c.claims), [['Payables', 789, 1], [EQUITY_GROUP, 5000, 1], [PROFIT_TO_DATE, -1000, 0]]);
    assert.deepEqual([c.assetsTotal, c.claimsTotal], [4789, 4789]);
    assert.deepEqual(drawableGroups(c.assets).leftOut.map(group => group.category), ['Cash']);
    assert.deepEqual(drawableGroups(c.claims).drawn.map(group => group.category), ['Payables', EQUITY_GROUP]);
  });
  test('zero balances, unknown accounts and broken numbers do not make groups', () => {
    const c = balanceSheetComposition({ ...usBooks, assets: { bankA: 0, ghost: 500, bad: Number.NaN }, liabilities: {}, equity: {}, netIncome: 0 }, usAccounts);
    assert.deepEqual(shape(c.assets), [[OTHER_ASSETS, 500, 1]]);
    assert.deepEqual(c.claims, []);
  });

  // Codex on #1170. Cash-basis JPY books: Cash ¥500,000 = Payables ¥100,000 + paid, not yet applied ¥20,000
  // + Capital ¥300,000 + profit ¥80,000. The server adds the unapplied payments to the claims total but not to the
  // liability accounts, so the chart must add them as their own group to come back to ¥500,000.
  test('cash basis: payments not yet applied are their own claims group, so the side adds back to the total', () => {
    const cashBooks: ServerBalanceSheetData = {
      assets: { bank: 500000 }, liabilities: { ap: 100000 }, equity: { capital: 300000 }, notApplied: 20000,
      totalAssets: 500000, totalLiabilities: 120000, totalEquity: 300000, netIncome: 80000, totalClaims: 500000, isBalanced: true,
    };
    const c = balanceSheetComposition(cashBooks, kwAccounts);
    assert.deepEqual(shape(c.claims), [['Payables', 100000, 1], [NOT_APPLIED, 20000, 0], [EQUITY_GROUP, 300000, 1], [PROFIT_TO_DATE, 80000, 0]]);
    assert.equal(c.claimsTotal, cashBooks.totalClaims);
    assert.equal(c.assetsTotal, cashBooks.totalAssets);
    assert.equal(balanceSheetComposition({ ...cashBooks, notApplied: 0 }, kwAccounts).claims.some(group => group.category === NOT_APPLIED), false, 'none when nothing is unapplied');
  });
});

describe('D-54 on the balance sheet', () => {
  test('closed until opened; open, both sides list their groups with the statement totals', () => {
    render(<BalanceSheetComposition data={usBooks} accounts={usAccounts} asOfDate="2026-12-31" currency="USD" />);
    assert.equal(screen.queryByRole('region', { name: 'What the business owns' }), null);
    const details = screen.getByText('Composition chart').closest('details')!;
    details.open = true;
    fireEvent(details, new window.Event('toggle'));
    const owns = screen.getByRole('region', { name: 'What the business owns' });
    fireEvent.click(within(owns).getByRole('button', { name: 'Table' }));
    for (const text of ['Cash', '$10,000.00', 'Fixed assets', '$6,800.00', 'Receivables', '$2,500.50', 'Other assets', '$99.99']) assert.ok(owns.textContent?.includes(text), text);
    assert.equal(screen.getByTestId('bs-composition-assets-total').textContent, 'Total $19,400.49');
    const claims = screen.getByRole('region', { name: 'What it owes, and its equity' });
    fireEvent.click(within(claims).getByRole('button', { name: 'Table' }));
    for (const text of ['Debt', '$6,000.00', 'Tax', '$439.24', 'Equity', '$10,000.00', 'Profit to date', '$1,461.00']) assert.ok(claims.textContent?.includes(text), text);
    assert.equal(screen.getByTestId('bs-composition-claims-total').textContent, 'Total $19,400.49');
    assert.equal(screen.queryByRole('note'), null, 'nothing below zero in these books');
  });

  test('KWD: the overdrawn cash and the loss are named under the chart, in fils to three decimals', () => {
    render(<BalanceSheetComposition data={kwBooks} accounts={kwAccounts} asOfDate="2026-12-31" currency="KWD" />);
    const details = screen.getByText('Composition chart').closest('details')!;
    details.open = true;
    fireEvent(details, new window.Event('toggle'));
    const notes = screen.getAllByRole('note').map(note => note.textContent || '');
    assert.equal(notes.length, 2);
    assert.match(notes[0], /Cash .*0\.766/);
    assert.match(notes[1], /Profit to date .*1\.000/);
    assert.match(screen.getByTestId('bs-composition-assets-total').textContent || '', /4\.789/);
  });
});
