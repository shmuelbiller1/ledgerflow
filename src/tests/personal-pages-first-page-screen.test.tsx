import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import OwnPagesView from '../components/reporting/OwnPagesView';
import VendorRecordPage from '../components/purchases/VendorRecordPage';
import { runGuestReport } from '../areas/reports/ui/guestReport';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useUIStore } from '../stores/useUIStore';
import type { WhoDidWhat } from '../lib/whoDidWhat';
import { firstPagePeriods } from '../areas/reports/domain/personalPages/firstPage';
import { addDaysYMD } from '../lib/calendarDate';
import { workspaceToday } from '../lib/utils';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { loadAreaText } from '../locales/load';
import { setChosenLanguage } from '../locales/table';
import heOwnPages from '../locales/he/own-pages.json' with { type: 'json' };
import esOwnPages from '../locales/es/own-pages.json' with { type: 'json' };

const today = workspaceToday();
const dates = firstPagePeriods(today, 1);
const lastYear = String(Number(today.slice(0, 4)) - 1);
const nextWeek = addDaysYMD(today, 3);
const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
const ledgerBefore = useLedgerStore.getState();
const uiBefore = useUIStore.getState();
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

afterEach(() => {
  cleanup(); localStorage.clear(); sessionStorage.clear(); globalThis.fetch = realFetch;
  window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.setState(ledgerBefore, true);
  useUIStore.setState({ activeTab: uiBefore.activeTab, activeReportTab: uiBefore.activeReportTab, focusRecord: null, newRecord: null, listSortRequest: null });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const nowMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 975_000, netIncomeTotalCents: 0, netIncomeCents: 12_500_000 };
const beforeMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 1_543_000, netIncomeCents: 11_932_000 };
const zeroMeta = { incomeTotalCents: 0, cogsTotalCents: 0, expenseTotalCents: 0, netIncomeCents: 0 };

function billsAnswer(count = 2, single = false) {
  const lateRows = [
    { id: 'bill-contractor-1', cells: { party: 'Oakview Contractors', number: 'BILL-2025-001', kind: 'Bill', openCents: 148_000, lateCents: 148_000, daysLate: 559, dueDate: '2025-05-20' } },
    { id: 'bill-contractor-2', cells: { party: 'Oakview Contractors', number: 'BILL-2025-002', kind: 'Bill', openCents: 70_000, lateCents: 70_000, daysLate: 418, dueDate: '2025-10-08' } },
  ].slice(0, single ? 1 : 2);
  const rows = [
    ...lateRows,
    ...Array.from({ length: Math.max(0, count - lateRows.length) }, (_, index) => ({
      id: `bill-extra-${index + 1}`, cells: { party: `Supplier ${index + 1}`, number: `EXTRA-${index + 1}`, kind: 'Bill', openCents: 10_000, lateCents: 0, daysLate: 0, dueDate: nextWeek },
    })),
  ];
  return {
    reportId: 'open-bills', columns: [], rows,
    metadata: {
      openCents: rows.reduce((sum, row) => sum + Number(row.cells.openCents), 0),
      lateCents: rows.reduce((sum, row) => sum + Number(row.cells.lateCents), 0),
      documentCount: rows.length, hasDocuments: true,
    },
    emptyMessage: 'No open vendor payables.',
  };
}

function invoicesAnswer() {
  const rows = [
    { id: 'inv-late-1', cells: { party: 'Alder Client', number: 'INV-001', kind: 'Invoice', openCents: 250_000, lateCents: 200_000, daysLate: 12, dueDate: '2025-11-18' } },
    { id: 'inv-late-2', cells: { party: 'Cedar Client', number: 'INV-002', kind: 'Invoice', openCents: 381_000, lateCents: 331_000, daysLate: 3, dueDate: '2025-11-27' } },
  ];
  return {
    reportId: 'open-invoices', columns: [], rows,
    metadata: {
      openCents: rows.reduce((sum, row) => sum + Number(row.cells.openCents), 0),
      lateCents: rows.reduce((sum, row) => sum + Number(row.cells.lateCents), 0),
      documentCount: rows.length, hasDocuments: true,
    },
    emptyMessage: 'No open receivables.',
  };
}

