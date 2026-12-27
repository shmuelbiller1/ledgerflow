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
import { useLedgerStore } from '../stores/useLedgerStore';
import {
  checkRecipe, ownPagePeriod, ownPagesKey, parseRecipeStore, withRecipe, type PageRecipe,
} from '../lib/ownPages';
import { formatMoney } from '../lib/moneyFormat';
import { workspaceToday } from '../lib/utils';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { FIVE_HOUSES } from '../areas/reports/domain/personalPages/fiveHouses';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
afterEach(() => {
  cleanup(); globalThis.fetch = realFetch; localStorage.clear(); window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.getState().setDimensionNodes([]);
});

const HOUSE_CHOICE = { id: 'house', name: 'House', values: FIVE_HOUSES.map(h => h.id), value: 'alder', sets: 'label', label: 'property' } as const;

function houseRecipe(over: Partial<PageRecipe> = {}): PageRecipe {
  const checked = checkRecipe({
    version: 2, id: 'page-houses', name: 'My houses', layer: 'person',
    choices: [HOUSE_CHOICE],
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['house'] }],
    ...over,
  });
  assert.ok(checked, 'the test recipe passes the recipe checks');
  return checked;
}

function setUp(presave?: PageRecipe): void {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.getState().setDimensionNodes(FIVE_HOUSES.map(house => ({
    id: house.id, dimensionId: 'property', description: house.name, status: 'active',
  })) as never);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', dimensions: [{ id: 'property', name: 'Property', role: 'informational' }] } as never] });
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
      rows: [{ id: 'gl:entry:house-electricity:tx-1:0', depth: 1, cells: {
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
    rows: [{ id: 'acc:house-electricity', depth: 1, cells: {
      code: '5100', account: 'Electricity', section: 'Operating Expenses', amountCents: value,
    }, drilldown: { kind: 'account', targetId: 'house-electricity', ...(params.get('startDate') ? { startDate: params.get('startDate')! } : {}), ...(params.get('endDate') ? { endDate: params.get('endDate')! } : {}) } }],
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
      else if (labels === 'property=birch') amount = 222200;
      else if (labels === 'property=cedar') amount = 333300;
      else if (labels === 'property=alder') amount = 111100;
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

test('a page with a house choice is saved, read back as written, and compares each house with last year', async () => {
  setUp();
  const asked = stubReports();
  const recipe = houseRecipe();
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

  render(<OwnPagesView />);
  assert.ok(screen.getByRole('heading', { name: 'My houses' }));
  const select = screen.getByLabelText('House') as HTMLSelectElement;
  assert.deepEqual(Array.from(select.options).map(o => o.textContent), FIVE_HOUSES.map(h => h.name));
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'profit-and-loss' && a.params.get('labels') === 'property=alder' && a.params.get('startDate') === '2026-01-01')));
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(111100, 'USD').replace(/[$.,]/g, '\\$&'))));

  // change the House choice: new requests and new figures; the saved page is not changed
  fireEvent.change(select, { target: { value: 'birch' } });
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'profit-and-loss' && a.params.get('labels') === 'property=birch')));
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(222200, 'USD').replace(/[$.,]/g, '\\$&'))));
  assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(555500, 'USD').replace(/[$.,]/g, '\\$&')), 'last year sits beside this year');
  assert.equal(parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0].choices[0].value, 'alder', 'a choice changes only the screen');

  // change, save, then remove the page later
  fireEvent.click(screen.getByRole('button', { name: 'Change page' }));
  fireEvent.change(screen.getByLabelText('Name of the page'), { target: { value: 'Our houses' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  const changed = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(changed.name, 'Our houses');
  assert.equal(changed.id, recipe.id, 'a rename keeps the page id');
  assert.deepEqual(changed.choices, recipe.choices, 'the editor keeps the choice and its meaning');
  assert.deepEqual(changed.bricks[0].listensTo, ['house']);
  fireEvent.click(screen.getByRole('button', { name: 'Remove page' }));
  assert.equal(parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes.length, 0);
});

test('with AI turned off a kept page opens, changes its choice and refreshes, asking only the report server', async () => {
  const recipe = houseRecipe();
  setUp(recipe);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, aiAnswers: 'off' } as never] });
  let updated = 111100;
  const asked = stubReports({ nextAmount: () => updated });
  render(<OwnPagesView />);
  assert.ok(screen.getByRole('heading', { name: 'My houses' }));
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(111100, 'USD').replace(/[$.,]/g, '\\$&'))));
  const before = asked.length;
  fireEvent.change(screen.getByLabelText('House'), { target: { value: 'cedar' } });
  await waitFor(() => assert.ok(asked.slice(before).some(a => a.params.get('labels') === 'property=cedar')));
  const afterChoice = asked.length;
  updated = 400400;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(400400, 'USD').replace(/[$.,]/g, '\\$&'))));
  assert.ok(asked.length > afterChoice, 'refresh reads the reports again');
  assert.ok(asked.every(a => a.reportId === 'profit-and-loss'), 'nothing but the reports is asked');
  assert.ok(asked.every(a => a.url.startsWith('/api/v1/reports/registry/')), 'no assistant or AI call');
  assert.equal(asked.filter(a => /assistant|flo|ai/i.test(a.url)).length, 0);
});

