/** LB-14 (#1513): a foreign entry's stored total is in the books' currency, its lines in its own; each place shows the right one. */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import DrillDownModal from '../components/layout/DrillDownModal';
import SplitEditor from '../components/transactions/SplitEditor';
import { useLedgerData } from '../hooks/useLedgerData';
import { createImportActions } from '../hooks/transactionActions/importActions';
import { DUPLICATE_DETECTION_ALGO } from '../lib/algorithms/duplicate-detection';
import { IntercompanyEliminationEngine } from '../lib/intercompanyElimination';
import { formatCurrency } from '../lib/moneyFormat';
import { receiptToRecord } from '../lib/receiptIngestion';
import { scheduleMoney } from '../lib/recurringBills';
import { baseAbsoluteTotal } from '../lib/txFilters';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { evaluateRuleCondition } from '../lib/rulesEngine';
import { aiService } from '../services/aiService';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Transaction } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';

const originalRead = aiService.parseReceipt, originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); aiService.parseReceipt = originalRead; globalThis.fetch = originalFetch; });

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Operating Bank', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'exp', name: 'Office Supplies', type: 'expense', category: 'Expenses' }),
];
/** 100.00 euros at 1.1 in dollar books, as the posting check stores it. */
const euroEntry = (id: string): Transaction => makeTransaction({ id, description: 'Harbour Print', date: '2026-11-10', currency: 'EUR', exchangeRate: 1.1, totalAmountCents: 11_000,
  lines: [{ accountId: 'exp', accountName: 'Office Supplies', amountCents: 10_000 }, { accountId: 'bank', accountName: 'Operating Bank', amountCents: -10_000 }] } as never);

describe('a 100.00 euro entry worth 110.00 dollars', () => {
  test('the posting check stores the total in dollars, as these tests assume', async () => {
    const stored = await TransactionValidator.validateAndPrepare({ ...euroEntry('a'), workspaceId: 'ws', totalAmountCents: 1 }, {
      workspaceId: 'ws', user: { uid: 'u' }, wsData: { currency: 'USD' } as never, db: {} as never,
      accountsMap: new Map(accounts.map(a => [a.id, { workspaceId: 'ws', name: a.name }])),
    });
    assert.equal(stored.totalAmountCents, 11_000);
  });

  test('the split editor works in the euros of its lines', () => {
    setComponentWorkspace('owner', 'USD');
    render(<SplitEditor transaction={{ ...euroEntry('a'), lines: euroEntry('a').lines.slice(0, 1) }} accounts={accounts} projects={[]} onSave={() => {}} onClose={() => {}} />);
    assert.match(document.body.textContent || '', /€100\.00/);
    assert.match(document.body.textContent || '', /100\.0%/);
    assert.equal(screen.queryByText(/Discrepancy/), null);
  });

  test('the split editor takes a normal entry with both sides as balanced', () => {
    setComponentWorkspace('owner', 'USD');
    let saved = 0;
    render(<SplitEditor transaction={euroEntry('a')} accounts={accounts} projects={[]} onSave={() => { saved++; }} onClose={() => {}} />);
    assert.equal(screen.queryByText(/Discrepancy/), null);
    fireEvent.click(screen.getByRole('button', { name: /Apply|Commit|Save/ }));
    assert.equal(saved, 1);
  });

  test('the rate is not applied a second time to the stored total', () => {
    const [entry] = LedgerEngine.normalize([euroEntry('a')]);
    assert.equal(entry._normalized.absAmount, 110);
  });

  test('a rule limit in euros is held against the euros', () => {
    const rule = { condition: { exactAmount: 100 } } as never;
    assert.equal(evaluateRuleCondition(rule, euroEntry('a'), 'USD'), true);
  });

  test('a drill-down on one account shows dollars', () => {
    setComponentWorkspace('owner', 'USD');
    render(<DrillDownModal isOpen onClose={() => {}} accountName="Office Supplies" transactions={[euroEntry('a')]} formatCurrency={c => formatCurrency(c, 'USD')} />);
    assert.match(document.body.textContent || '', /\$110\.00/);
  });

  test('two of them are 110.00 dollars at risk of being paid twice, however old their stored total is', () => {
    const result = DUPLICATE_DETECTION_ALGO.compute({ transactions: [{ ...euroEntry('a'), totalAmountCents: 10_000 }, euroEntry('b')], accounts, reportingCurrency: 'USD' } as never, { timeWindowDays: 3 });
    assert.match(JSON.stringify(result), /\$110\.00/);
  });

  test('yen books take a euro expense at its rate, in whole yen', () => {
    const yen = { ...euroEntry('a'), exchangeRate: 160, totalAmountCents: 16_000 };
    const summary = IntercompanyEliminationEngine.generateConsolidatedSummary([yen], () => false, l => l.accountId === 'exp', 'JPY');
    assert.equal(summary.consolidatedExpenseCents, 16_000);
  });
});

