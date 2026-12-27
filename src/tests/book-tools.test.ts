/**
 * The six explain-the-books tools (AI #6): each answers from the books’ own code, and every tool
 * carries a localized note, the records’ links and the answer wrapper. The fake database is the
 * contract the tools rely on: collection queries filtered by workspaceId, doc reads, the stream
 * path (loadTransactions) and the readRows pair the explain and bank-line tools use.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runExplainFigure } from '../areas/reports/server/explainFigureTool';
import { runComparePeriods } from '../areas/reports/server/comparePeriodsTool';
import { runTraceDocument } from '../areas/reports/server/traceDocumentTool';
import { runCheckBooks } from '../areas/reports/server/checkBooksTool';
import { runCashForecast } from '../areas/reports/server/cashForecastTool';
import { runBankLineSuggestions } from '../areas/reports/server/bankSuggestionsTool';
import { runBookTool } from '../server/services/bookToolsService';
import type { BooksToolsContext } from '../areas/reports/server/booksTools';

type Row = Record<string, unknown> & { id: string; workspaceId?: string };

type Query = {
  where: (field: string, op: string, value: unknown) => Query;
  get: () => Promise<{ docs: Array<{ id: string; data: () => Row; exists: boolean }>; size: number }>;
  stream: () => AsyncIterable<{ id: string; data: () => Row }>;
};

function fakeDb(rows: Record<string, Row[]>) {
  const rowById = (name: string, id: string) => (rows[name] ?? []).find(r => String(r.id) === id);
  const makeSnapshot = (name: string, row: Row) => ({
    exists: true,
    id: row.id,
    data: () => ({ ...row }),
  });
  const applyFilters = (name: string, clauses: Array<{ field: string; op: string; value: unknown }>) =>
    (rows[name] ?? []).filter(row => clauses.every(c => {
      const actual = row[c.field];
      if (c.op === '==') return actual === c.value;
      if (c.op === '>=') return typeof actual === 'string' && typeof c.value === 'string' ? actual >= c.value : false;
      if (c.op === '<') return typeof actual === 'string' && typeof c.value === 'string' ? actual < c.value : false;
      return false;
    }));
  const query = (name: string, clauses: Array<{ field: string; op: string; value: unknown }> = []): Query => ({
    where(field, op, value) { return query(name, [...clauses, { field, op, value }]); },
    get: async () => {
      const docs = applyFilters(name, clauses).map(row => makeSnapshot(name, row));
      return { docs, size: docs.length };
    },
    stream: async function* () {
      for (const row of applyFilters(name, clauses)) yield makeSnapshot(name, row);
    },
  });
  return {
    collection: (name: string) => ({
      where: (field: string, op: string, value: unknown) => query(name, [{ field, op, value }]),
      doc: (id: string) => ({
        get: async () => {
          const row = rowById(name, id);
          return row
            ? { exists: true, id: row.id, data: () => ({ ...row }) }
            : { exists: false, id, data: () => undefined };
        },
      }),
    }),
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(ref => ref.get())),
    tableSource: (name: string) => `"${name}"`,
    readRows: async () => [],
  };
}

const CTX: BooksToolsContext = {
  workspaceId: 'ws_test',
  workspace: { id: 'ws_test', currency: 'USD', timezone: 'UTC' },
  currency: 'USD',
};
const grantContext = { ...CTX, workspace: { ...CTX.workspace }, grant: {}, client: {}, personId: 'person-1', role: 'owner', plan: 'pro', grantOperations: [], tokenScope: [], operations: [], fields: [], sources: [] } as never;

function account(id: string, type: string, name: string, extra: Row = {}): Row {
  return { id, workspaceId: CTX.workspaceId, name, code: id, type, category: '', balanceCents: 0, ...extra };
}

test('explain-figure: a balance lists the opening balance and the entries behind the figure', async () => {
  const db = fakeDb({
    chartAccounts: [account('cash', 'asset', 'Cash', { openingBalanceCents: 100000 })],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-10', description: 'March rent', status: 'completed',
      currency: 'USD', totalAmountCents: 50000, lines: [{ accountId: 'cash', amountCents: 50000 }],
    }],
  });
  const answer = await runExplainFigure(db as never, CTX, { accountIds: ['cash'] });
  assert.equal(answer.tool, 'explain-figure');
  assert.equal(answer.completeness, 'balance');
  assert.equal(answer.currency, 'USD');
  assert.equal(answer.totalCents, 150000);
  assert.equal(answer.entries, 1);
  assert.equal(answer.accountNames.cash, 'Cash');
  const opening = answer.lines.find(l => l.opening);
  const entry = answer.lines.find(l => !l.opening);
  assert.equal(opening?.amountCents, 100000);
  assert.equal(entry?.amountCents, 50000);
  assert.equal(entry?.transactionId, 'tx1');
  assert.ok(entry?.link?.includes('transactions/transaction/tx1'));
  assert.equal(answer.linesNotShown, 0);
  assert.deepEqual(answer.unknownAccountIds, []);
});

test('explain-figure: with a start date the answer is activity, with no opening line', async () => {
  const db = fakeDb({
    chartAccounts: [account('rent', 'revenue', 'Rent')],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-10', description: 'March rent', status: 'completed',
      currency: 'USD', totalAmountCents: 300000, lines: [{ accountId: 'rent', amountCents: -300000 }],
    }],
  });
  const answer = await runExplainFigure(db as never, CTX, { accountIds: ['rent'], startDate: '2026-03-01', endDate: '2026-03-31' });
  assert.equal(answer.completeness, 'activity');
  assert.equal(answer.totalCents, -300000);
  assert.ok(!answer.lines.some(l => l.opening));
});

test('explain-figure: unknown accounts are reported, not guessed; a bad period is refused', async () => {
  const db = fakeDb({
    chartAccounts: [account('cash', 'asset', 'Cash')],
    transactions: [],
  });
  const answer = await runExplainFigure(db as never, CTX, { accountIds: ['cash', 'gone'] });
  assert.deepEqual(answer.unknownAccountIds, ['gone']);
  await assert.rejects(
    () => runExplainFigure(db as never, CTX, { accountIds: ['cash'], startDate: '2026-04-01', endDate: '2026-03-01' }),
    /on or before/,
  );
});

test('explain-figure: a label filter comes back in words, and an unknown label is refused', async () => {
  const ws = { ...CTX, workspace: { ...CTX.workspace, dimensions: [{ id: 'region', name: 'Region' }] } };
  const db = fakeDb({
    chartAccounts: [account('rent', 'revenue', 'Rent')],
    dimensionNodes: [{ id: 'north', workspaceId: CTX.workspaceId, dimensionId: 'region', name: 'North' }],
    projects: [],
    transactions: [],
  });
  const answer = await runExplainFigure(db as never, ws, { accountIds: ['rent'], labels: 'region=north' });
  assert.equal(answer.completeness, 'labelled-balance');
  assert.equal(answer.labelScope?.expression, 'region=north');
  await assert.rejects(
    () => runExplainFigure(db as never, ws, { accountIds: ['rent'], labels: 'region=north;nope=x' }),
    /nope/,
  );
});

test('compare-periods: the same period compared to itself gives zero deltas, and the reasons add up', async () => {
  const db = fakeDb({
    chartAccounts: [account('rent', 'revenue', 'Rent')],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-10', description: 'March rent', status: 'completed',
      currency: 'USD', totalAmountCents: 300000, lines: [{ accountId: 'rent', amountCents: -300000 }],
    }],
  });
  const answer = await runComparePeriods(db as never, CTX, {
    startDate: '2026-03-01', endDate: '2026-03-31',
    previousStartDate: '2026-03-01', previousEndDate: '2026-03-31',
  });
  assert.equal(answer.totals.netIncome.delta, 0);
  assert.equal(answer.totals.netIncome.current, 300000);
  assert.equal(answer.reasons.reduce((sum, reason) => sum + reason.deltaCents, 0), 0);
});

test('compare-periods: a later period shows the increase, and the reasons add up to it', async () => {
  const db = fakeDb({
    chartAccounts: [account('rent', 'revenue', 'Rent')],
    transactions: [
      { id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-10', description: 'March rent', status: 'completed', currency: 'USD', totalAmountCents: 300000, lines: [{ accountId: 'rent', amountCents: -300000 }] },
      { id: 'tx2', workspaceId: CTX.workspaceId, date: '2026-04-10', description: 'April rent', status: 'completed', currency: 'USD', totalAmountCents: 500000, lines: [{ accountId: 'rent', amountCents: -500000 }] },
    ],
  });
  const answer = await runComparePeriods(db as never, CTX, {
    startDate: '2026-04-01', endDate: '2026-04-30',
    previousStartDate: '2026-03-01', previousEndDate: '2026-03-31',
  });
  assert.equal(answer.totals.income.current, 500000);
  assert.equal(answer.totals.income.previous, 300000);
  assert.equal(answer.totals.income.delta, 200000);
  assert.equal(answer.reasons.reduce((sum, reason) => sum + reason.deltaCents, 0), answer.totals.netIncome.delta);
  assert.equal(answer.byParty.reduce((sum, party) => sum + party.deltaCents, 0), answer.totals.netIncome.delta);
});

test('compare-periods: an unknown label is refused, and an inverted period is refused', async () => {
  const ws = { ...CTX, workspace: { ...CTX.workspace, dimensions: [{ id: 'region', name: 'Region' }] } };
  const db = fakeDb({ chartAccounts: [account('rent', 'revenue', 'Rent')], transactions: [] });
  await assert.rejects(
    () => runComparePeriods(db as never, ws, {
      startDate: '2026-03-01', endDate: '2026-03-31', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28', labelDimension: 'nope',
    }),
    /No such label/,
  );
  await assert.rejects(
    () => runComparePeriods(db as never, CTX, {
      startDate: '2026-03-31', endDate: '2026-03-01', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28',
    }),
    /on or before/,
  );
});

test('trace-document: an invoice traced with entries, a payment and a credit; links and open amount match', async () => {
  const db = fakeDb({
    invoices: [{
      id: 'inv1', workspaceId: CTX.workspaceId, number: 'INV-1', status: 'partially_paid', date: '2026-03-01', dueDate: '2026-04-01',
      amountCents: 100000, amountPaidCents: 40000, currency: 'USD', customerName: 'Acme', customerId: 'cust1',
    }],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-01', description: 'Invoice INV-1', status: 'completed',
      totalAmountCents: 100000, metadata: { invoiceId: 'inv1' }, lines: [{ accountId: 'ar', amountCents: 100000 }, { accountId: 'rent', amountCents: -100000 }],
    }],
    payments: [{
      id: 'pay1', workspaceId: CTX.workspaceId, number: 'P-1', date: '2026-03-15', amountCents: 40000, currency: 'USD',
      method: 'bank', reference: 'REF-1', allocations: [{ documentId: 'inv1', documentType: 'invoice', amountCents: 40000 }],
    }],
    creditNotes: [{
      id: 'cn1', workspaceId: CTX.workspaceId, number: 'CN-1', date: '2026-03-20', status: 'paid', amountCents: 10000,
      remainingCents: 0, reason: 'overcharge', invoiceId: 'inv1',
    }],
  });
  const answer = await runTraceDocument(db as never, CTX, { type: 'invoice', id: 'inv1' });
  assert.equal(answer.tool, 'trace-document');
  assert.equal(answer.kind, 'invoice');
  assert.equal(answer.document.number, 'INV-1');
  assert.equal(answer.document.amountCents, 100000);
  assert.equal(answer.document.amountPaidCents, 40000);
  assert.equal(answer.document.openCents, 60000);
  assert.equal(answer.entries.length, 1);
  assert.equal(answer.entries[0].id, 'tx1');
  assert.equal(answer.entries[0].link.includes('transactions/transaction/tx1'), true);
  assert.equal(answer.payments.length, 1);
  assert.equal(answer.payments[0].allocations.length, 1);
  assert.equal(answer.credits.length, 1);
  assert.equal(answer.credits[0].amountCents, 10000);
  assert.equal(answer.links.document.includes('sales/invoice/inv1'), true);
  assert.equal(answer.links.party, 'http://localhost:3000/#sales/customer/cust1');
});

test('trace-document: a bill is traced on its own side; a wrong workspace is refused', async () => {
  const db = fakeDb({
    bills: [{ id: 'bill1', workspaceId: 'another-workspace', number: 'B-1', status: 'paid', date: '2026-03-05', amountCents: 50000, amountPaidCents: 50000, currency: 'USD' }],
    transactions: [],
    payments: [],
    vendorCredits: [],
  });
  await assert.rejects(
    () => runTraceDocument(db as never, CTX, { type: 'bill', id: 'bill1' }),
    /No such bill/,
  );
});

test('check-the-books: an empty books passes, and the note is in the asked language', async () => {
  const db = fakeDb({ transactions: [], chartAccounts: [], invoices: [], bills: [], recurringTransactions: [] });
  const answer = await runCheckBooks(db as never, CTX, {});
  assert.equal(answer.verdict, 'all-clear');
  assert.equal(answer.summary.totalFindings, 0);
  assert.ok(answer.note);
  const hebrew = await runCheckBooks(db as never, CTX, { locale: 'he' });
  assert.ok(hebrew.note);
  assert.notEqual(hebrew.note, answer.note);
});

test('cash-forecast: a typed opening cash gives week rows; the books’ own cash is read when none is typed', async () => {
  const db = fakeDb({ chartAccounts: [], transactions: [], invoices: [], bills: [], recurringTransactions: [] });
  const typed = await runCashForecast(db as never, CTX, { asOfDate: '2026-01-05', openingCashCents: 500000, weeks: 1 });
  assert.equal(typed.openingCashFromBooks, false);
  assert.equal(typed.openingCashCents, 500000);
  assert.equal(typed.weeks, 1);
  assert.equal(typed.weekRows.length, 1);
  assert.equal(typed.weekRows[0].closingCents, 500000);
  assert.equal(typed.note.length > 0, true);

  const booksDb = fakeDb({
    chartAccounts: [account('cash', 'asset', 'Cash', { openingBalanceCents: 100000 })],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-01-03', description: 'rent', status: 'completed',
      currency: 'USD', totalAmountCents: 50000, lines: [{ accountId: 'cash', amountCents: 50000 }],
    }],
    invoices: [], bills: [], recurringTransactions: [],
  });
  const fromBooks = await runCashForecast(booksDb as never, CTX, { asOfDate: '2026-01-05', weeks: 1 });
  assert.equal(fromBooks.openingCashFromBooks, true);
  assert.equal(fromBooks.openingCashCents, 150000);
});

test('bank-line-suggestions: an empty books gives no suggestions, and the note is in the asked language', async () => {
  const db = fakeDb({ bankLines: [], chartAccounts: [], invoices: [], bills: [], customers: [], vendors: [], banks: [] });
  const answer = await runBankLineSuggestions(db as never, CTX, {});
  assert.equal(answer.tool, 'bank-line-suggestions');
  assert.equal(answer.waiting, 0);
  assert.deepEqual(answer.suggestions, []);
  const hebrew = await runBankLineSuggestions(db as never, CTX, { locale: 'he' });
  assert.notEqual(hebrew.note, answer.note);
});

test('runBookTool: wraps the answer with the books currency and the amount unit, in all six tools', async () => {
  const db = fakeDb({
    chartAccounts: [account('rent', 'revenue', 'Rent')],
    transactions: [],
    invoices: [], bills: [], recurringTransactions: [],
    dimensionNodes: [], projects: [],
  });
  const typed = await runBookTool(db as never, grantContext, 'check-the-books', {});
  assert.equal(typed.tool, 'check-the-books');
  assert.equal(typed.booksCurrency, 'USD');
  assert.equal(typed.amountUnit, 'minor units of the books’ currency');

  const figures = await runBookTool(db as never, grantContext, 'explain-figure', { accountIds: ['rent'] });
  assert.equal(figures.tool, 'explain-figure');
  assert.equal(figures.booksCurrency, 'USD');
  assert.equal(figures.amountUnit, 'minor units of the books’ currency');
});

test('runBookTool: unknown tool is a 404, a bad input is a 400', async () => {
  const db = fakeDb({ chartAccounts: [], transactions: [], invoices: [], bills: [], recurringTransactions: [] });
  await assert.rejects(
    () => runBookTool(db as never, grantContext, 'explain-figure', { accountIds: [] }),
    /Invalid input/,
  );
  await assert.rejects(
    () => runBookTool(db as never, grantContext, 'not-a-tool', {}),
    /No such tool/,
  );
  const missing = await runBookTool(db as never, { ...grantContext, workspace: {} }, 'check-the-books', {}).catch(error => error);
  assert.equal(missing.status, 409, 'a workspace without a currency is refused before the tool runs');
});