test('the inspect action opens the entries behind an account figure, or shows the server refusal', async () => {
  setUp(houseRecipe());
  const asked = stubReports();
  render(<OwnPagesView />);
  const inspect = await screen.findByRole('button', { name: /Drill down into/ });
  fireEvent.click(inspect);
  const today = workspaceToday();
  const expected = ownPagePeriod('this-year', today);
  await waitFor(() => assert.ok(asked.some(a => a.reportId === 'general-ledger' && a.params.get('accountId') === 'house-electricity' && a.params.get('startDate') === expected.startDate && a.params.get('endDate') === expected.endDate && a.params.get('labels') === 'property=alder')));
  await waitFor(() => assert.match(screen.getByTestId('own-page-entries').textContent!, /Electricity Alder January/));
  cleanup();

  setUp(houseRecipe());
  stubReports({ refuseGL: true });
  render(<OwnPagesView />);
  fireEvent.click(await screen.findByRole('button', { name: /Drill down into/ }));
  await waitFor(() => assert.match(screen.getByTestId('own-page-entries').textContent!, /You do not have permission to open entries\./));
  assert.ok(!screen.getByTestId('own-page-entries').textContent!.includes('Electricity Alder January'), 'a refusal shows no figures');
});

test('a person with fewer rights sees the server refusal and no figures', async () => {
  setUp(houseRecipe());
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
  const recipe = houseRecipe();
  const first = render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(111100, 'USD').replace(/[$.,]/g, '\\$&'))));
  fireEvent.change(screen.getByLabelText('Page name'), { target: { value: 'Our houses' } });
  fireEvent.change(screen.getByLabelText('Choice House'), { target: { value: 'birch' } });
  fireEvent.change(screen.getByLabelText('profit-and-loss Period'), { target: { value: 'last-year' } });
  fireEvent.change(screen.getByLabelText('profit-and-loss Compare with'), { target: { value: 'previous' } });
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, new RegExp(formatMoney(222200, 'USD').replace(/[$.,]/g, '\\$&')), 'the preview follows the settings'));
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('status').textContent!, /Kept in My pages/);
  const kept = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(kept.name, 'Our houses');
  assert.equal(kept.choices[0].value, 'birch');
  assert.equal(kept.bricks[0].period, 'last-year');
  assert.equal(kept.bricks[0].compare, 'previous');
  assert.deepEqual(kept.bricks[0].listensTo, ['house']);
  assert.equal(kept.id, recipe.id);
  first.unmount();

  localStorage.clear();
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  assert.equal(screen.queryByRole('group', { name: 'Flo made a page for you' }), null);
  assert.equal(Object.keys(localStorage).filter(key => key.includes('own-pages')).length, 0, 'Not now saves nothing');
});

test('a bad offer is refused before it is shown, and offer_page saves nothing and reads no books', async () => {
  const valid = offerPageInput.parse({ name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] });
  const ok = offerPageFromInput(valid, 'offer-page');
  assert.ok(ok);
  assert.equal(parseOwnPageOffer(ok)?.name, 'My houses');

  const badInputs: OfferPageInput[] = [
    { name: 'Bad report', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] },
    { name: 'Code brick', bricks: [{ id: 'b1', kind: 'video', report: 'profit-and-loss', period: 'this-year' }] },
    { name: 'Too many', bricks: Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, report: 'profit-and-loss', period: 'this-year' })) },
    { name: 'Bad choice', choices: [{ id: 'c', name: 'When', values: ['nope'], value: 'nope', sets: 'period' as const }], bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', listensTo: ['c'] }] },
    { name: 'Bad label choice', choices: [{ id: 'c', name: 'House', values: ['alder'], value: 'alder', sets: 'label' as const }], bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year', listensTo: ['c'] }] },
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
  const answer = await executeAgentRead(caller, handle, 'offer_page', { name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] });
  assert.equal(answer.status, 200);
  const page = parseOwnPageOffer((answer.body as { page?: unknown }).page);
  assert.equal(page?.name, 'My houses');
  assert.equal(db.directWriteCount, 0, 'offer_page writes nothing');
  await assert.rejects(executeAgentRead(caller, handle, 'offer_page', { name: 'Bad', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] }), /personal page checks/);
});