test('a schedule is in the currency of the invoice, bill or estimate it copies', () => {
  assert.deepEqual(scheduleMoney({ estimateTemplate: { currency: 'EUR', exchangeRate: 1.1 } } as never, 'USD'), { currency: 'EUR', exchangeRate: 1.1 });
  const rule = { template: { description: 'Bill' }, billTemplate: { currency: 'EUR', exchangeRate: 1.1 } } as never;
  assert.deepEqual(scheduleMoney(rule, 'USD'), { currency: 'EUR', exchangeRate: 1.1 });
  assert.equal(scheduleMoney({ template: {} } as never, 'ILS').currency, 'ILS');
});

test('a receipt being recorded keeps the currency it was read in', () => {
  assert.equal(receiptToRecord({ currency: 'EUR', totalAmountCents: 5_000 }, 'Harbour Print').currency, 'EUR');
});

describe('a receipt put on an entry or made into one', () => {
  function actions(existing: Transaction[]) {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ accounts, transactions: existing, autoRules: [] });
    aiService.parseReceipt = (async () => ({ vendorName: 'Harbour Print', date: '2026-11-10', currency: 'USD', totalAmountCents: 5_000, taxAmountCents: 0, lines: [{ description: 'Paper', amountCents: 5_000 }] })) as unknown as typeof aiService.parseReceipt;
    const updates: Partial<Transaction>[] = [], added: Partial<Transaction>[] = [];
    const ctx = { user: { uid: 'test-user' }, currentWorkspaceId: useAuthStore.getState().currentWorkspaceId, getCurrentWorkspace: () => useAuthStore.getState().getCurrentWorkspace(),
      setTransactions() {}, accounts, matchingThreshold: 0.85, dimensionNodes: [], userKey: '', setIsSyncing() {}, generateFileHash: async (f: File) => f.name, isPeriodLocked: () => false };
    const posting = { recordRulePattern() {}, balanceTransactionLines: (lines: Transaction['lines'], total: number) => [...lines, { accountId: 'bank', accountName: 'Operating Bank', amountCents: -total }] };
    const entries = { handleQuickAdd: async (d: Partial<Transaction>) => { added.push(d); return true; }, handleUpdateTransaction: async (_: string, d: Partial<Transaction>) => { updates.push(d); return true; } };
    return { ...createImportActions(ctx as never, posting as never, entries as never), updates, added };
  }
  const file = (name: string) => new File(['x'], name, { type: 'image/png' });

  test('a 50.00 dollar receipt on a journal typed in euros stays 50.00 dollars', async () => {
    const journal = { ...euroEntry('j'), currency: 'USD', originalCurrency: 'EUR' } as Transaction;
    const { handleParseReceipt, updates } = actions([journal]);
    await handleParseReceipt(file('attached.png'), 'j');
    assert.equal(updates.length, 1);
    assert.equal(baseAbsoluteTotal({ ...journal, ...updates[0] }, 'USD'), 5_000);
  });

  test('a new entry says which currency it is in', async () => {
    const { handleParseReceipt, added } = actions([]);
    await handleParseReceipt(file('new.png'));
    assert.deepEqual(added.map(a => a.currency), ['USD']);
  });
});

test('opening books that name no currency does not keep the currency of the books before', async () => {
  globalThis.fetch = (async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  const shekels = setComponentWorkspace('owner', 'ILS');
  const unnamed = { ...shekels, id: 'ws-unnamed', currency: undefined } as never;
  useAuthStore.setState({ workspaces: [shekels, unnamed], user: null } as never);
  renderHook(() => useLedgerData());
  await waitFor(() => assert.equal(useLedgerStore.getState().baseCurrency, 'ILS'));
  useAuthStore.setState({ currentWorkspaceId: 'ws-unnamed' });
  await waitFor(() => assert.equal(useLedgerStore.getState().baseCurrency, 'USD'));
});