const whoAnswer: WhoDidWhat = {
  who: [{ key: 'flo', kind: 'flo', name: 'Flo', count: 2 }, { key: 'person:test-user', kind: 'person', name: 'Test User', role: 'owner', count: 1 }],
  rows: [
    { id: 'row-1', at: '2026-11-12T10:00:00.000Z', who: 'flo', action: 'TRANSACTION_CREATED', text: 'Recorded November electricity for Alder Shop', record: { type: 'transaction', id: 'tx-1' }, undo: { command: 'journal.reverse', input: { id: 'tx-1' } } },
    { id: 'row-2', at: '2026-11-05T10:00:00.000Z', who: 'person:test-user', action: 'TRANSACTION_CREATED', text: 'Recorded the shared March electricity bill', record: { type: 'transaction', id: 'tx-2' } },
  ],
};

interface StubOptions {
  billsCount?: number;
  singleBill?: boolean;
  emptyBills?: boolean;
  invoiceGroup?: boolean;
  zeroLastYear?: boolean;
  monthEnd?: boolean;
  emptyBook?: boolean;
  rates?: unknown[];
  beforeRates?: unknown[];
  forbid?: string[];
  whoForbidden?: boolean;
}
function setUp(role: 'owner' | 'bookkeeper' | 'viewer' = 'owner') {
  setComponentWorkspace(role, 'USD');
  useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', aiAnswers: 'off', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  useLedgerStore.setState({
    accounts: [], projects: [], transactions: [],
    invoices: [],
    bills: [{ id: 'bill-contractor-1' } as never],
    baseCurrency: 'USD',
  } as never);
  useLedgerStore.getState().setDimensionNodes([
    { id: 'alder', dimensionId: 'location', description: 'Alder Shop', status: 'active' },
    { id: 'cedar', dimensionId: 'location', description: 'Cedar Shop', status: 'active' },
  ] as never);
}

function stubReports(options: StubOptions = {}) {
  const asked: Array<{ url: string; reportId: string; params: URLSearchParams }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    asked.push({ url: url.pathname + url.search, reportId: url.pathname.split('/').pop() || '', params: new URLSearchParams(url.search) });
    if (url.pathname.includes('/who-did-what')) {
      if (options.whoForbidden) return json({ message: 'Not allowed' }, 403);
      return json({ data: whoAnswer });
    }
    if (!url.pathname.startsWith('/api/v1/reports/registry/')) return json({ message: 'This test expects only official reports and who-did-what' }, 500);
    const reportId = url.pathname.split('/').pop() || '';
    if (options.forbid?.includes(reportId)) return json({ message: 'Not allowed' }, 403);
    if (reportId === 'profit-and-loss') {
      const earlier = (url.searchParams.get('startDate') || '').startsWith(lastYear);
      if (options.emptyBook) return json({ reportId, rows: [], metadata: zeroMeta, emptyMessage: 'Nothing found' });
      const meta = earlier ? (options.zeroLastYear ? zeroMeta : beforeMeta) : nowMeta;
      const labels = url.searchParams.get('labels') || '';
      const income = labels === 'location=cedar' ? 9_000_000 : meta.incomeTotalCents;
      return json({
        reportId, rows: [], metadata: { ...meta, incomeTotalCents: income, ...(earlier ? { ratesUsed: options.beforeRates ?? [] } : { ratesUsed: options.rates ?? [] }) }, emptyMessage: 'Nothing found',
      });
    }
    if (reportId === 'open-bills') {
      if (options.emptyBook) return json({ reportId, rows: [], metadata: { openCents: 0, lateCents: 0, documentCount: 0, hasDocuments: false }, emptyMessage: 'No open vendor payables.' });
      if (options.emptyBills) return json({ reportId, rows: [], metadata: { openCents: 0, lateCents: 0, documentCount: 0, hasDocuments: true }, emptyMessage: 'No open vendor payables.' });
      return json(billsAnswer(options.billsCount ?? 2, options.singleBill));
    }
    if (reportId === 'open-invoices') {
      if (options.invoiceGroup) return json(invoicesAnswer());
      return json({ reportId, rows: [], metadata: { openCents: 0, lateCents: 0, documentCount: 0, hasDocuments: false }, emptyMessage: 'No open receivables.' });
    }
    if (reportId === 'books-overview') {
      if (options.monthEnd && !options.emptyBook) {
        return json({ reportId, rows: [{ id: 'monthEnd', cells: { item: 'Month-end steps left', count: 2 } }], metadata: { monthEnd: { month: '2026-11', monthIs: 'soft', stepsLeft: ['a', 'b'] } }, emptyMessage: 'Nothing found' });
      }
      return json({ reportId, rows: [], metadata: {}, emptyMessage: 'Nothing found' });
    }
    if (reportId === 'balance-sheet') return json({ reportId, rows: [], metadata: {}, emptyMessage: 'Nothing found' });
    return json({ message: 'Unknown report' }, 404);
  }) as typeof fetch;
  return asked;
}

