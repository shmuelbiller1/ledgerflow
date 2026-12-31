import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import OwnPagesView from '../components/reporting/OwnPagesView';
import Reports from '../components/reporting/Reports';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { setFirstPageTrialOpen, firstPageTrialOpen } from '../areas/reports/ui/firstPageTrial';
import FirstPageHeader from '../areas/reports/ui/FirstPageHeader';
import { workspaceToday } from '../lib/utils';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
const ledgerBefore = useLedgerStore.getState();
const uiBefore = useUIStore.getState();
const today = workspaceToday();

afterEach(() => {
  cleanup(); localStorage.clear(); sessionStorage.clear(); globalThis.fetch = realFetch;
  window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.setState(ledgerBefore, true);
  useUIStore.setState({ activeTab: uiBefore.activeTab, activeReportTab: uiBefore.activeReportTab, focusRecord: null, newRecord: null, listSortRequest: null });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const nowMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 975_000, netIncomeCents: 12_500_000 };
const beforeMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 1_543_000, netIncomeCents: 11_932_000 };

function billsAnswer() {
  const rows = [
    { id: 'bill-1', cells: { party: 'Oakview Contractors', number: 'BILL-2025-001', kind: 'Bill', openCents: 148_000, lateCents: 148_000, daysLate: 559, dueDate: '2025-05-20' } },
    { id: 'bill-2', cells: { party: 'Oakview Contractors', number: 'BILL-2025-002', kind: 'Bill', openCents: 70_000, lateCents: 70_000, daysLate: 418, dueDate: '2025-10-08' } },
  ];
  return { reportId: 'open-bills', columns: [], rows, metadata: { openCents: 218_000, lateCents: 218_000, documentCount: 2, hasDocuments: true }, emptyMessage: '' };
}

function invoicesAnswer() {
  const rows = [
    { id: 'inv-1', cells: { party: 'Alder Client', number: 'INV-001', kind: 'Invoice', openCents: 250_000, lateCents: 250_000, daysLate: 12, dueDate: '2025-11-18' } },
  ];
  return { reportId: 'open-invoices', columns: [], rows, metadata: { openCents: 250_000, lateCents: 250_000, documentCount: 1, hasDocuments: true }, emptyMessage: '' };
}

function setUp() {
  setComponentWorkspace('owner', 'USD');
  useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', aiAnswers: 'off', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  useLedgerStore.setState({
    accounts: [
      { id: 'income', name: 'Sales', type: 'income', balanceCents: 0 },
      { id: 'expense', name: 'Office costs', type: 'expense', balanceCents: 0 },
      { id: 'bank', name: 'Bank', type: 'asset', subtype: 'bank', balanceCents: 0 },
    ] as never,
    projects: [], transactions: [], invoices: [{ id: 'inv-1' } as never], bills: [{ id: 'bill-1' } as never],
    dimensionNodes: [{ id: 'alder', dimensionId: 'location', description: 'Alder Shop', status: 'active' } as never],
  });
  const fetchStub = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/who-did-what')) return json({ data: { who: [], rows: [] } });
    if (url.includes('/profit-and-loss')) return json({ reportId: 'profit-and-loss', columns: [], rows: [], metadata: url.includes(String(Number(today.slice(0, 4)) - 1)) ? beforeMeta : nowMeta, emptyMessage: '' });
    if (url.includes('/open-bills')) return json(billsAnswer());
    if (url.includes('/open-invoices')) return json(invoicesAnswer());
    return json({ reportId: 'other', columns: [], rows: [], metadata: {}, emptyMessage: '' });
  }) as typeof fetch;
  globalThis.fetch = fetchStub;
}

async function openFirstPage(): Promise<void> {
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-page')));
  await waitFor(() => assert.ok(screen.getByTestId('first-do')));
}

