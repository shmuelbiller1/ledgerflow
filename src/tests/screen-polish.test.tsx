/** Small things every screen has: "/" to the search box (P2-56), tab names (P2-50), clear search (P2-62), copy (P2-57), exact dates (P2-58). */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { Search } from 'lucide-react';
import TransactionGrid from '../components/ledger/TransactionGrid';
import { RecordPage } from '../components/common/RecordPage';
import { TanStackDataGrid } from '../components/ui/TanStackDataGrid';
import { useBrowserTitle } from '../hooks/useBrowserTitle';
import { goToListSearch, searchBoxOnScreen } from '../lib/listSearch';
import { howLongAgo } from '../lib/monthTitle';
import { setChosenLanguage } from '../locales/table';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { BRAND } from '../config/brand';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => { cleanup(); setChosenLanguage('en'); useUIStore.setState({ language: 'en', activeTab: 'dashboard' }); });

describe('"/" goes to the search box', () => {
  test('a search field or a field beside the search icon, never another field or one outside the page', () => {
    render(<><input aria-label="menu" type="search" /><main>
      <input aria-label="amount" type="text" /><div><Search /><input aria-label="off" type="text" disabled /></div>
      <div><Search /><input aria-label="find" type="text" defaultValue="old" /></div></main></>);
    const field = screen.getByLabelText('find') as HTMLInputElement;
    assert.equal(searchBoxOnScreen(), field);
    assert.equal(goToListSearch(), true);
    assert.equal(document.activeElement, field);
    assert.equal(field.selectionEnd, 3);
  });
  test('says so when the screen has none', () => {
    render(<main><input aria-label="amount" type="text" /></main>);
    assert.equal(goToListSearch(), false);
  });
});

test('the browser tab names the open page in the chosen language, and gets its old name back', () => {
  document.title = 'before';
  useUIStore.setState({ activeTab: 'dashboard' });
  const { rerender, unmount } = renderHook(({ inside }) => useBrowserTitle(inside), { initialProps: { inside: false } });
  assert.equal(document.title, 'before');
  rerender({ inside: true });
  assert.ok(document.title.endsWith(` | ${BRAND.name}`) && document.title.length > BRAND.name.length + 4, document.title);
  unmount();
  assert.equal(document.title, 'before');
});

test('a table that hides every row offers to clear the search, and only then', () => {
  render(<TanStackDataGrid caption="People" data={[{ id: 'a', name: 'Ada' }]} getRowId={row => row.id} enableGlobalFilter
    columns={[{ id: 'name', header: 'Name', accessorKey: 'name' }]} filteredEmptyState={<p>Nothing matches</p>} />);
  assert.equal(screen.queryByRole('button', { name: 'Clear the search' }), null);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'zzz' } });
  assert.ok(screen.getByText('Nothing matches'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
  assert.equal(screen.queryByText('Nothing matches'), null);
  assert.equal((screen.getByRole('textbox') as HTMLInputElement).value, '');
});

test('the number on a record page is copied exactly', async () => {
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
  render(<RecordPage backLabel="Back" onBack={() => {}} title="Invoice INV-7" copyNumber="INV-7" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy INV-7' }));
  await Promise.resolve();
  assert.equal(copied, 'INV-7');
});

test('how long ago, in words of the chosen language', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const ago = (iso: string) => howLongAgo(new Date(iso), now);
  assert.equal(ago('2026-12-21T11:00:00Z'), '3 days ago');
  assert.equal(ago('2026-12-23T11:00:00Z'), 'yesterday');
  assert.equal(ago('2026-12-24T10:30:00Z'), '1 hour ago');
  assert.equal(ago('2026-12-24T11:59:50Z'), 'now');
  setChosenLanguage('he');
  assert.match(ago('2026-12-21T11:00:00Z'), /לפני 3 ימים/);
});

describe('an empty list of entries says why', () => {
  const show = () => { setComponentWorkspace(); render(<TransactionGrid />); };
  test('nothing yet, and nothing at all while the entries are still on their way', () => {
    useUIStore.setState({ activeTab: 'transactions', filterCriteria: null });
    useLedgerStore.setState({ transactions: [], accounts: [] });
    markComponentCollectionsLoaded('accounts');
    show();
    assert.equal(screen.queryByText(/No entries yet/), null);
    act(() => useDataNeedsStore.getState().markLoaded('transactions'));
    assert.ok(screen.getByText(/No entries yet/));
    assert.equal(screen.queryByRole('button', { name: 'Clear search and filters' }), null);
  });
  test('a filter that hides everything can be cleared from the empty space', () => {
    useLedgerStore.setState({ transactions: [], accounts: [] });
    markComponentCollectionsLoaded('accounts', 'transactions');
    useUIStore.setState({ activeTab: 'transactions', filterCriteria: { minAmount: 5 } });
    show();
    assert.ok(screen.getByText(/No entries match/));
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    assert.ok(screen.getByText(/No entries yet/));
  });
});