async function openFirstPage(): Promise<void> {
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-page')));
  await waitFor(() => assert.ok(screen.getByTestId('first-do')));
}

test('first page: two late bills are one group in Do this first, with the report lateCents and no repeated scope', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /Do this first/);
  assert.match(first.textContent!, new RegExp(`2 bills are late, ${esc(money(218_000))}`));
  assert.equal(within(first).getByRole('button').textContent, 'Open unpaid bills');
  const needs = screen.getByTestId('first-needs');
  assert.match(needs.textContent!, /Needs you/);
  assert.match(needs.textContent!, /Nothing else needs you today/);
  const stand = screen.getByTestId('first-stand');
  assert.match(stand.textContent!, /Sales and other income/);
  assert.doesNotMatch(stand.textContent!, /Money in/);
  assert.match(stand.textContent!, new RegExp(esc(money(13_475_000))));
  assert.match(stand.textContent!, /Profit/);
  assert.match(stand.textContent!, /2 bills · \$2,180\.00 overdue/);
  assert.match(stand.textContent!, /Same as last year/);
  assert.equal(screen.getAllByText('All books').length, 1, 'All books is said once');
  assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('startDate') === dates.period.startDate && item.params.get('endDate') === dates.period.endDate));
  assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('startDate') === dates.before.startDate && item.params.get('endDate') === dates.before.endDate));
  assert.ok(asked.some(item => item.reportId === 'open-bills' && item.params.get('asOfDate') === today));
});

test('a single late bill is still named as before', async () => {
  setUp();
  stubReports({ singleBill: true });
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /Oakview Contractors bill BILL-2025-001 needs paying/);
  assert.match(first.textContent!, new RegExp(`${esc(money(148_000))} was due May 20, 2025 · 559 days late`));
  assert.equal(within(first).getByRole('button').textContent, 'Open bill');
  assert.match(screen.getByTestId('first-stand').textContent!, /1 bill · \$1,480\.00 overdue/);
});

test('many late invoices are one group with Open late invoices and the report lateCents', async () => {
  setUp();
  stubReports({ invoiceGroup: true, singleBill: true });
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /Oakview Contractors bill BILL-2025-001 needs paying/);
  const needs = screen.getByTestId('first-needs');
  assert.match(needs.textContent!, new RegExp(`2 invoices are late, ${esc(money(531_000))}`));
  assert.ok(within(needs).getByRole('button', { name: 'Open late invoices' }));
  assert.match(screen.getByTestId('first-stand').textContent!, /2 invoices · \$5,310\.00 overdue/);
});

test('first page works with AI off: open, refresh and filter call only official reports and who-did-what', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  const before = asked.length;
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'location=cedar' } });
  await waitFor(() => assert.ok(asked.slice(before).some(item => item.params.get('labels') === 'location=cedar')));
  const afterFilter = asked.length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => assert.ok(asked.length > afterFilter));
  assert.ok(asked.every(item => item.url.startsWith('/api/v1/reports/registry/') || item.url.includes('/who-did-what')));
  assert.equal(asked.filter(item => /assistant|flo|credit|ai-|gemini/i.test(item.url)).length, 0, 'no AI call and no credits');
  assert.equal(asked.filter(item => item.url.includes('/who-did-what')).length, 2, 'who-did-what is read again on Refresh, without AI');
});

test('last year zero says no figures for the same dates last year, never an empty percent', async () => {
  setUp();
  stubReports({ zeroLastYear: true });
  await openFirstPage();
  const stand = screen.getByTestId('first-stand');
  assert.match(stand.textContent!, /No figures for the same dates last year/);
  assert.doesNotMatch(stand.textContent!, /\(\) %/);
  assert.doesNotMatch(stand.textContent!, /Up \$/);
});

test('two currencies show the rate used, taken from the shown period report only', async () => {
  setUp();
  stubReports({ rates: [{ currency: 'EUR', min: 1.1, max: 1.1 }], beforeRates: [{ currency: 'EUR', min: 1.5, max: 1.5 }] });
  await openFirstPage();
  const rates = screen.getByTestId('first-page-rates').textContent!;
  assert.ok(rates.includes('1 EUR = 1.10 USD'));
  assert.ok(!rates.includes('1.50'), 'the earlier period rate is not shown');
});