test('first page starts with Do this first and keeps Views and settings, feedback and Refresh in a quiet footer', async () => {
  setUp();
  await openFirstPage();
  const page = screen.getByTestId('first-page');
  assert.equal(page.firstElementChild?.getAttribute('data-testid'), 'first-do', 'the next step is the first thing in the page, with its button');
  const firstEl = screen.getByTestId('first-do');
  const first = within(firstEl);
  assert.match(first.getByRole('button').textContent!, /Open unpaid bills/);
  assert.match(firstEl.textContent!, /Oldest was due May 20, 2025 · 559 days late/, 'a group says how much and since when');
  const footer = screen.getByTestId('first-page-footer');
  const back = within(footer).getByRole('button', { name: 'Back to My pages' });
  assert.match(back.textContent!, /Views & settings/, 'Views sits low on the page and goes back to My pages');
  assert.ok(within(footer).getByRole('button', { name: 'New: tell us what you think' }));
  assert.ok(within(footer).getByRole('button', { name: 'Refresh' }));
  const text = page.textContent!;
  for (const word of ['Liquid Cash & Bank Funds', 'Sparklines', 'Double-Entry Balanced', 'Past payments are not reconstructed']) {
    assert.ok(!text.includes(word), `no accountant words: ${word}`);
  }
});

test('quick actions fit a busy shop: Record sale, Enter bill, Money received and Upload receipt', async () => {
  setUp();
  await openFirstPage();
  const quick = screen.getByTestId('first-quick');
  assert.ok(within(quick).getByRole('button', { name: 'Record sale' }));
  assert.ok(within(quick).getByRole('button', { name: 'Enter bill' }));
  assert.ok(within(quick).getByRole('button', { name: 'Money received' }));
  assert.ok(within(quick).getByRole('button', { name: 'Upload receipt' }));
  fireEvent.click(within(quick).getByRole('button', { name: 'Money received' }));
  await waitFor(() => assert.ok(screen.getByText(/Record payment and apply to open balances across documents/) ), { timeout: 5000 });
});

test('while the first page trial is open, Reports shows no Reports heading, picker or exports footer around it', async () => {
  setUp();
  setFirstPageTrialOpen(true);
  assert.equal(firstPageTrialOpen(), true);
  useUIStore.setState({ activeReportTab: 'my-pages' });
  render(<Reports />);
  await waitFor(() => assert.ok(screen.getByTestId('first-page')));
  assert.equal(screen.queryByTestId('reports-heading'), null, 'no second Reports bar with Export, Print and Copy link');
  assert.equal(screen.queryByText('Report: My pages'), null, 'no report picker above the first page');
  assert.equal(screen.queryByRole('button', { name: /Workspace exports/ }), null, 'no exports footer advertising');
});

test('the first-page header shows the books once, with Search, Help and Menu, and no New button', () => {
  setUp();
  let menu = 0;
  render(<FirstPageHeader onMenu={() => { menu += 1; }} />);
  const header = screen.getByTestId('first-page-header');
  const booksName = useAuthStore.getState().getCurrentWorkspace()!.name;
  assert.equal(within(header).getAllByText(booksName).length, 1, 'the books name is said once');
  assert.equal(screen.queryByRole('button', { name: /^New$/ }), null, 'no New button beside the daily actions');
  fireEvent.click(within(header).getByRole('button', { name: 'Search' }));
  assert.equal(useUIStore.getState().isCommandPaletteOpen, true, 'Search opens the command palette');
  fireEvent.click(within(header).getByRole('button', { name: 'Help' }));
  assert.equal(useUIStore.getState().activeTab, 'help');
  fireEvent.click(within(header).getByRole('button', { name: 'Menu' }));
  assert.equal(menu, 1, 'Menu opens the navigation sheet');
});

test('a compact workspace picker offers the other books and changes the book', () => {
  setUp();
  const first = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [first, { ...first, id: 'second-workspace', name: 'Second sample books' } as never], currentWorkspaceId: first.id });
  render(<FirstPageHeader onMenu={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(first.name) }));
  fireEvent.mouseDown(screen.getByRole('option', { name: /Second sample books/ }));
  assert.equal(useAuthStore.getState().currentWorkspaceId, 'second-workspace');
});
