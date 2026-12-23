/**
 * C04 (#1470): every figure in an assistant's answer says whether it counts drafted changes that are not in
 * the books, and for which dates; and every record link opens a record of this workspace's saved books.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AssistantMessage, type ChatMessage } from '../components/intelligence/AssistantMessage';
import { figureScopeText } from '../components/intelligence/figureScopeText';
import { assistantTextIn } from '../components/intelligence/assistantText';
import { addFigureScope, draftNote, MAX_FIGURE_SCOPES, safeFigureScopes, summarizeFigureScopes, type FigureScope } from '../lib/figureScope';
import { checkFigures } from '../lib/figureCheck';
import { screenChat, SCREEN_MESSAGE_LIMIT } from '../lib/floScreenChat';
import { ROUTE_CONTRACTS } from '../server/reports/reportContracts';
import { DEFAULT_MEMORY_SETTINGS, planContext, renderHistory } from '../server/services/conversationMemory';
import { booksAcross, scopeOfRead } from '../server/services/figureScopeOfRead';
import { shapeAgentToolResult } from '../server/services/assistantFieldPolicy';
import { wordCodeAnswer, type CodeRoute } from '../server/services/assistantRouter';
import { fitReplyBody, sameInLiveBooks } from '../server/services/assistantTurnHandler';
import { cleanupHost, startAssistantFixture, type AssistantFixture } from './helpers/assistantTurnHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const year = { startDate: '2026-01-01', endDate: '2026-12-22' };
const posted: FigureScope = { books: 'posted', period: year };
const draft = (n: number, period = year): FigureScope => ({ books: 'with-draft', draftChanges: n, period });

describe('C04: the scope of a read comes from the read, not from the model', () => {
  const books = { books: 'with-draft', draftChanges: 2 } as const;
  const today = '2026-12-22';

  it('gives the dates, basis and labels each read used', () => {
    assert.deepEqual(scopeOfRead('run_report', { report: 'profit-and-loss', params: { ...year, basis: 'cash', labels: 'location=north' } }, {}, books, today),
      { ...books, period: year, basis: 'cash', labelled: true });
    assert.deepEqual(scopeOfRead('run_report', { report: 'balance-sheet', params: { asOfDate: '2026-06-30' } }, {}, books, today)?.period, { startDate: null, endDate: '2026-06-30' });
    assert.deepEqual(scopeOfRead('run_report', { report: 'budget-vs-actual', params: { month: '2028-02' } }, [], books, today)?.period, { startDate: '2028-02-01', endDate: '2028-02-29' });
    assert.deepEqual(scopeOfRead('run_report', { report: 'aging', params: { type: 'ar' } }, {}, books, today)?.period, { startDate: null, endDate: today }, 'aging is always as of today');
    assert.deepEqual(scopeOfRead('explain_number', { accountIds: ['a'] }, {}, books, today)?.period, { startDate: null, endDate: null }, 'no dates asked is said as no limit');
    assert.deepEqual(scopeOfRead('ask_books', {}, { answer: {}, reading: { filter: { ...year, label: { dimensionId: 'd', value: 'v' } } } }, books, today), { ...books, period: year, labelled: true });
  });

  it('labels a record lookup with the books only, and gives nothing where there is no figure', () => {
    assert.deepEqual(scopeOfRead('list_records', {}, { records: [] }, books, today), books);
    assert.equal(scopeOfRead('ask_books', {}, { answer: null, reading: { filter: null } }, books, today), null);
    assert.equal(scopeOfRead('calculate', {}, { cents: 1 }, books, today), null);
    assert.equal(scopeOfRead('find_command', {}, { matches: [] }, books, today), null);
  });

  it('reaches the model beside the allowed figures and nothing else does', () => {
    const scope = { ...draft(1), note: 'typed by someone' };
    assert.deepEqual(shapeAgentToolResult('explain_number', { totalCents: 5, lines: [{ description: 'x' }], figureScope: scope }), { totalCents: 5, figureScope: draft(1) });
    assert.deepEqual(shapeAgentToolResult('run_report', { total: 5, extra: 'x', figureScope: scope }), { total: 5, figureScope: draft(1) });
    assert.deepEqual(shapeAgentToolResult('run_report', { extra: 'x', figureScope: scope }), {}, 'no figure, no label');
    assert.deepEqual(shapeAgentToolResult('run_report', { reportRows: [{ actual: 5 }], extra: 'x', figureScope: scope }), { reportRows: [{ actual: 5 }], figureScope: draft(1) }, 'a report that is a list keeps its rows');
  });

  it('the count of drafted changes never backs an amount in the answer', () => {
    const results = [{ totalCents: 100_000, figureScope: draft(7) }];
    assert.deepEqual(checkFigures('You have $1,000.00.', results, 'balance?', 'USD').untraced, []);
    assert.equal(checkFigures('You have $1,007.00.', results, 'balance?', 'USD').untraced.length, 1);
    assert.equal(checkFigures('You have $7.00.', results, 'balance?', 'USD').untraced.length, 1);
  });

  it('an instant answer in a draft is not called posted entries', () => {
    const balance = { tool: 'ask_books', args: { question: 'cash' }, template: 'balance' } as CodeRoute;
    const result = (figureScope: FigureScope) => ({ totalCents: 5000, reading: { sense: 'net', understood: { accounts: ['Bank'] }, filter: { endDate: '2026-12-22' } }, figureScope });
    assert.match(String(wordCodeAnswer(balance, result(posted), 'USD')), /Source: posted entries \(explain this number\)\.$/);
    assert.match(String(wordCodeAnswer(balance, result(draft(1)), 'USD')), /Source: posted entries and your draft \(explain this number\)\.$/);
    const aging = { tool: 'run_report', args: { report: 'aging', params: { type: 'ar' } }, template: 'aging' } as CodeRoute;
    assert.match(String(wordCodeAnswer(aging, { current: 1, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0, total: 1, figureScope: draft(1) }, 'JPY')), /Source: aging report and your draft\.$/);
  });

  it('a remembered answer keeps that it counted a draft; a saved-books answer is kept as written', () => {
    assert.equal(draftNote([posted]), '');
    assert.equal(draftNote([]), '');
    assert.match(draftNote([draft(1)]), /^\(This answer counted drafted changes/);
    assert.match(draftNote([posted, draft(1)]), /^\(Part of this answer counted/);
  });

  it('the warning stays when an old chat is shortened to one line per message', () => {
    const at = '2026-01-01T00:00:00.000Z';
    const answer = `${draftNote([draft(1)])}Your balance is 60.00 USD. ${'More detail. '.repeat(3000)}`.slice(0, 20_000);
    const chat = Array.from({ length: 10 }, (_, i) => ({ seq: i + 1, role: i % 2 ? 'assistant' as const : 'user' as const, content: i === 1 ? answer : `message ${i}`, createdAt: at }));
    const plan = planContext(chat, { ...DEFAULT_MEMORY_SETTINGS, enabled: true }, Date.parse('2026-12-22T00:00:00Z'));
    assert.ok(plan.summary && plan.summary.fromSeq === 1, 'the answer is in the summary');
    assert.match(renderHistory(plan), /#2 Flo: \(This answer counted drafted changes that were not in the books\.\) Your balance is 60\.00 USD\./);
  });

  it('the chat on screen, sent when memory is off, keeps the same words and stays within its limit', () => {
    const [asked, answered, long, saved] = screenChat([
      { role: 'user', text: 'balance?' }, { role: 'assistant', text: '60 USD', figures: [draft(1)] },
      { role: 'assistant', text: 'x'.repeat(5000), figures: [draft(1)] }, { role: 'assistant', text: '50 USD', figures: [posted] },
    ]);
    assert.equal(asked.text, 'balance?');
    assert.match(answered.text, /^\(This answer counted drafted changes .*\) 60 USD$/);
    assert.equal(long.text.length, SCREEN_MESSAGE_LIMIT);
    assert.match(long.text, /^\(This answer counted/, 'a long answer is cut, its warning is not');
    assert.equal(saved.text, '50 USD');
  });

  it('knows the dates of every report route by the names that route uses', () => {
    const days: Record<string, string> = { startDate: '2026-01-01', from: '2026-01-01', endDate: '2026-01-31', to: '2026-01-31', asOf: '2026-01-31', asOfDate: '2026-01-31' };
    for (const route of ROUTE_CONTRACTS.filter(c => c.method === 'GET' && c.dates !== 'none' && c.path !== '/aging')) {
      const report = route.path.slice(1);
      const params = Object.fromEntries(route.params.filter(p => p in days).map(p => [p, days[p]]));
      if (route.params.includes('month')) params.month = '2026-01';
      if (!Object.keys(params).length) assert.fail(`${route.path}: which parameter carries its dates?`);
      const period = scopeOfRead('run_report', { report, source: route.mount, params }, {}, books, today)?.period;
      assert.deepEqual(period, { startDate: route.dates === 'as-of' ? null : '2026-01-01', endDate: '2026-01-31' }, `${route.mount}${route.path}`);
    }
    assert.deepEqual(scopeOfRead('run_report', { report: 'budget-vs-actual', params: {} }, {}, books, today)?.period, { startDate: '2026-12-01', endDate: '2026-12-31' }, 'with no month it is this month');
  });

  it('a change dropped or added while the books are being read is still called a draft', () => {
    const none = { books: 'posted' } as const;
    assert.deepEqual(booksAcross(books, none), books);
    assert.deepEqual(booksAcross(none, books), books);
    assert.deepEqual(booksAcross(none, none), none);
  });

  it('a draft read after the list is full is still said', () => {
    const list: FigureScope[] = [];
    for (let i = 1; i <= MAX_FIGURE_SCOPES; i++) addFigureScope(list, { books: 'posted', period: { startDate: null, endDate: `2026-0${i}-01` } });
    addFigureScope(list, draft(1));
    addFigureScope(list, draft(2));
    addFigureScope(list, { books: 'posted', period: year });
    assert.equal(list.length, MAX_FIGURE_SCOPES);
    assert.equal(summarizeFigureScopes(list)?.books, 'mixed');
    assert.equal(summarizeFigureScopes(list)?.draftChanges, 2);
  });

  it('a reply cut to fit the store keeps its label', () => {
    const cut = fitReplyBody({ status: 'success', path: 'model', answer: 'א'.repeat(60_000), figures: [draft(1)], links: [] });
    assert.deepEqual(cut.figures, [draft(1)]);
    assert.ok(Buffer.byteLength(JSON.stringify(cut)) <= 65536);
  });
});

describe('C04: what the person sees', () => {
  afterEach(cleanup);
  const en = assistantTextIn('en');
  const message = (over: Partial<ChatMessage>): ChatMessage => ({ id: 1, role: 'assistant', text: 'You have 50.00 USD.', source: { kind: 'books' }, ...over });

  it('says saved books, a draft, or some of each, with the dates', () => {
    assert.match(figureScopeText([posted], en, 'en')!.text, /^Saved books only, no drafts · .* to /);
    assert.match(figureScopeText([draft(1)], en, 'en')!.text, /^Counts your draft: 1 change not in the books yet · /);
    assert.match(figureScopeText([draft(3)], en, 'en')!.text, /^Counts your draft: 3 changes /);
    assert.match(figureScopeText([posted, draft(1)], en, 'en')!.text, /^Some figures count your draft/);
    assert.match(figureScopeText([{ books: 'posted', period: { startDate: null, endDate: null } }], en, 'en')!.text, /No dates chosen$/);
    const all = { ...posted, basis: 'cash', labelled: true } as const;
    assert.match(figureScopeText([all, { books: 'posted' }], en, 'en')!.text, / · Cash basis · Only entries with the chosen labels$/, 'a record lookup is not an unlabelled figure');
    assert.match(figureScopeText([all, posted], en, 'en')!.text, / · Some figures are on cash basis · Some figures count only entries with the chosen labels$/);
    const months = [1, 2, 3, 4].map(m => ({ books: 'posted' as const, period: { startDate: null, endDate: `2026-0${m}-01` } }));
    assert.match(figureScopeText(months, en, 'en')!.text, /and other dates$/);
    assert.match(figureScopeText([{ books: 'posted', draftChangesLeftOut: 1 }], en, 'en')!.text, /could not be applied and are not counted$/);
    assert.equal(figureScopeText([{ books: 'posted' }], en, 'en'), null, 'a plain lookup in the saved books needs no line');
    assert.doesNotMatch(figureScopeText([draft(3), { ...posted, basis: 'cash', labelled: true }], assistantTextIn('he'), 'he')!.text, /[A-Za-z]/);
  });

  it('shows the line under the answer and copies it with the answer', async () => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
    render(<AssistantMessage message={message({ figures: [draft(2)] })} workspaceId="w1" />);
    assert.match(screen.getByTestId('figure-scope').textContent || '', /^Figures: Counts your draft: 2 changes/);
    fireEvent.click(screen.getByRole('button', { name: 'Copy this answer' }));
    await waitFor(() => assert.match(copied, /^You have 50\.00 USD\.\n\nFigures: Counts your draft/));
  });

  it('a record link opens the books this chat is about, even after another tab switched workspace', () => {
    localStorage.setItem('ledgerflow_current_workspace', 'other-books');
    render(<AssistantMessage message={message({ links: [{ type: 'invoice', id: 'i1', label: 'INV-7' }] })} workspaceId="w1" />);
    fireEvent.click(screen.getByRole('link', { name: /INV-7/ }));
    assert.equal(localStorage.getItem('ledgerflow_current_workspace'), 'w1');
    localStorage.removeItem('ledgerflow_current_workspace');
  });

  it('the browser keeps only well-formed scopes, once each and a limited number', () => {
    assert.deepEqual(safeFigureScopes([posted, posted, { books: 'live' }, null, 'x', { books: 'posted', draftChanges: 4, period: { startDate: '<b>', endDate: '2026-12-22' } }]),
      [posted, { books: 'posted', period: { startDate: null, endDate: '2026-12-22' } }]);
    assert.deepEqual(safeFigureScopes('nope'), []);
    const many: FigureScope[] = [];
    for (let i = 1; i <= 20; i++) addFigureScope(many, draft(i));
    assert.equal(many.length, MAX_FIGURE_SCOPES);
    assert.equal(summarizeFigureScopes([]), null);
  });
});

it('C04: a live answer links only records this workspace still has, and stops at the limit', async () => {
  const rows: Record<string, unknown> = { a: { workspaceId: 'w' }, theirs: { workspaceId: 'other' }, b: { workspaceId: 'w' }, c: { workspaceId: 'w' } };
  let reads = 0;
  const db = { collection: () => ({ doc: (id: string) => ({ get: async () => { reads++; return { data: () => rows[id] }; } }) }) } as never;
  const links = ['a', 'gone', 'theirs', 'b', 'c'].map(id => ({ type: 'invoice' as const, id, label: id, collection: 'invoices' }));
  assert.deepEqual((await sameInLiveBooks(db, null, 'w', links)).map(l => l.id), ['a', 'b', 'c']);
  reads = 0;
  assert.deepEqual((await sameInLiveBooks(db, null, 'w', links, 2)).map(l => l.id), ['a', 'b']);
  assert.equal(reads, 4, 'nothing is read past the limit');
});

describe('C04: over real PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL', timeout: 120_000 }, () => {
  let host: ReturnType<typeof cleanupHost>;
  let f: AssistantFixture;
  const QUESTION = 'What is my Bank balance?';
  const figuresOf = (json: Record<string, unknown>) => json.figures as FigureScope[] | undefined;

  before(async () => {
    host = cleanupHost();
    f = await startAssistantFixture(host, { modelClient: () => null });
    await f.live.doc(`chartAccounts/${f.workspaceId}-obe`).create({ id: `${f.workspaceId}-obe`, workspaceId: f.workspaceId, name: 'Opening Balance Equity', type: 'equity', category: 'Equity', createdAt: new Date().toISOString() });
    await f.live.doc(`transactions/${f.workspaceId}-t1`).create({
      id: `${f.workspaceId}-t1`, workspaceId: f.workspaceId, uid: f.owner, date: '2026-10-15', status: 'posted', totalAmountCents: 5000, currency: 'USD',
      lines: [{ accountId: f.bankId, amountCents: 5000 }, { accountId: f.salesId, amountCents: -5000 }], createdAt: new Date().toISOString(),
    });
  });
  after(async () => { await host?.run(); });

  it('the same question: saved books, then the draft, then saved books again when the change is dropped', async () => {
    const first = await f.turn(QUESTION);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.match(String(first.json.answer), /^50\.00 USD .*Source: posted entries \(/);
    assert.equal(figuresOf(first.json)?.[0].books, 'posted');

    const added = await f.person('POST', `/${f.sandboxId}/steps`, { command: 'workspace.openingbalances', input: { date: '2026-01-01', balances: [{ accountId: f.bankId, amountCents: 1000 }] } });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    const inDraft = await f.turn(QUESTION);
    assert.match(String(inDraft.json.answer), /^60\.00 USD .*Source: posted entries and your draft \(/, JSON.stringify(inDraft.json));
    assert.ok(figuresOf(inDraft.json)?.every(s => s.books === 'with-draft' && s.draftChanges === 1), JSON.stringify(inDraft.json.figures));

    const live = await f.liveTurn(QUESTION);
    assert.match(String(live.json.answer), /^50\.00 USD .*Source: posted entries \(/, 'the live books never count a draft');
    assert.ok(figuresOf(live.json)?.every(s => s.books === 'posted'));

    const step = (added.json.steps as Array<{ id: string }>).at(-1)!;
    const removed = await f.person('DELETE', `/${f.sandboxId}/steps/${step.id}`, { revision: added.json.revision });
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    const again = await f.turn(QUESTION);
    assert.match(String(again.json.answer), /^50\.00 USD .*Source: posted entries \(/, 'no cached draft figure or label');
    assert.ok(figuresOf(again.json)?.every(s => s.books === 'posted'));
  });

  it('budget against actual, which answers with a list, keeps its rows and says it counts the draft', async () => {
    await f.live.doc(`budgets/${f.workspaceId}-b1`).create({ id: `${f.workspaceId}-b1`, workspaceId: f.workspaceId, accountId: f.salesId, amountCents: 9000, period: 'monthly', createdAt: '2026-01-01T00:00:00.000Z' });
    const ask = () => f.person('POST', `/${f.sandboxId}/tools/run_report`, { report: 'budget-vs-actual', params: { month: '2026-10' } });
    const period = { startDate: '2026-10-01', endDate: '2026-10-31' };
    const saved = await ask();
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal((saved.json.reportRows as unknown[]).length, 1, JSON.stringify(saved.json));
    assert.deepEqual(saved.json.figureScope, { books: 'posted', period });
    const added = await f.person('POST', `/${f.sandboxId}/steps`, { command: 'workspace.openingbalances', input: { date: '2026-01-01', balances: [{ accountId: f.bankId, amountCents: 1000 }] } });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    const inDraft = await ask();
    assert.equal((inDraft.json.reportRows as unknown[]).length, 1);
    assert.deepEqual(inDraft.json.figureScope, { books: 'with-draft', draftChanges: 1, period });
    const step = (added.json.steps as Array<{ id: string }>).at(-1)!;
    assert.equal((await f.person('DELETE', `/${f.sandboxId}/steps/${step.id}`, { revision: added.json.revision })).status, 200);
  });

  it('the tool route labels its figures too, and a failed change is counted apart', async () => {
    const report = await f.person('POST', `/${f.sandboxId}/tools/run_report`, { report: 'profit-and-loss', params: { startDate: '2026-10-01', endDate: '2026-10-31', basis: 'cash' } });
    assert.equal(report.status, 200, JSON.stringify(report.json));
    assert.deepEqual(report.json.figureScope, { books: 'posted', period: { startDate: '2026-10-01', endDate: '2026-10-31' }, basis: 'cash' });
    const added = await f.person('POST', `/${f.sandboxId}/steps`, { command: 'workspace.settings', input: { name: 'Proposed' } });
    const step = (added.json.steps as Array<{ id: string }>).at(-1)!;
    await f.live.pool.query(`update sandbox."sandboxSteps" set state = 'failed' where sandbox_id = $1 and id = $2`, [f.sandboxId, step.id]);
    const after = await f.person('POST', `/${f.sandboxId}/tools/explain_number`, { accountIds: [f.bankId] });
    assert.deepEqual(after.json.figureScope, { books: 'posted', draftChangesLeftOut: 1, period: { startDate: null, endDate: null } });
  });
});