test('a deleted label falls back to all books in plain words', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'location=cedar' } });
  await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=cedar')));
  act(() => { useLedgerStore.getState().setDimensionNodes([] as never); });
  await waitFor(() => assert.ok(screen.getByText(/That label is no longer in these books\. Showing all books\./)));
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && !item.params.get('labels'))));
  assert.equal(screen.queryByLabelText('Show'), null, 'no empty filter is left behind');
});

test('a person with fewer rights sees no Undo, and a refused report says not allowed for you', async () => {
  setUp('viewer');
  stubReports();
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-done')));
  await waitFor(() => assert.ok(screen.getByText(/Not allowed for you: your role can look around/)));
  assert.equal(screen.queryAllByRole('button', { name: /Undo:/ }).length, 0, 'no undo for a viewer');
  assert.ok(screen.getByRole('button', { name: 'Open: Recorded November electricity for Alder Shop' }), 'opening a record is still allowed');
  cleanup();
  sessionStorage.clear();

  setUp('viewer');
  stubReports({ forbid: ['profit-and-loss'] });
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByText('Not allowed for you')));
  assert.ok(screen.getByText('Your role cannot see these figures.'));
});

test('Needs you shows at most five, most urgent first, then Show all', async () => {
  setUp();
  stubReports({ billsCount: 8 });
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /2 bills are late/);
  const needs = screen.getByTestId('first-needs');
  assert.equal(within(needs).getAllByRole('listitem').length, 5);
  const showAll = within(needs).getByRole('button', { name: 'Show all (6)' });
  fireEvent.click(showAll);
  assert.equal(within(needs).getAllByRole('listitem').length, 6);
  assert.ok(within(needs).getByRole('button', { name: 'Show fewer' }));
});

test('a guest opens the first page with the made-up sample books; nothing leaves the browser and what a guest cannot do is said', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: 'Five shops', currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] }] } as never);
    loadGuestSampleBook('five-shops');
    let fetched = 0;
    globalThis.fetch = (async () => { fetched += 1; throw new Error('a guest first page must not call the server'); }) as typeof fetch;
    render(<OwnPagesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
    await waitFor(() => assert.ok(screen.getByText(/2 bills are late/)), { timeout: 10000 });
    assert.match(screen.getByTestId('first-do').textContent!, /2 bills are late/);
    assert.ok(screen.getByRole('button', { name: 'Open unpaid bills' }));
    const quick = screen.getByTestId('first-quick');
    assert.ok(within(quick).getByRole('button', { name: 'Enter bill' }), 'a guest has the same quick buttons as an owner');
    assert.ok(within(quick).getByRole('button', { name: 'Upload receipt' }));
    assert.equal(screen.queryByRole('button', { name: /Undo:/ }), null);
    assert.ok(screen.getByText(/Sample books stay in this browser\. You can add and change records here; undo and history are not kept\./));
    assert.ok(screen.getByText(/Not possible here/));
    assert.ok(screen.getByText(/keep no history of who did what/));
    assert.equal(fetched, 0, 'no request leaves the browser');
  } finally {
    endGuestDatabase();
  }
});

test('the guest sample offer button reads Try a sample offer in Hebrew and Spanish', async () => {
  for (const [language, expected] of [['he', 'נסו הצעה לדוגמה'], ['es', 'Probar una oferta de ejemplo']] as const) {
    await loadAreaText(language, 'own-pages');
    setChosenLanguage(language);
    useUIStore.setState({ language });
    startGuestDatabase();
    try {
      initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
      useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: 'Simple sample business', currency: 'USD', dimensions: [] }] } as never);
      loadGuestSampleBook('simple');
      render(<OwnPagesView />);
      const offer = screen.getByTestId('guest-sample-offer');
      await waitFor(() => assert.ok(within(offer).getByRole('button', { name: expected })), { timeout: 10000 });
    } finally {
      cleanup();
      endGuestDatabase();
      setChosenLanguage('en');
      useUIStore.setState({ language: 'en' });
    }
  }
});

