/**
 * #1319 LAB-4, 5, 6 on the screens: a saved view of a house, the Compare table with its levels, and several labels at
 * once in a report. Portfolio > house-1 > unit-a, and house-2. Costs: 100.00 on house-1, 30.00 on its unit, 50.00
 * shared 60/40 by house-1 and house-2 (30.00 and 20.00). So house-1 is 130.00 by itself and 160.00 with its unit.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import PivotSheet from '../components/ledger/PivotSheet';
import CommandPalette from '../components/layout/CommandPalette';
import SavedViewsManagerModal from '../components/ui/SavedViewsManagerModal';
import { useReportLabelFilter } from '../components/reporting/ReportLabelFilter';
import { plLabelFilterFromParams, withPlLabelParams } from '../lib/labelBreakdown';
import { filterOfRows, filterOfText, labelFilterWords } from '../lib/labelFilterRows';
import { formatLabelExpression, singleLabelExpression } from '../lib/labelExpression';
import { pivotFlatTable } from '../lib/pivotSheetExport';
import { buildExplainBody } from '../lib/reportExplain';
import { scopeTransactionsToLabel, sharedLabelRefusal, type ReportLabelFilterValue } from '../lib/reportLabelScope';
import { entryMatcher } from '../lib/entryQuery';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useSavedViewsStore, type SavedView } from '../stores/useSavedViewsStore';
import { computeSavedViewMetrics } from '../lib/savedViewMetrics';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { DimensionNode, TransactionLine } from '../types';

afterEach(async () => { cleanup(); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

const node = (id: string, dimensionId: string, description: string, parentId?: string) => ({ id, dimensionId, description, status: 'active', ...(parentId ? { parentId } : {}) }) as DimensionNode;
const nodes = [node('P', 'property', 'Portfolio'), node('H1', 'property', 'house-1', 'P'), node('U1', 'property', 'unit-a', 'H1'), node('H2', 'property', 'house-2', 'P'), node('SM', 'tenant', 'Smith')];
const dimensions = [{ id: 'property', name: 'Property', sortOrder: 1 }, { id: 'tenant', name: 'Tenant', sortOrder: 2 }];
const accounts = [makeChartAccount({ id: 'exp', name: 'Repairs', type: 'expense', category: 'Operating' }), makeChartAccount({ id: 'inc', name: 'Rent income', type: 'income' as never, category: 'Revenue' }), makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' })];
const cost = (id: string, cents: number, line: Partial<TransactionLine>) => makeTransaction({
  id, date: '2026-03-01', status: 'completed', type: 'expense', description: id, currency: 'USD',
  lines: [{ accountId: 'exp', accountName: 'Repairs', amountCents: cents, ...line }, { accountId: 'bank', accountName: 'Bank', amountCents: -cents }],
} as never);
const entries = [
  cost('roof', 10_000, { dimensions: { property: 'H1', tenant: 'SM' } }), cost('gas', 3_000, { dimensions: { property: 'U1' } }),
  cost('paint', 5_000, { splitAllocations: [{ weight: 60, dimensions: { property: 'H1' } }, { weight: 40, dimensions: { property: 'H2' } }] } as never),
];
const catalog = { dimensions, nodes };
const books = () => {
  setComponentWorkspace('owner', 'USD');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions }] });
  useLedgerStore.setState({ accounts, transactions: entries, dimensionNodes: nodes, invoices: [], bills: [] } as never);
  markComponentCollectionsLoaded('bills', 'invoices');
};

describe('LAB-4: a saved view of a label', () => {
  const view = (filter: SavedView['filter']) => ({ id: 'v', name: 'House', filter, createdAt: '', updatedAt: '' }) as SavedView;

  test('counts the house, its unit and its share of the split cost', () => {
    const house = computeSavedViewMetrics(view({ labels: 'property=H1*' }), entries, accounts, [], [], 'USD', catalog);
    assert.deepEqual([house.matchingCount, house.moneyOutCents], [3, 16_000]);
    const second = computeSavedViewMetrics(view({ labels: 'property=H2*' }), entries, accounts, [], [], 'USD', catalog);
    assert.deepEqual([second.matchingCount, second.moneyOutCents], [1, 2_000], 'only its 40%');
    const gone = computeSavedViewMetrics(view({ labels: 'vessel=V1' }), entries, accounts, [], [], 'USD', catalog);
    assert.equal(gone.matchingCount, 0);
    assert.match(gone.problem || '', /Unknown label/);
  });

  test('income of an account of type income is counted as money in', () => {
    const rent = makeTransaction({ id: 'rent', date: '2026-03-02', status: 'completed', lines: [{ accountId: 'bank', amountCents: 90_000 }, { accountId: 'inc', amountCents: -90_000, dimensions: { property: 'H1' } }] } as never);
    assert.equal(computeSavedViewMetrics(view({ labels: 'property=H1*' }), [rent], accounts, [], [], 'USD', catalog).moneyInCents, 90_000);
  });

  test('a refund lowers what the view counts, with or without a label', () => {
    const refund = cost('refund', -3_000, { dimensions: { property: 'H1' } });
    const bought = [entries[0], refund];
    assert.equal(computeSavedViewMetrics(view({ labels: 'property=H1*' }), bought, accounts, [], [], 'USD', catalog).moneyOutCents, 7_000);
    assert.equal(computeSavedViewMetrics(view({}), bought, accounts, [], [], 'USD', catalog).moneyOutCents, 7_000);
  });

  test('a view kept as words counts what the list shows', () => {
    for (const searchTerm of ['house-1', 'property:house-1']) assert.equal(computeSavedViewMetrics(view({ searchTerm }), entries, accounts, [], [], 'USD', catalog).matchingCount, 3, searchTerm);
  });

  test('opening one and changing another row keeps "this value only"', async () => {
    books();
    useSavedViewsStore.setState({ views: [view({ labels: 'property=H1;tenant=SM' })] });
    await act(async () => { render(<SavedViewsManagerModal isOpen onClose={() => {}} />); });
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0]);
    assert.equal((screen.getByLabelText('Label value') as HTMLInputElement).value, 'house-1');
    assert.equal((screen.getByLabelText('With everything under it') as HTMLInputElement).checked, false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove label 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save View Config' }));
    assert.equal(useSavedViewsStore.getState().views[0].filter.labels, 'property=H1');
  });

  test('is made in the editor by name and kept by value id', async () => {
    books();
    await act(async () => { render(<SavedViewsManagerModal isOpen onClose={() => {}} />); });
    fireEvent.click(screen.getByRole('button', { name: 'Create Custom View' }));
    fireEvent.change(screen.getByLabelText('View Name *'), { target: { value: 'Everything for house-1' } });
    fireEvent.change(screen.getByLabelText('Label kind'), { target: { value: 'property' } });
    fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'house-1' } });
    assert.equal((screen.getByLabelText('With everything under it') as HTMLInputElement).checked, true);
    fireEvent.click(screen.getByRole('button', { name: 'Save View Config' }));
    const saved = useSavedViewsStore.getState().views.find(v => v.name === 'Everything for house-1');
    assert.equal(saved?.filter.labels, 'property=H1*');
  });
});

describe('SF-01: the quick command search reads a label too', () => {
  test('property:house-1 finds its entries and those beneath it, with other words, and nothing without the label', () => {
    books();
    render(<CommandPalette isOpen onClose={() => {}} />);
    const input = screen.getByLabelText('Search commands or enter a transaction');
    const found = (typed: string) => {
      fireEvent.change(input, { target: { value: typed } });
      return entries.filter(e => screen.queryAllByText(new RegExp(`^${e.description}( - | \\(in )`)).length).map(e => e.id);
    };
    assert.deepEqual(found('property:house-1'), ['roof', 'gas', 'paint']);
    assert.deepEqual(found('property:house-2'), ['paint']);
    assert.deepEqual(found('property:house-1 gas'), ['gas']);
    assert.deepEqual(found('-property:house-1'), []);
    assert.deepEqual(found('property:house-9'), []);
    assert.deepEqual(found('gas'), ['gas'], 'words alone as before');
  });
});

describe('LAB-5: Compare adds the levels up', () => {
  const cells = (name: string) => within(screen.getByText(name).closest('tr')!).getAllByText(/\$/).map(e => e.textContent!.trim());

  test('units into the house, houses into the portfolio; each line once in the total', () => {
    books();
    render(<PivotSheet transactions={entries} />);
    fireEvent.click(screen.getByRole('button', { name: 'Property' }));
    assert.ok(cells('house-1').some(t => t.includes('160.00')));
    assert.ok(cells('Portfolio').some(t => t.includes('180.00')), '160.00 and 20.00');
    fireEvent.click(screen.getByLabelText('Add lower levels into the ones above'));
    assert.ok(cells('house-1').some(t => t.includes('130.00')));
    assert.equal(screen.queryByText('Portfolio'), null, 'it has nothing of its own');
  });

  test('the file\'s total does not count a unit three times', () => {
    const own = (total: number) => ({ total, lineCount: 1 });
    const table = pivotFlatTable([['Portfolio', { total: 16_000, lineCount: 2, own: { total: 0, lineCount: 0 }, items: [{ id: 'a' }, { id: 'b' }] }],
      ['house-1', { total: 16_000, lineCount: 2, own: own(13_000), items: [{ id: 'a' }, { id: 'b' }] }], ['unit-a', { total: 3_000, lineCount: 1, own: own(3_000), items: [{ id: 'b' }] }]], 'Property', 'USD', key => key);
    assert.deepEqual(table.rows.at(-1), ['Total', 2, 2, 16_000]);
  });
});

describe('LAB-6: several labels in one report', () => {
  let filter: ReportLabelFilterValue | null = null;
  function Probe({ several }: { several: boolean }) { const report = useReportLabelFilter({ several }); filter = report.filter; return report.control; }

  test('a person adds a second label and takes in what is under the first', () => {
    books();
    render(<Probe several />);
    fireEvent.change(screen.getByLabelText('Label kind'), { target: { value: 'property' } });
    fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'house-1' } });
    assert.deepEqual(filter, { dimensionId: 'property', value: 'house-1' }, 'one label is what it always was');
    fireEvent.click(screen.getByLabelText('With everything under it'));
    fireEvent.click(screen.getByRole('button', { name: 'Add another label' }));
    assert.deepEqual([...(screen.getByLabelText('Label kind 2') as HTMLSelectElement).options].map(o => o.value), ['', 'tenant'], 'the label already used is not offered twice');
    fireEvent.change(screen.getByLabelText('Label kind 2'), { target: { value: 'tenant' } });
    fireEvent.change(screen.getByLabelText('Label value 2'), { target: { value: 'Smith' } });
    assert.deepEqual(filter, { dimensionId: 'property', value: 'house-1', beneath: true, and: [{ dimensionId: 'tenant', value: 'Smith' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove label 2' }));
    assert.deepEqual(filter, { dimensionId: 'property', value: 'house-1', beneath: true });
  });

  test('a report that can honour one label only offers one', () => {
    books();
    render(<Probe several={false} />);
    fireEvent.change(screen.getByLabelText('Label kind'), { target: { value: 'property' } });
    fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'house-1' } });
    assert.equal(screen.queryByRole('button', { name: 'Add another label' }), null);
    assert.equal(screen.queryByLabelText('With everything under it'), null);
  });

  test('the figures, the link, the drill-down and the words all carry the whole filter', () => {
    const both = filterOfRows([{ dimensionId: 'property', value: 'H1', beneath: true }, { dimensionId: 'tenant', value: 'SM' }])!;
    assert.equal(formatLabelExpression(singleLabelExpression(both)!), 'property=H1*;tenant=SM');
    assert.deepEqual(scopeTransactionsToLabel(entries, both, nodes, 'USD').map(t => t.id), ['roof']);
    assert.deepEqual(scopeTransactionsToLabel(entries, { dimensionId: 'property', value: 'H1', beneath: true }, nodes, 'USD').flatMap(t => t.lines.map(l => l.amountCents)), [10_000, 3_000, 3_000]);
    const twins = [...nodes, node('U9', 'property', 'unit-a')];
    const old = cost('old', 700, { dimensions: { property: 'unit-a' } });
    assert.deepEqual(scopeTransactionsToLabel([old, ...entries], { dimensionId: 'property', value: 'H1', beneath: true }, twins, 'USD').map(t => t.id), ['roof', 'gas', 'paint'], 'an old entry with a name two values share does not empty the report');
    assert.match(sharedLabelRefusal(entries, { dimensionId: 'property', value: 'nowhere', beneath: true }, nodes) || '', /not a value of/, 'said, not shown as zero');
    const params = withPlLabelParams(new URLSearchParams('report=pnl'), both);
    assert.deepEqual(plLabelFilterFromParams(params), both);
    assert.equal(withPlLabelParams(params, { dimensionId: 'tenant', value: 'SM' }).has('plLabels'), false);
    assert.equal(JSON.parse(buildExplainBody('ws', { accountIds: ['exp'], labelFilter: both })).labels, 'property=H1*;tenant=SM');
    assert.equal(labelFilterWords(both, dimensions), 'Property is H1 (with everything under it); Tenant is SM');
    assert.equal(filterOfText('property!=H1'), null, 'a filter the rows cannot show is not shown as another one');
  });
});

test('the Query screen finds by label too, here and on the server (one matcher)', () => {
  const ids = (searchTerm: string) => entries.filter(entryMatcher({ searchTerm }, 'USD', catalog)).map(t => t.id);
  assert.deepEqual(ids('house-1'), ['roof', 'gas', 'paint']);
  assert.deepEqual(ids('property:house-2'), ['paint']);
  assert.deepEqual(ids('property:house-1 roof'), ['roof']);
  assert.deepEqual(entries.filter(entryMatcher({ searchTerm: 'roof' }, 'USD')).map(t => t.id), ['roof'], 'without the labels, by its words');
});

test('no screen finds entries by label its own way: lineLabelText is for showing a label', () => {
  const allowed = new Set(['lib/dimensionUtils.ts', 'lib/accountChoices.ts', 'hooks/useLedgerComputation.ts', 'components/transactions/TransactionRow.tsx', 'lib/TransactionQueryEngine.ts']);
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'tests' ? [] : walk(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const own = walk('src').filter(f => /\blineLabelText\(/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative('src', f)).filter(f => !allowed.has(f));
  assert.deepEqual(own, [], 'to find entries by label use createLabelSearch (src/lib/labelSearch.ts): it knows the levels, split shares and every label');
});
