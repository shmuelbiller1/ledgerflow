/**
 * Personal pages PR2 ("Keep this"): write, save, read back, compare; choices; entries behind a figure; a kept page
 * opens and refreshes with AI turned off; Flo's offer keeps or drops.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from '../server/db/firestore';
import { executeAgentRead } from '../server/services/agentOperations';
import type { OfferPageInput } from '../areas/reports/domain/personalPages/offer';
import { offerPageFromInput, offerPageInput, parseOwnPageOffer } from '../areas/reports/domain/personalPages/offer';
import { FloOwnPageOffer } from '../areas/reports/ui/FloOwnPageOffer';
import OwnPagesView from '../components/reporting/OwnPagesView';
import { useOwnPages } from '../hooks/useOwnPages';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import {
  brickProblem, checkRecipe, ownPageFromLink, ownPagePeriod, ownPagesKey, parseRecipeStore, RECIPE_VERSION_WITH_CHOICE_SETS, withRecipe,
  type OwnPage, type PageRecipe,
} from '../lib/ownPages';
import { formatMoney } from '../lib/moneyFormat';
import { workspaceToday } from '../lib/utils';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { FIVE_SHOPS } from './helpers/fiveShops';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
afterEach(() => {
  cleanup(); globalThis.fetch = realFetch; localStorage.clear(); window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.getState().setDimensionNodes([]);
  useLedgerStore.getState().setAccounts([]);
  useLedgerStore.getState().setVendors([]);
  useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
});

const SHOP_CHOICE = { id: 'shop', name: 'Shop', value: 'alder', sets: 'label', label: 'location' } as const;

function shopRecipe(over: Partial<PageRecipe> = {}): PageRecipe {
  const checked = checkRecipe({
    version: 3, id: 'page-shops', name: 'My shops', layer: 'person',
    choices: [SHOP_CHOICE],
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['shop'] }],
    ...over,
  });
  assert.ok(checked, 'the test recipe passes the recipe checks');
  return checked;
}

function setUp(presave?: PageRecipe): void {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.getState().setDimensionNodes(FIVE_SHOPS.map(shop => ({
    id: shop.id, dimensionId: 'location', description: shop.name, status: 'active',
  })) as never);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  if (presave) {
    const result = withRecipe(null, presave);
    assert.ok(!('problem' in result));
    localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), result.text);
  }
}

function reportAnswer(reportId: string, params: URLSearchParams, amount?: number) {
  const baseCurrency = 'USD';
  const scope = { workspaceId: 'component-workspace', baseCurrency, timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
  if (reportId === 'general-ledger') {
    return {
      reportId, title: 'General Ledger', category: 'ledger', generatedAt: '2026-12-27T00:00:00Z', scope,
      columns: [
        { id: 'date', header: 'Date', kind: 'date' }, { id: 'account', header: 'Account', kind: 'text' },
        { id: 'description', header: 'Description', kind: 'text' }, { id: 'reference', header: 'Reference', kind: 'text' },
        { id: 'debitCents', header: 'Debit', kind: 'money_cents' }, { id: 'creditCents', header: 'Credit', kind: 'money_cents' },
        { id: 'runningBalanceCents', header: 'Balance', kind: 'money_cents' },
      ],
      rows: [{ id: 'gl:entry:shop-electricity:tx-1:0', depth: 1, cells: {
        date: '2026-01-12', account: '5100 — Electricity', description: 'Electricity Alder January', reference: 'FH-1',
        debitCents: 111100, creditCents: 0, runningBalanceCents: 111100,
      } }],
      totals: { date: '', account: 'Total Period Activity', description: '', reference: '', debitCents: 111100, creditCents: 0, runningBalanceCents: null },
      emptyMessage: 'No entries', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
    };
  }
  const value = amount ?? 111100;
  return {
    reportId, title: 'Profit and Loss', category: 'financial_statement', generatedAt: '2026-12-27T00:00:00Z', scope,
    columns: [
      { id: 'code', header: 'Code', kind: 'text' }, { id: 'account', header: 'Account', kind: 'text' },
      { id: 'section', header: 'Section', kind: 'text' }, { id: 'amountCents', header: 'Amount', kind: 'money_cents' },
    ],
    rows: [{ id: 'acc:shop-electricity', depth: 1, cells: {
      code: '5100', account: 'Electricity', section: 'Operating Expenses', amountCents: value,
    }, drilldown: { kind: 'account', targetId: 'shop-electricity', ...(params.get('startDate') ? { startDate: params.get('startDate')! } : {}), ...(params.get('endDate') ? { endDate: params.get('endDate')! } : {}) } }],
    totals: { code: '', account: 'Net Income', section: 'Summary', amountCents: value },
    emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
  };
}

interface Asked { url: string; reportId: string; params: URLSearchParams }
function stubReports(options: { refuseGL?: boolean; nextAmount?: () => number } = {}): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    const reportId = url.pathname.split('/').pop() || '';
    asked.push({ url: url.pathname + url.search, reportId, params: url.searchParams });
    if (!url.pathname.startsWith('/api/v1/reports/registry/')) {
      return new Response(JSON.stringify({ message: 'Not a report request' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    if (reportId === 'general-ledger' && options.refuseGL) {
      return new Response(JSON.stringify({ message: 'You do not have permission to open entries.' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    let amount: number | undefined;
    if (reportId === 'profit-and-loss') {
      const labels = url.searchParams.get('labels') || '';
      const lastYear = (url.searchParams.get('startDate') || '').startsWith('2025');
      if (lastYear) amount = 555500;
      else if (options.nextAmount) amount = options.nextAmount();
      else if (labels === 'location=birch') amount = 222200;
      else if (labels === 'location=cedar') amount = 333300;
      else if (labels === 'location=alder') amount = 111100;
      else amount = 999900;
    }
    return new Response(JSON.stringify(reportAnswer(reportId, url.searchParams, amount)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}

function SaveProbe({ recipe }: { recipe: PageRecipe }) {
  const api = useOwnPages();
  return <button type="button" onClick={() => { const saved = api.saveRecipe(recipe); (window as unknown as { __saveResult?: unknown }).__saveResult = saved; }}>Probe save</button>;
}

function SavePageProbe({ page, replaces }: { page: OwnPage; replaces?: string }) {
  const api = useOwnPages();
  return <button type="button" onClick={() => { const saved = api.save(page, replaces); (window as unknown as { __saveResult?: unknown }).__saveResult = saved; }}>Probe save page</button>;
}

test('a page with a shop choice is saved, read back as written, and compares each shop with last year', async () => {
  setUp();
  const asked = stubReports();
  const recipe = shopRecipe();
  const probe = render(<SaveProbe recipe={recipe} />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save' }));
  const saved = (window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult;
  assert.equal(saved?.ok, true);
  probe.unmount();
  const storedText = localStorage.getItem(ownPagesKey('test-user', 'component-workspace'));
  assert.ok(storedText);
  const stored = parseRecipeStore(storedText);
  assert.equal(stored.recipes.length, 1);
  assert.deepEqual(stored.recipes[0], recipe, 'read back exactly as written: id, choice meaning and listensTo stay');
  assert.equal(stored.recipes[0].version, RECIPE_VERSION_WITH_CHOICE_SETS);
  assert.equal(JSON.parse(storedText).pages[0].version, 3, 'a page with sets is stored as version 3');

  render(<OwnPagesView />);
  assert.ok(screen.getByRole('heading', { name: 'My shops' }));
  const select = screen.getByLabelText('Shop') as HTMLSelectElement;
  assert.deepEqual(Array.from(select.options).map(o => o.textContent), ['All Shop', ...FIVE_SHOPS.map(h => h.name)]);
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'profit-and-loss' && a.params.get('labels') === 'location=alder' && a.params.get('startDate') === '2026-01-01')));
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(111100, 'USD'))));

  // change the Shop choice: new requests and new figures; the saved page is not changed
  fireEvent.change(select, { target: { value: 'birch' } });
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'profit-and-loss' && a.params.get('labels') === 'location=birch')));
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(222200, 'USD'))));
  assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(555500, 'USD')), 'last year sits beside this year');
  assert.equal(parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0].choices[0].value, 'alder', 'a choice changes only the screen');

  // change, save, then remove the page later
  fireEvent.click(screen.getByRole('button', { name: 'Change page' }));
  fireEvent.change(screen.getByLabelText('Name of the page'), { target: { value: 'Our shops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  const changed = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(changed.name, 'Our shops');
  assert.equal(changed.id, recipe.id, 'a rename keeps the page id');
  assert.deepEqual(changed.choices, recipe.choices, 'the editor keeps the choice and its meaning');
  assert.deepEqual(changed.bricks[0].listensTo, ['shop']);
  fireEvent.click(screen.getByRole('button', { name: 'Remove page' }));
  assert.equal(parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes.length, 0);
});

test('with AI turned off a kept page opens, changes its choice and refreshes, asking only the report server', async () => {
  const recipe = shopRecipe();
  setUp(recipe);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, aiAnswers: 'off' } as never] });
  let updated = 111100;
  const asked = stubReports({ nextAmount: () => updated });
  render(<OwnPagesView />);
  assert.ok(screen.getByRole('heading', { name: 'My shops' }));
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(111100, 'USD'))));
  const before = asked.length;
  fireEvent.change(screen.getByLabelText('Shop'), { target: { value: 'cedar' } });
  await waitFor(() => assert.ok(asked.slice(before).some(a => a.params.get('labels') === 'location=cedar')));
  const afterChoice = asked.length;
  updated = 400400;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(400400, 'USD'))));
  assert.ok(asked.length > afterChoice, 'refresh reads the reports again');
  assert.ok(asked.every(a => a.reportId === 'profit-and-loss'), 'nothing but the reports is asked');
  assert.ok(asked.every(a => a.url.startsWith('/api/v1/reports/registry/')), 'no assistant or AI call');
  assert.equal(asked.filter(a => /assistant|flo|ai/i.test(a.url)).length, 0);
});

test('the inspect action opens the entries behind an account figure, or shows the server refusal', async () => {
  setUp(shopRecipe());
  const asked = stubReports();
  render(<OwnPagesView />);
  const inspect = await screen.findByRole('button', { name: /Drill down into/ });
  fireEvent.click(inspect);
  const today = workspaceToday();
  const expected = ownPagePeriod('this-year', today);
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'general-ledger' && a.params.get('accountId') === 'shop-electricity' && a.params.get('startDate') === expected.startDate && a.params.get('endDate') === expected.endDate && a.params.get('labels') === 'location=alder')));
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'general-ledger' && a.params.get('accountId') === 'shop-electricity' && a.params.get('startDate') === '2025-01-01' && a.params.get('endDate') === '2025-12-31' && a.params.get('labels') === 'location=alder')));
  await waitFor(() => assert.match(screen.getByTestId('own-page-entries').textContent!, /Electricity Alder January/));
  const entriesText = screen.getByTestId('own-page-entries').textContent!;
  assert.match(entriesText, /This period: Entries from/, 'the cut-off list names the current period');
  assert.match(entriesText, /Earlier period: Entries from/, 'the cut-off list names the comparison period');
  assert.ok(screen.getByTestId('own-page-entries').querySelector('th')?.textContent !== undefined);
  assert.match(entriesText, /Period/, 'the comparison column is present');
  assert.match(entriesText, /This period/, 'rows say their period');
  assert.match(entriesText, /Earlier period/, 'earlier rows are in the same list');
  cleanup();

  setUp(shopRecipe());
  stubReports({ refuseGL: true });
  render(<OwnPagesView />);
  fireEvent.click(await screen.findByRole('button', { name: /Drill down into/ }));
  await waitFor(() => assert.match(screen.getByTestId('own-page-entries').textContent!, /You do not have permission to open entries\./));
  assert.ok(!screen.getByTestId('own-page-entries').textContent!.includes('Electricity Alder January'), 'a refusal shows no figures');
});

test('a person with fewer rights sees the server refusal and no figures', async () => {
  setUp(shopRecipe());
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'You do not have permission to open this report.' }), {
    status: 403, headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;
  render(<OwnPagesView />);
  await waitFor(() => assert.match(screen.getByTestId('own-page-part').textContent!, /You do not have permission to open this report\./));
  assert.equal(screen.queryByRole('table'), null, 'a refusal shows no figures');
});

test('Flo offers a page: settings changed before keeping are stored, Not now stores nothing', async () => {
  setUp();
  stubReports();
  const recipe = shopRecipe();
  const first = render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(111100, 'USD'))));
  fireEvent.change(screen.getByLabelText('Page name'), { target: { value: 'Our shops' } });
  fireEvent.change(screen.getByLabelText('Choice Shop'), { target: { value: 'birch' } });
  fireEvent.change(screen.getByLabelText('Profit & Loss Period'), { target: { value: 'last-year' } });
  fireEvent.change(screen.getByLabelText('Profit & Loss Compare with'), { target: { value: 'previous' } });
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(222200, 'USD')), 'the preview follows the settings'));
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('status').textContent!, /Kept in My pages/);
  const kept = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(kept.name, 'Our shops');
  assert.equal(kept.choices[0].value, 'birch');
  assert.equal(kept.bricks[0].period, 'last-year');
  assert.equal(kept.bricks[0].compare, 'previous');
  assert.deepEqual(kept.bricks[0].listensTo, ['shop']);
  assert.equal(kept.id, recipe.id);
  first.unmount();

  localStorage.clear();
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  assert.equal(screen.queryByRole('group', { name: 'Flo made a page for you' }), null);
  assert.equal(Object.keys(localStorage).filter(key => key.includes('own-pages')).length, 0, 'Not now saves nothing');
});

test('a bad offer is refused before it is shown, and offer_page saves nothing and reads no books', async () => {
  const valid = offerPageInput.parse({ name: 'My shops', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] });
  const ok = offerPageFromInput(valid, 'offer-page');
  assert.ok(ok);
  assert.equal(parseOwnPageOffer(ok)?.name, 'My shops');

  const badInputs: OfferPageInput[] = [
    { name: 'Bad report', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] },
    { name: 'Code brick', bricks: [{ id: 'b1', kind: 'video', report: 'profit-and-loss', period: 'this-year' }] },
    { name: 'Too many', bricks: Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, report: 'profit-and-loss', period: 'this-year' })) },
    { name: 'Bad choice', choices: [{ id: 'c', name: 'When', values: ['nope'], value: 'nope', sets: 'period' as const }], bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', listensTo: ['c'] }] },
    { name: 'Bad label choice', choices: [{ id: 'c', name: 'Shop', values: ['alder'], value: 'alder', sets: 'label' as const }], bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', listensTo: ['c'] }] },
  ];
  for (const input of badInputs) assert.equal(offerPageFromInput(input, 'offer-bad'), null, input.name);
  assert.equal(parseOwnPageOffer({ ...ok, bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] }), null);
  assert.equal(parseOwnPageOffer({ ...ok, html: '<script>alert(1)</script>' }), null);
  assert.equal(parseOwnPageOffer('<script>alert(1)</script>'), null);

  // the server tool: valid offer returns a checked page; bad offer is 400; no books are read or written
  const db = new MemoryDb();
  seedWorkspace(db, 'ws-pages');
  const live = db as unknown as Firestore;
  const caller = { user: owner, workspaceId: 'ws-pages', workspace: db.read('workspaces/ws-pages')!, policy: 'sandbox' as const };
  const handle = { live, books: {} as Firestore, workspaceId: 'ws-pages', sandboxId: 'sbx-1' };
  const answer = await executeAgentRead(caller, handle, 'offer_page', { name: 'My shops', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] });
  assert.equal(answer.status, 200);
  const page = parseOwnPageOffer((answer.body as { page?: unknown }).page);
  assert.equal(page?.name, 'My shops');
  assert.equal(db.directWriteCount, 0, 'offer_page writes nothing');
  await assert.rejects(executeAgentRead(caller, handle, 'offer_page', { name: 'Bad', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] }), /personal page checks/);
});

test('shop options come from the books: a sixth shop and All Shop appear, a rename stays chosen, a deleted one says so', async () => {
  setUp(shopRecipe());
  useLedgerStore.getState().setDimensionNodes([
    ...FIVE_SHOPS.map(shop => ({ id: shop.id, dimensionId: 'location', description: shop.name, status: 'active' })),
    { id: 'fir', dimensionId: 'location', description: 'Fir Shop', status: 'active' },
  ] as never);
  let asked = stubReports();
  let view = render(<OwnPagesView />);
  const select = screen.getByLabelText('Shop') as HTMLSelectElement;
  assert.ok(Array.from(select.options).some(option => option.textContent === 'Fir Shop'), 'the sixth shop is in the list');
  assert.equal(Array.from(select.options).some(option => option.textContent === 'All Shop'), true, 'All Shop is a choice');
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('labels') === 'location=alder')));
  view.unmount();
  cleanup();

  setUp(shopRecipe());
  useLedgerStore.getState().setDimensionNodes(FIVE_SHOPS.map(shop => ({
    id: shop.id, dimensionId: 'location', description: shop.id === 'alder' ? 'Alder Manor' : shop.name, status: 'active',
  })) as never);
  asked = stubReports();
  view = render(<OwnPagesView />);
  const renamed = screen.getByLabelText('Shop') as HTMLSelectElement;
  assert.equal(renamed.value, 'alder');
  assert.equal(renamed.options[renamed.selectedIndex].textContent, 'Alder Manor');
  await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=alder')));
  view.unmount();
  cleanup();

  setUp(shopRecipe());
  useLedgerStore.getState().setDimensionNodes(FIVE_SHOPS.filter(shop => shop.id !== 'alder').map(shop => ({
    id: shop.id, dimensionId: 'location', description: shop.name, status: 'active',
  })) as never);
  asked = stubReports();
  view = render(<OwnPagesView />);
  assert.ok(screen.getAllByText(/not in these books/).length > 0);
  assert.equal((screen.getByLabelText('Shop') as HTMLSelectElement).value, 'alder', 'the deleted value is not turned into All');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.length, 0, 'no report is asked for a deleted value');
  assert.equal(screen.queryByRole('table'), null);
  view.unmount();
  cleanup();

  setUp(shopRecipe());
  asked = stubReports();
  render(<OwnPagesView />);
  await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=alder')));
  const beforeAll = asked.length;
  fireEvent.change(screen.getByLabelText('Shop'), { target: { value: '' } });
  await waitFor(() => assert.ok(asked.slice(beforeAll).some(item => item.reportId === 'profit-and-loss' && item.params.get('labels') === null)));
});

test('a shop choice narrows a brick own label clause and says so when nothing fits', async () => {
  setUp();
  const narrow = shopRecipe({
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: 'location=alder|birch', listensTo: ['shop'] }],
  });
  setUp(narrow);
  const asked = stubReports();
  render(<OwnPagesView />);
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('labels') === 'location=alder')));
  const before = asked.length;
  fireEvent.change(screen.getByLabelText('Shop'), { target: { value: 'cedar' } });
  await waitFor(() => assert.match(screen.getByTestId('own-page-part').textContent!, /does not include this choice/));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.slice(before).some(item => item.params.get('labels') === 'location=cedar'), false, 'shop C is never asked for when the brick is for A or B');
  assert.equal(screen.queryByRole('table'), null);
  fireEvent.change(screen.getByLabelText('Shop'), { target: { value: 'birch' } });
  await waitFor(() => assert.ok(asked.slice(before).some(item => item.params.get('labels') === 'location=birch')));
});

test('a brick that promises one figure shows only that row from the report, and calculated rows have no inspect button', async () => {
  setUp();
  const recipe = checkRecipe({
    version: 2, id: 'page-one-row', name: 'One row', layer: 'person', choices: [],
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', account: 'shop-electricity' }],
  });
  assert.ok(recipe);
  setUp(recipe);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    const output = reportAnswer('profit-and-loss', url.searchParams) as unknown as { rows: unknown[] };
    output.rows = [
      output.rows[0],
      { id: 'acc:shop-income', depth: 1, cells: { code: '4000', account: 'Sales income', section: 'Income', amountCents: 500000 }, drilldown: { kind: 'account', targetId: 'shop-income' } } as never,
      { id: 'subtotal:income', emphasis: 'subtotal', cells: { code: '', account: 'Total Income', section: 'Income', amountCents: 500000 } } as never,
    ];
    return new Response(JSON.stringify(output), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<OwnPagesView />);
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, /Electricity/));
  const table = screen.getByRole('table').textContent!;
  assert.ok(table.includes('Electricity'));
  assert.equal(table.includes('Sales income'), false, 'the other account row is not shown');
  assert.equal(table.includes('Net Income'), false, 'the whole report totals are not shown');
  cleanup();

  setUp(shopRecipe());
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    const output = reportAnswer('profit-and-loss', url.searchParams) as unknown as { rows: unknown[] };
    output.rows = [
      output.rows[0],
      { id: 'subtotal:income', emphasis: 'subtotal', cells: { code: '', account: 'Total Income', section: 'Income', amountCents: 500000 } } as never,
    ];
    return new Response(JSON.stringify(output), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<OwnPagesView />);
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, /Total Income/));
  assert.equal(screen.getAllByRole('button', { name: /Drill down into/ }).length, 1, 'the calculated row has no inspect button');
});

test('entries panel takes only the account behind a parent row and names the cut-off without a start date for a report at a date', async () => {
  setUp();
  useLedgerStore.getState().setAccounts([
    { id: 'utilities', name: 'Utilities', type: 'expense' },
    { id: 'electricity', name: 'Electricity', type: 'expense', parentId: 'utilities' },
  ] as never);
  const recipe = checkRecipe({
    version: 2, id: 'page-bs', name: 'Balance sheet', layer: 'person', choices: [],
    bricks: [{ id: 'bs', kind: 'report', report: 'balance-sheet', period: 'this-year', compare: 'none', labels: '' }],
  });
  assert.ok(recipe);
  setUp(recipe);
  const asked: string[] = [];
  const scope = { workspaceId: 'component-workspace', baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    asked.push(url.pathname + url.search);
    if (url.pathname.endsWith('/balance-sheet')) {
      return new Response(JSON.stringify({
        reportId: 'balance-sheet', title: 'Balance Sheet', category: 'financial_statement', generatedAt: '2026-12-27T00:00:00Z', scope,
        columns: [{ id: 'account', header: 'Account', kind: 'text' }, { id: 'balanceCents', header: 'Balance', kind: 'money_cents' }],
        rows: [{ id: 'acc:utilities', depth: 1, cells: { account: 'Utilities', balanceCents: 5000 }, drilldown: { kind: 'account', targetId: 'utilities' } }],
        emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(reportAnswer('general-ledger', url.searchParams)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<OwnPagesView />);
  fireEvent.click(await screen.findByRole('button', { name: /Drill down into/ }));
  await waitFor(() => assert.ok(asked.some(item => item.includes('/general-ledger') && item.includes('accountId=utilities'))));
  assert.equal(asked.some(item => item.includes('/general-ledger') && item.includes('accountId=electricity')), false, 'the balance sheet parent row holds its own amount only, so the child entries are not added');
  const ledgerRequests = asked.filter(item => item.includes('/general-ledger'));
  assert.ok(ledgerRequests.every(item => !item.includes('startDate=')), 'a report at a date sends no startDate');
  assert.match(screen.getByTestId('own-page-entries-cutoff').textContent!, /Entries through/);
  assert.equal(screen.getByTestId('own-page-entries-cutoff').textContent!.includes('Entries from'), false, 'no heading start date when none was sent');
});

test('a link to a page carries the chosen shop in the labels of every part that listens', async () => {
  setUp(shopRecipe());
  const asked = stubReports();
  let copied = '';
  const clipboard = { writeText: async (text: string) => { copied = text; } };
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  try {
    render(<OwnPagesView />);
    await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=alder')));
    fireEvent.change(screen.getByLabelText('Shop'), { target: { value: 'birch' } });
    await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=birch')));
    fireEvent.click(screen.getByRole('button', { name: /Copy link/ }));
    await waitFor(() => assert.ok(copied));
    const url = new URL(copied);
    const part = url.searchParams.get('part') || '';
    assert.match(decodeURIComponent(part), /location=birch/, 'the chosen shop is in the linked part labels');
    const read = ownPageFromLink(url.search);
    assert.ok(read && read !== 'invalid');
    assert.equal(read.page.parts[0].labels, 'location=birch');
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
  }
});

test('the offer card shows custom dates, localized report names and only the comparison a report can do', async () => {
  setUp();
  stubReports();
  const recipe = checkRecipe({
    version: 3, id: 'page-offer-dates', name: 'Dates offer', layer: 'person', choices: [SHOP_CHOICE],
    bricks: [
      { id: 'sales', report: 'profit-and-loss', period: { startDate: '2026-02-01', endDate: '2026-02-28' }, compare: 'none', listensTo: ['shop'] },
      { id: 'bills', report: 'ap-aging-summary', period: 'this-year', compare: 'none' },
    ],
  });
  assert.ok(recipe);
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  assert.ok(screen.getByText('Profit & Loss'), 'the report name is the person\'s language');
  assert.equal(screen.queryByText('profit-and-loss'), null);
  const periodSelect = screen.getByLabelText('Profit & Loss Period') as HTMLSelectElement;
  assert.equal(periodSelect.value, '__custom__');
  const customText = periodSelect.options[periodSelect.selectedIndex].textContent || '';
  assert.ok(customText.includes('2026'), `the brick own dates show, not This year (${customText})`);
  assert.equal(customText.toLowerCase().includes('this year'), false);
  assert.equal(screen.getAllByLabelText(/Compare with/).length, 1, 'only the profit and loss report offers a comparison');
  assert.equal(screen.getByLabelText('Profit & Loss Compare with').tagName, 'SELECT');
});

test('the offer preview keeps the current choices when the name is empty', async () => {
  setUp();
  stubReports();
  const recipe = shopRecipe();
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(111100, 'USD'))));
  fireEvent.change(screen.getByLabelText('Page name'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Choice Shop'), { target: { value: 'birch' } });
  await waitFor(() => assert.ok(screen.getByRole('table').textContent!.includes(formatMoney(222200, 'USD')), 'the preview stays on the current choice, not Flo\'s first version'));
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('alert').textContent!, /name/);
  assert.equal(Object.keys(localStorage).filter(key => key.includes('own-pages')).length, 0, 'nothing is kept without a name');
});

test('All uses the choice name, even when the name contains shop or project', async () => {
  const recipe = shopRecipe({ choices: [{ ...SHOP_CHOICE, name: 'Projectstore', values: [] }] });
  setUp(recipe);
  stubReports();
  render(<OwnPagesView />);
  const select = screen.getByLabelText('Projectstore') as HTMLSelectElement;
  assert.equal(select.options[0].textContent, 'All Projectstore');
  assert.equal(Array.from(select.options).some(option => option.textContent === 'All shops'), false);
});

test('changing a report drops a promise the new report cannot do', () => {
  setUp();
  const promises = checkRecipe({
    version: 2, id: 'page-promises', name: 'Promises', layer: 'person', choices: [],
    bricks: [
      { id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', basis: 'cash', account: 'acct-1' },
      { id: 'r2', kind: 'report', report: 'ap-aging-summary', period: 'this-year', compare: 'none', labels: '', vendor: 'vendor-1' },
    ],
  });
  assert.ok(promises);
  const stored = withRecipe(null, promises);
  assert.ok('text' in stored);
  localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), stored.text);
  const probe = render(<SavePageProbe page={{ name: 'Promises', parts: [
    { report: 'balance-sheet', period: 'this-year', compare: 'none', labels: '' },
    { report: 'balance-sheet', period: 'this-year', compare: 'none', labels: '' },
  ] }} replaces="Promises" />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save page' }));
  assert.equal((window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult?.ok, true);
  probe.unmount();
  const saved = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(saved.bricks.length, 2);
  for (const brick of saved.bricks) {
    assert.equal(brick.report, 'balance-sheet');
    assert.equal(brick.basis, undefined, 'cash basis stays only on a report that reads cash');
    assert.equal(brick.account, undefined, 'an account row stays only on a report with account rows');
    assert.equal(brick.vendor, undefined, 'a vendor row stays only on a report with vendor rows');
    assert.equal(brickProblem(brick), null, 'the saved page shows no "not possible"');
  }
});

test('unloaded lists are not treated as empty when a page is saved', () => {
  setUp();
  useLedgerStore.getState().setDimensionNodes([]);
  const withChoice = shopRecipe({ id: 'page-choice-before-labels', name: 'Choice before labels' });
  const choiceProbe = render(<SaveProbe recipe={withChoice} />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save' }));
  assert.equal((window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult?.ok, true, 'label values not loaded yet are not empty');
  choiceProbe.unmount();
  const supplierRecipe = checkRecipe({
    version: 2, id: 'page-supplier', name: 'Supplier page', layer: 'person', choices: [],
    bricks: [
      { id: 'r1', kind: 'report', report: 'ap-aging-summary', period: 'this-year', compare: 'none', labels: '', vendor: 'vendor-1' },
      { id: 'r2', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', account: 'acct-1' },
    ],
  });
  assert.ok(supplierRecipe);
  const presave = () => {
    const stored = withRecipe(null, supplierRecipe);
    assert.ok('text' in stored);
    localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), stored.text);
  };
  const page: OwnPage = { name: 'Supplier page renamed', parts: [
    { report: 'ap-aging-summary', period: 'this-year', compare: 'none', labels: '' },
    { report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '' },
  ] };
  presave();
  let probe = render(<SavePageProbe page={page} replaces="Supplier page" />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save page' }));
  assert.equal((window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult?.ok, true, 'suppliers and accounts not loaded yet are not empty');
  probe.unmount();
  presave();
  useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace', loaded: { accounts: true, vendors: true } });
  probe = render(<SavePageProbe page={{ ...page, name: 'Supplier page loaded' }} replaces="Supplier page" />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save page' }));
  assert.deepEqual((window as unknown as { __saveResult?: unknown }).__saveResult, { ok: false, problem: 'invalid' }, 'loaded lists missing the ids refuse the page');
  probe.unmount();
  presave();
  useLedgerStore.getState().setAccounts([{ id: 'acct-1', name: 'Account', type: 'expense' }] as never);
  useLedgerStore.getState().setVendors([{ id: 'vendor-1', name: 'Supplier' }] as never);
  render(<SavePageProbe page={{ ...page, name: 'Supplier page listed' }} replaces="Supplier page" />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save page' }));
  assert.equal((window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult?.ok, true);
});

test('the offer card refuses with the real reason: name taken, list full, and does not keep into other books', async () => {
  setUp(shopRecipe());
  stubReports();
  const recipe = shopRecipe({ id: 'page-offer-new', name: 'My shops' });
  const first = render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('alert').textContent!, /already have a page with this name/);
  first.unmount();

  localStorage.clear();
  let raw: string | null = null;
  for (let i = 0; i < 20; i++) {
    const result = withRecipe(raw, shopRecipe({ id: `page-${i}`, name: `Page ${i}` }));
    assert.ok('text' in result);
    raw = result.text;
  }
  localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), raw!);
  const full = render(<FloOwnPageOffer recipe={shopRecipe({ id: 'page-more', name: 'One more' })} workspaceId="component-workspace" />);
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('alert').textContent!, /too large/);
  full.unmount();

  localStorage.clear();
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [workspace, { ...workspace, id: 'other-books', name: 'Other books' } as never], currentWorkspaceId: 'other-books' });
  render(<FloOwnPageOffer recipe={shopRecipe({ id: 'page-other', name: 'Other page' })} workspaceId="component-workspace" />);
  assert.match(screen.getByRole('note').textContent!, /made in Test workspace/);
  const keep = screen.getByRole('button', { name: 'Keep this page' }) as HTMLButtonElement;
  assert.equal(keep.disabled, true);
  fireEvent.click(keep);
  assert.equal(Object.keys(localStorage).filter(key => key.includes('own-pages')).length, 0, 'nothing is saved in the other books or here');
});

test('server offer checks label ids, label values, accounts and vendors against these books, including a person\'s own label', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, 'ws-pages');
  const workspace = db.read('workspaces/ws-pages') as Record<string, unknown>;
  const customLabel = 'owner-made-label-with-more-than-thirty-two-characters';
  db.seed('workspaces/ws-pages', { ...workspace, dimensions: [{ id: 'location', name: 'Location' }, { id: customLabel, name: 'My units' }] });
  db.seed('dimensionNodes/ws-pages:location:alder', { id: 'alder', dimensionId: 'location', description: 'Alder Shop', status: 'active', workspaceId: 'ws-pages' });
  db.seed(`dimensionNodes/ws-pages:${customLabel}:unit-a`, { id: 'unit-a', dimensionId: customLabel, description: 'Unit A', status: 'active', workspaceId: 'ws-pages' });
  db.seed('chartAccounts/ws-pages:acct-custom', { id: 'acct-custom', workspaceId: 'ws-pages', code: '5100', name: 'Custom cost', type: 'expense', subtype: 'utilities', balanceCents: 0 });
  db.seed('vendors/vendor-custom', { id: 'vendor-custom', workspaceId: 'ws-pages', name: 'Custom vendor' });
  const live = db as unknown as Firestore;
  const caller = { user: owner, workspaceId: 'ws-pages', workspace: db.read('workspaces/ws-pages')!, policy: 'sandbox' as const };
  const handle = { live, books: live, workspaceId: 'ws-pages', sandboxId: 'sbx-1' };
  const valid = {
    name: 'My custom page',
    choices: [{ id: 'unit', name: 'Unit', value: 'unit-a', sets: 'label', label: customLabel }],
    bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', account: 'acct-custom', labels: `${customLabel}=unit-a`, listensTo: ['unit'] }],
  };
  const answer = await executeAgentRead(caller, handle, 'offer_page', valid);
  assert.equal(answer.status, 200);
  assert.equal(parseOwnPageOffer((answer.body as { page?: unknown }).page)?.choices[0].label, customLabel);
  const refuses = [
    { ...valid, choices: [{ id: 'unit', name: 'Unit', value: 'unit-a', sets: 'label', label: 'not-a-label' }] },
    { ...valid, choices: [{ id: 'unit', name: 'Unit', value: 'unit-gone', sets: 'label', label: customLabel }] },
    { ...valid, bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', account: 'not-an-account' }] },
    { ...valid, choices: [], bricks: [{ id: 'b1', report: 'ap-aging-summary', period: 'this-year', vendor: 'not-a-vendor' }] },
    { ...valid, choices: [], bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', labels: 'location=not-a-value' }] },
  ];
  for (const input of refuses) {
    await assert.rejects(executeAgentRead(caller, handle, 'offer_page', input), /personal page checks/);
  }
});

test('saving through the real hook accepts a label a person made, long id and all, and refuses an unknown one', () => {
  setUp();
  const customLabel = 'owner-made-label-with-more-than-thirty-two-characters';
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: customLabel, name: 'My units' }] } as never] });
  useLedgerStore.getState().setDimensionNodes([{ id: 'unit-a', dimensionId: customLabel, description: 'Unit A', status: 'active' }] as never);
  const customRecipe = checkRecipe({
    version: 3, id: 'page-custom', name: 'Custom units', layer: 'person',
    choices: [{ id: 'unit', name: 'Unit', value: 'unit-a', sets: 'label', label: customLabel }],
    bricks: [{ id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', listensTo: ['unit'] }],
  });
  assert.ok(customRecipe);
  const probe = render(<SaveProbe recipe={customRecipe} />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save' }));
  assert.equal((window as unknown as { __saveResult?: { ok?: boolean } }).__saveResult?.ok, true);
  probe.unmount();

  const unknown = checkRecipe({
    version: 3, id: 'page-unknown', name: 'Unknown label', layer: 'person',
    choices: [{ id: 'unit', name: 'Unit', value: 'unit-a', sets: 'label', label: 'no-such-label' }],
    bricks: [{ id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', listensTo: ['unit'] }],
  });
  assert.ok(unknown);
  const probe2 = render(<SaveProbe recipe={unknown} />);
  fireEvent.click(screen.getByRole('button', { name: 'Probe save' }));
  const result = (window as unknown as { __saveResult?: { ok?: boolean; problem?: string } }).__saveResult;
  assert.equal(result?.ok, false);
  assert.equal(result?.problem, 'invalid');
  probe2.unmount();
});


test('the offer period and comparison change the choice itself when the brick listens to one', async () => {
  setUp();
  const asked = stubReports();
  const recipe = checkRecipe({
    id: 'page-offer-choice', name: 'Choice offer', layer: 'person',
    choices: [
      { id: 'when', name: 'When', values: ['this-year', 'last-month'], value: 'this-year', sets: 'period' },
      { id: 'against', name: 'Compare with', values: ['none', 'lastYear'], value: 'none', sets: 'compare' },
    ],
    bricks: [{ id: 'r1', report: 'profit-and-loss', period: 'this-year', compare: 'none', listensTo: ['when', 'against'] }],
  });
  assert.ok(recipe);
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  fireEvent.change(screen.getByLabelText('Profit & Loss Period'), { target: { value: 'last-month' } });
  fireEvent.change(screen.getByLabelText('Profit & Loss Compare with'), { target: { value: 'lastYear' } });
  const expected = ownPagePeriod('last-month', workspaceToday());
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss'
    && item.params.get('startDate') === expected.startDate && item.params.get('endDate') === expected.endDate),
    'the preview asks for last month after the person picks it'));
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  const stored = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(stored.choices.find(choice => choice.id === 'when')?.value, 'last-month');
  assert.equal(stored.choices.find(choice => choice.id === 'against')?.value, 'lastYear');
});