test('each guest sample offer shows and saves its page title in Hebrew and Spanish', async () => {
  for (const [language, rows] of [['he', heOwnPages], ['es', esOwnPages]] as const) {
    try {
      await loadAreaText(language, 'own-pages');
      setChosenLanguage(language);
      useUIStore.setState({ language });
      for (const kind of ['simple', 'five-shops', 'complex'] as const) {
        startGuestDatabase();
        try {
          initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
          const book = buildGuestSampleBook(kind, today);
          useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: book.name, currency: 'USD', dimensions: book.dimensions }] } as never);
          loadGuestSampleBook(kind, today);
          globalThis.fetch = (async () => { throw new Error('a guest sample offer must not call the server'); }) as typeof fetch;
          render(<OwnPagesView />);
          const offer = await screen.findByTestId('guest-sample-offer', {}, { timeout: 15000 });
          await waitFor(() => assert.ok(within(offer).getByRole('button', { name: rows.guestOfferTry })), { timeout: 15000 });
          fireEvent.click(within(offer).getByRole('button', { name: rows.guestOfferTry }));
          const expected = kind === 'five-shops' ? rows.fiveShopsPageName : rows.samplePageName;
          const title = await screen.findByLabelText(rows.offerName) as HTMLInputElement;
          assert.equal(title.value, expected, `${language}/${kind}: preview title follows the language`);
          fireEvent.click(screen.getByRole('button', { name: rows.offerKeep }));
          await waitFor(() => assert.ok(screen.getByRole('heading', { name: expected })), { timeout: 10000 });
          const stored = Object.keys(localStorage).filter(key => key.includes('own-pages')).map(key => localStorage.getItem(key) ?? '').join(' ');
          assert.ok(stored.includes(expected), `${language}/${kind}: saved title follows the language`);
        } finally {
          cleanup();
          localStorage.clear();
          endGuestDatabase();
        }
      }
    } finally {
      setChosenLanguage('en');
      useUIStore.setState({ language: 'en' });
    }
  }
});

test('five-shops guest vendor page shows the $250 part payment and keeps the payable total matching', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: 'Five shops', currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] }] } as never);
    loadGuestSampleBook('five-shops', today);
    globalThis.fetch = (async () => { throw new Error('a guest vendor page must not call the server'); }) as typeof fetch;
    render(<VendorRecordPage vendorId="vendor-contractor" onBack={() => {}} />);
    await waitFor(() => assert.ok(screen.getByText('Oakview Contractors')));
    await waitFor(() => assert.ok(screen.getByText(/Payments Made \(1\)/i)));
    assert.match(screen.getByText('Total Disbursements').parentElement?.textContent ?? '', /\$250\.00/, 'the paid card shows the $250 part payment');
    assert.ok(screen.getByText('-$250.00'), 'the payment row shows the $250 part payment');
    const aging = await runGuestReport(`/api/v1/reports/registry/ap-aging-summary?workspaceId=guest&asOfDate=${today}`);
    const agingTotal = aging.rows.filter(row => row.id.startsWith('party:')).reduce((sum, row) => sum + Number(row.cells.totalCents ?? 0), 0);
    const sheet = await runGuestReport(`/api/v1/reports/registry/balance-sheet?workspaceId=guest&endDate=${today}`);
    const ap = Number(sheet.rows.find(row => row.id === 'acc:shop-ap')?.cells.balanceCents ?? NaN);
    assert.equal(agingTotal, 218_000, 'the two open contractor bills total $2,180');
    assert.equal(Math.abs(ap), agingTotal, 'accounts payable on the balance sheet still equals the open bills');
  } finally {
    endGuestDatabase();
  }
});

test('when nothing waits, the calm line stands once and Needs you adds no empty list', async () => {
  setUp();
  stubReports({ emptyBills: true });
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-do')));
  await waitFor(() => assert.equal(screen.getAllByText('Nothing needs you today.').length, 1));
  assert.equal(screen.queryByTestId('first-needs'), null);
});

test('an empty book says Your books are empty once, with its line and two buttons, and leaves out How you stand', async () => {
  setUp();
  stubReports({ emptyBook: true });
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /Your books are empty/);
  assert.match(first.textContent!, /Record your first sale, or bring in your data from another program\./);
  assert.match(first.textContent!, /Record your first sale/);
  assert.match(first.textContent!, /Bring in your data/);
  assert.doesNotMatch(first.textContent!, /Open reports/);
  assert.equal(screen.getAllByText('Your books are empty').length, 1, 'the empty sentence is said once');
  assert.doesNotMatch(screen.getByTestId('first-page').textContent!, /Nothing found in these books yet/);
  assert.ok(within(first).getByRole('button', { name: 'Record your first sale' }));
  assert.ok(within(first).getByRole('button', { name: 'Bring in your data' }));
  assert.equal(screen.queryByTestId('first-stand'), null, 'How you stand is left out for an empty book');
  assert.equal(screen.queryByText('How you stand'), null);
});

