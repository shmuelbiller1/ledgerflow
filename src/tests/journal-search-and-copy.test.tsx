/**
 * The general journal finds an entry by everything the entries' own list finds it by, and a copy of an entry keeps the labels
 * of its lines. It used to look only in the description, the reference and the account names as they were first written.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { journalList, linesToCopy } from '../areas/accounting/domain/journalList';
import { explainNetProfit, NUMBER_EXPLAINER_ALGO } from '../lib/algorithms/number-explainer';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { loadAreaText } from '../locales/load';
import { forgetKeptLists } from '../lib/keptLists';
import { workspaceYearMonth } from '../lib/utils';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import JournalView from '../components/ledger/JournalView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setChosenLanguage } from '../locales/table';
import type { DimensionNode, Project, Transaction } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }), makeChartAccount({ id: 'rent', code: '6100', name: 'Premises', type: 'expense' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income' }),
];
const entry = (id: string, to: string, cents: number, over: Partial<Transaction> = {}, dimensions?: Record<string, string>) => makeTransaction({
  id, date: '2026-05-01', description: `Entry ${id}`, status: 'completed', type: 'journal' as Transaction['type'], totalAmountCents: Math.abs(cents),
  lines: [{ accountId: 'bank', accountName: 'Checking', amountCents: -cents }, { accountId: to, accountName: 'Old rent', amountCents: cents, ...(dimensions ? { dimensions } : {}) }], ...over,
});
const books = [
  entry('one', 'rent', 50_000, { reference: 'CHQ-77', metadata: { vendorId: 'v1' } }),
  entry('two', 'rent', 7_000, { notes: 'for the café' }, { location: 'L1' }),
  entry('three', 'sales', -90_000),
];
const nodes = [{ id: 'L1', dimensionId: 'location', description: 'Haifa' }] as DimensionNode[];

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts, transactions: books, vendors: [{ id: 'v1', name: 'Orchard Lettings' }] as never, customers: [], invoices: [], bills: [], payments: [], projects: [], lockDate: null,
    dimensionNodes: nodes });
});
afterEach(async () => { cleanup(); forgetKeptLists(); useLedgerStore.setState({ transactions: [], vendors: [], dimensionNodes: [] }); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

test('typed words find an entry by its supplier, a label, its notes, its reference, an amount and an account by its name today', () => {
  render(<JournalView journalEntries={journalList(books, accounts, 'USD')} formatCurrency={c => String(c)} canEdit />);
  const found = (typed: string) => {
    fireEvent.change(screen.getByLabelText('Search the journal'), { target: { value: typed } });
    return books.filter(tx => screen.queryAllByText(tx.description, { exact: false }).length).map(tx => tx.id);
  };
  assert.deepEqual(found('orchard'), ['one']);
  assert.deepEqual(found('haifa'), ['two']);
  assert.deepEqual(found('CAFÉ'), ['two']);
  assert.deepEqual(found('chq-77'), ['one']);
  assert.deepEqual(found('premises'), ['one', 'two']);
  assert.deepEqual(found('> 100'), ['one', 'three']);
  assert.deepEqual(found('orchard haifa'), []);
  assert.deepEqual(found(''), ['one', 'two', 'three']);
});

test('a copy of an entry starts with the labels of its lines, and shows them', () => {
  const [, two] = journalList(books, accounts, 'USD');
  assert.deepEqual(two.lines.map(line => line.dimensions), [undefined, { location: 'L1' }]);
  assert.equal(two.lines[1].accountName, 'Premises');
  render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user' } as never} accounts={accounts} workspaceId={useAuthStore.getState().currentWorkspaceId || 'w'} initialEntry={{ description: two.description, lines: linesToCopy(two.lines, nodes, []) }} />);
  assert.equal((screen.getByLabelText('Location for line 2') as HTMLInputElement).value, 'Haifa');
  // the second of two values with one name keeps its code: by its name it would be saved as the first
  const twins = [...nodes, { id: 'L2', dimensionId: 'location', description: 'Haifa' }] as DimensionNode[];
  assert.equal(linesToCopy([{ ...two.lines[1], dimensions: { location: 'L2' } }], twins, [])[0].dimensions?.location, 'L2');
  assert.equal(linesToCopy([{ ...two.lines[1], dimensions: { project: 'p1' } }], [], [{ id: 'p1', name: 'Kitchen' }] as Project[])[0].dimensions?.project, 'Kitchen');
  // two projects of one name, their values listed the other way round: the name would save the other one
  const kitchens = ['p2', 'p1'].map(id => ({ id, dimensionId: 'project', description: 'Kitchen' })) as DimensionNode[];
  assert.equal(linesToCopy([{ ...two.lines[1], dimensions: { project: 'p1' } }], kitchens, ['p1', 'p2'].map(id => ({ id, name: 'Kitchen' })) as Project[])[0].dimensions?.project, 'p1');
});

test('the explainer names one supplier once, by the name it has today', () => {
  const { year, month } = workspaceYearMonth(), day = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const bills = [1, 2].map(n => entry(`b${n}`, 'rent', 30_000, { date: day, payee: `Written ${n}`, metadata: { vendorId: 'v1' } })), other = entry('o', 'rent', 40_000, { date: day, payee: 'Dune' });
  const ctx = buildAlgorithmContext([...bills, other], accounts, day, { start: day, end: day }, 'USD', { vendors: [{ id: 'v1', name: 'Orchard Lettings' }] } as never);
  assert.match(String(NUMBER_EXPLAINER_ALGO.compute(ctx, { targetMonth: month + 1 }).insights[0]), /Orchard Lettings, \$600\.00/);
  assert.equal(explainNetProfit(bills, day.slice(0, 7), accounts, 'USD').expenses, 60_000);
});

test('the explainer says its month and its largest expense in the words of the screen', async () => {
  await loadAreaText('he', 'insight-words');
  setChosenLanguage('he');
  try {
    const { sentence } = explainNetProfit([entry('b', 'rent', 30_000, { date: '2026-03-01', payee: 'Dune' })], '2026-03', accounts, 'USD');
    assert.match(sentence, /מרץ 2026/);
    assert.match(sentence, /הגדולה ביותר: Dune/);
    assert.doesNotMatch(sentence, /March|largest/);
  } finally { setChosenLanguage('en'); }
});
