import { stubFetch } from './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PivotSheet from '../components/ledger/PivotSheet';
import BudgetManager from '../components/planning/BudgetManager';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { plLabelLink } from '../lib/labelBreakdown';
import { parseCsv } from '../lib/csv';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { CUR1_CASES, cur1Accounts, cur1Entry, cur1Nodes } from './helpers/cur1Fixtures';

const originalFetch = globalThis.fetch;
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; window.history.replaceState(null, '', '/'); await getSupabase().auth.dispose(); });
function setup(c: typeof CUR1_CASES[number]) {
  stubFetch(404);
  const workspace = setComponentWorkspace('owner', c.books);
  useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'project', name: 'Project' }, { id: 'category', name: 'Category' }] }] } as never);
  useLedgerStore.setState({ transactions: [cur1Entry(c)], accounts: cur1Accounts, dimensionNodes: cur1Nodes, budgets: [], journalEntries: [], truncatedCollections: {}, isDataTruncated: false });
  markComponentCollectionsLoaded('transactions', 'accounts', 'budgets');
}
// Independent serialization/display oracle: statutory book minor units, not production helpers.
const digits = (books: string) => books === 'JPY' ? 0 : books === 'KWD' ? 3 : 2;
const csvAmount = (n: number, books: string) => (n / 10 ** digits(books)).toFixed(digits(books));
const money = (n: number, books: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: books, minimumFractionDigits: digits(books), maximumFractionDigits: digits(books) }).format(n / 10 ** digits(books)).replace(/\s/g, ' ');
async function download(button: string): Promise<string[][]> {
  const anchor = window.HTMLAnchorElement.prototype;
  const click = anchor.click;
  const urls = [URL, window.URL];
  const saved = urls.map(u => ({ create: u.createObjectURL, revoke: u.revokeObjectURL }));
  let blob: Blob | undefined;
  try {
    anchor.click = () => {};
    for (const u of urls) { u.createObjectURL = b => { blob = b as Blob; return 'blob:cur1'; }; u.revokeObjectURL = () => {}; }
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => assert.ok(blob));
  } finally {
    anchor.click = click;
    urls.forEach((u, i) => { u.createObjectURL = saved[i].create; u.revokeObjectURL = saved[i].revoke; });
  }
  return parseCsv((await blob!.text()).replace(/^\uFEFF/, ''));
}
for (const c of CUR1_CASES) {
  test(`CUR-1d: pivot flat, matrix and exported source lines use the same book whole (${c.books})`, async () => {
    setup(c);
    render(<PivotSheet transactions={useLedgerStore.getState().transactions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project' }));
    const flat = await download('Pivot CSV');
    for (const [i, value] of ['Alpha', 'Beta'].entries()) {
      assert.equal(flat.find(row => row[0] === value)?.at(-1), csvAmount(c.parts[i], c.books));
    }
    assert.equal(flat.find(row => row[0] === 'Total')?.at(-1), csvAmount(0, c.books));
    fireEvent.click(screen.getByRole('button', { name: /Cross-Tab Matrix/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Project' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Category' })[1]);
    const matrix = await download('Pivot CSV');
    for (const [i, value] of ['Alpha', 'Beta'].entries()) {
      assert.equal(matrix.find(row => row[0] === value)?.at(-1), csvAmount(c.parts[i], c.books));
    }
    assert.equal(matrix.find(row => row[0] === 'Total')?.at(-1), csvAmount(0, c.books));
    const lines = await download('Lines CSV');
    assert.deepEqual(lines.slice(1).map(row => row.at(-1)), [csvAmount(c.whole, c.books), csvAmount(-c.whole, c.books)]);
  });

  test(`CUR-1d: budget label actuals conserve the converted whole (${c.books})`, () => {
    setup(c);
    useLedgerStore.setState({ budgets: ['Alpha', 'Beta'].map((value, i) => ({ id: `b${i}`, uid: 'test-user', workspaceId: 'component-workspace', targetType: 'account', targetId: 'expense', amountCents: 100, period: 'monthly', startDate: '2026-01-01', createdAt: '2026-01-01', metadata: { label: { dimensionId: 'project', value } } })) } as never);
    render(<BudgetManager />);
    const actuals = screen.getAllByText('Consumption Flow');
    assert.equal(actuals.length, 2);
    actuals.forEach((node, i) => assert.equal(node.nextElementSibling?.textContent?.replace(/\s/g, ' '), money(c.parts[i], c.books)));
  });

  test(`CUR-1c: actual offline P&L renders the server's split figure (${c.books})`, async () => {
    setup(c);
    window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'project', value: 'Alpha' }, '2026-03-01', '2026-03-31')}`);
    render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
    await waitFor(() => {
      const row = screen.getByRole('button', { name: /Repairs/ });
      assert.ok(row?.textContent?.replace(/\s/g, ' ').includes(money(c.parts[0], c.books)));
    });
    assert.equal(screen.queryByTestId('pl-label-refusal'), null);
  });
}


test('CUR-1d: pivot refuses missing book currency and resumes with the actual currency', async () => {
  setup(CUR1_CASES[0]);
  const workspace = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: undefined }] } as never);
  render(<PivotSheet transactions={useLedgerStore.getState().transactions} />);
  assert.match(screen.getByRole('alert').textContent!, /Set the workspace currency/);
  assert.equal(screen.queryByRole('button', { name: 'Pivot CSV' }), null);
  // Restore the configured currency without remounting the outer component.
  act(() => useAuthStore.setState({ workspaces: [workspace] }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Pivot CSV' })));
  act(() => useAuthStore.setState({ workspaces: [{ ...workspace, currency: '   ' }] } as never));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent!, /Set the workspace currency/));
  assert.equal(screen.queryByRole('button', { name: 'Lines CSV' }), null);
});


for (const c of CUR1_CASES) test(`CUR-1c review: unlabelled offline P&L uses book currency for rows and totals (${c.books}, ${c.rate})`, async () => {
  setup(c);
  render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
  await waitFor(() => {
    const row = screen.getByRole('button', { name: /Repairs/ });
    assert.ok(row.textContent?.replace(/\s/g, ' ').includes(money(c.whole, c.books)), row.textContent || 'missing row');
  });
  // No supplied label: this is the separate whole-company localCalculation path.
  assert.ok(screen.getAllByText((_, node) => node?.children.length === 0 && node.textContent?.replace(/\s/g, ' ') === money(c.whole, c.books)).length >= 2,
    'the account row and statement totals must use the same minor units');
});

test('CUR-1c review: unlabelled local P&L recomputes when only book currency changes', async () => {
  setup(CUR1_CASES[1]); // USD .02 at 150 → JPY3, then KWD3000 fils.
  render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: /Repairs/ }).textContent?.includes(money(3, 'JPY'))));
  const workspace = useAuthStore.getState().getCurrentWorkspace()!;
  act(() => {
    useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'KWD' }] });
    // Mirror workspace loading's formatting context, as setComponentWorkspace does.
    useLedgerStore.getState().setBaseCurrency('KWD');
  });
  await waitFor(() => assert.ok(screen.getByRole('button', { name: /Repairs/ }).textContent?.replace(/\s/g, ' ').includes(money(3000, 'KWD')), screen.getByRole('button', { name: /Repairs/ }).textContent || ''));
});