test('month-end says the month and year in words, not 2026-11', async () => {
  setUp();
  stubReports({ monthEnd: true });
  await openFirstPage();
  const needs = screen.getByTestId('first-needs');
  assert.match(needs.textContent!, /Since November 2026 ended\./);
  assert.doesNotMatch(needs.textContent!, /Since 2026-11/);
});

test('signed in reads the reports once, asks no entry/invoice/bill collection and does not ask again when collections arrive', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  const count = (id: string) => asked.filter(item => item.reportId === id).length;
  assert.equal(count('profit-and-loss'), 2, 'current and earlier period, once each');
  assert.equal(count('books-overview'), 1);
  assert.equal(count('open-bills'), 1);
  assert.equal(count('open-invoices'), 1);
  assert.equal(count('balance-sheet'), 1);
  assert.equal(asked.filter(item => item.url.includes('/who-did-what')).length, 1);
  assert.equal(asked.length, 7, 'six official reports and one who-did-what request');
  const needed = useDataNeedsStore.getState().asked;
  assert.ok(!needed.includes('transactions'), 'all entries are not loaded');
  assert.ok(!needed.includes('invoices'), 'all invoices are not loaded');
  assert.ok(!needed.includes('bills'), 'all bills are not loaded');
  assert.ok(needed.includes('projects'), 'projects are asked for the Open projects button');
  act(() => {
    useDataNeedsStore.getState().markLoaded('accounts');
    useDataNeedsStore.getState().markLoaded('projects');
    useDataNeedsStore.getState().markLoaded('vendors');
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  assert.equal(asked.length, 7, 'no report is asked again when collections arrive');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => assert.equal(asked.length, 14));
  assert.equal(asked.filter(item => item.url.includes('/who-did-what')).length, 2);
});

test('a guest presses both late buttons and lands on the normal sales and purchases lists, oldest due first', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: 'Complex sample', currency: 'USD', dimensions: [] }] } as never);
    loadGuestSampleBook('complex');
    globalThis.fetch = (async () => { throw new Error('a guest list must not call the server'); }) as typeof fetch;
    render(<OwnPagesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open unpaid bills' })), { timeout: 15000 });
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open late invoices' })), { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Open late invoices' }));
    assert.equal(useUIStore.getState().activeTab, 'sales');
    assert.equal(useUIStore.getState().listSortRequest?.tab, 'sales');
    assert.equal(useUIStore.getState().listSortRequest?.columnId, 'dueDate');
    assert.equal(useUIStore.getState().listSortRequest?.direction, 'asc');
    assert.equal(useUIStore.getState().listSortRequest?.lateOnly, true);
    assert.equal(screen.queryByText(/open-invoices/), null, 'the technical report name is not shown');
    fireEvent.click(screen.getByRole('button', { name: 'Open unpaid bills' }));
    assert.equal(useUIStore.getState().activeTab, 'purchases');
    assert.equal(useUIStore.getState().listSortRequest?.tab, 'purchases');
    assert.equal(useUIStore.getState().listSortRequest?.columnId, 'dueDate');
    assert.equal(useUIStore.getState().listSortRequest?.direction, 'asc');
    assert.equal(useUIStore.getState().listSortRequest?.lateOnly, true);
    assert.equal(screen.queryByText(/open-bills/), null, 'the technical report name is not shown');
    assert.equal(screen.queryByText(/This action needs a signed-in workspace/), null);
  } finally {
    endGuestDatabase();
  }
});

test('the mark opens the feedback window, and one press goes back to My pages', async () => {
  setUp();
  stubReports();
  let feedback = 0;
  const listener = () => { feedback += 1; };
  window.addEventListener('ledgerflow:feedback', listener);
  try {
    render(<OwnPagesView />);
    const mark = screen.getByRole('button', { name: 'New: tell us what you think' });
    fireEvent.click(mark);
    assert.equal(feedback, 1);
    fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
    await waitFor(() => assert.ok(screen.getByTestId('first-page')));
    fireEvent.click(screen.getByRole('button', { name: 'Back to My pages' }));
    await waitFor(() => assert.ok(screen.getByTestId('first-page-try')));
    assert.equal(screen.queryByTestId('first-page'), null);
  } finally {
    window.removeEventListener('ledgerflow:feedback', listener);
  }
});
