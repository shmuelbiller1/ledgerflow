/**
 * The six explain-the-books tools (AI #6): each answers from the books’ own code, and every tool
 * carries a localized note, the records’ links and the answer wrapper. The fake database is the
 * contract the tools rely on: collection queries filtered by workspaceId, doc reads, the stream
 * path (loadTransactions) and the readRows pair the explain and bank-line tools use.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';

import {
  runExplainFigure, runComparePeriods, runTraceDocument, runCheckBooks, runCashForecast, runBankLineSuggestions,
} from '../areas/reports/server';
import { runBookTool } from '../areas/assistant/server/bookToolsService';
import { shownBookToolAnswer } from '../server/services/agentBooks';
import type { BooksToolsContext } from '../areas/reports/server';
import { createMcpHandler } from '../server/integrations/mcpAdapter';
import { MemoryDb } from './helpers/commandTestUtils';

type Row = Record<string, unknown> & { id: string; workspaceId?: string };

type Query = {
  where: (field: string, op: string, value: unknown) => Query;
  limit: (count: number) => Query;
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
  const readField = (row: Row, field: string): unknown => {
    if (field in row) return row[field];
    if (!field.includes('.')) return undefined;
    return field.split('.').reduce<unknown>(
      (cur, part) => (cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined),
      row,
    );
  };
  const applyFilters = (name: string, clauses: Array<{ field: string; op: string; value: unknown }>) =>
    (rows[name] ?? []).filter(row => clauses.every(c => {
      const actual = readField(row, c.field);
      if (c.op === '==') return actual === c.value;
      if (c.op === '>=') return typeof actual === 'string' && typeof c.value === 'string' ? actual >= c.value : false;
      if (c.op === '<') return typeof actual === 'string' && typeof c.value === 'string' ? actual < c.value : false;
      return false;
    }));
  const query = (name: string, clauses: Array<{ field: string; op: string; value: unknown }> = []): Query => ({
    where(field, op, value) { return query(name, [...clauses, { field, op, value }]); },
    limit() { return query(name, clauses); },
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

function account(id: string, type: string, name: string, extra: Partial<Row> = {}): Row {
  return { id, workspaceId: CTX.workspaceId, name, code: id, type, category: '', balanceCents: 0, ...extra };
}

const PARTNER_WS = 'ws_partner';
const PARTNER_GRANT = 'grant_partner';
const PARTNER_PERSON = 'person-1';
const PARTNER_CLIENT = 'client-1';

function partnerFixture(options: { workspace?: Record<string, unknown>; grant?: Record<string, unknown> } = {}) {
  const db = new MemoryDb();
  const workspace = { id: PARTNER_WS, uid: PARTNER_PERSON, members: [PARTNER_PERSON], currency: 'USD', timezone: 'UTC', ...options.workspace };
  const budget = { requestsPerDay: 1000, evidencePerDay: 100, proposalsPerDay: 100 };
  const grant = {
    id: PARTNER_GRANT, workspaceId: PARTNER_WS, personId: PARTNER_PERSON, clientId: PARTNER_CLIENT, clientName: 'Test App',
    status: 'active', tokenVersion: 1, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    operations: ['books.read'], budget, ...options.grant,
  };
  db.seed(`workspaces/${PARTNER_WS}`, workspace);
  db.seed(`agentGrants/${PARTNER_GRANT}`, grant);
  const context = {
    workspaceId: PARTNER_WS, workspace: db.read(`workspaces/${PARTNER_WS}`)!,
    grant: { ...grant }, client: { id: PARTNER_CLIENT }, personId: PARTNER_PERSON, role: 'owner', plan: 'pro',
    operations: ['books.read'], grantOperations: ['books.read'], tokenScope: ['books.read'],
    fields: ['totals'], sources: ['partner-upload'], purpose: 'test', budget,
  } as never;
  return { db, context };
}

function seedPartnerBooks(db: MemoryDb, ws = PARTNER_WS) {
  db.seed(`chartAccounts/${ws}_cash`, { id: `${ws}_cash`, workspaceId: ws, name: 'Cash', code: '1000', type: 'asset', category: '', balanceCents: 0, openingBalanceCents: 0 });
  db.seed(`chartAccounts/${ws}_ar`, { id: `${ws}_ar`, workspaceId: ws, name: 'Accounts Receivable', code: '1100', type: 'asset', category: '', balanceCents: 0 });
  db.seed(`chartAccounts/${ws}_rent`, { id: `${ws}_rent`, workspaceId: ws, name: 'Rent', code: '6100', type: 'expense', category: '', balanceCents: 0 });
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
    (error: unknown) => (error as { status?: number; message?: string }).status === 400 && /on or before/.test((error as Error).message),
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
    (error: unknown) => (error as { status?: number }).status === 400 && /nope/.test((error as Error).message),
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
    (error: unknown) => (error as { status?: number }).status === 400 && /No such label/.test((error as Error).message),
  );
  await assert.rejects(
    () => runComparePeriods(db as never, CTX, {
      startDate: '2026-03-31', endDate: '2026-03-01', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28',
    }),
    (error: unknown) => (error as { status?: number }).status === 400 && /on or before/.test((error as Error).message),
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
    paymentAllocations: [{
      id: 'alloc1', workspaceId: CTX.workspaceId, documentId: 'inv1', sourceType: 'payment', sourceId: 'pay1', kind: 'payment', amountCents: 40000,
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
    paymentAllocations: [],
    payments: [],
    vendorCredits: [],
  });
  await assert.rejects(
    () => runTraceDocument(db as never, CTX, { type: 'bill', id: 'bill1' }),
    (error: unknown) => (error as { status?: number; code?: string }).status === 404 && (error as { code?: string }).code === 'NOT_FOUND' && /No such bill/.test((error as Error).message),
  );
});

test('check-the-books: an empty books passes, and the note is in the asked language', async () => {
  const db = fakeDb({ transactions: [], chartAccounts: [], invoices: [], bills: [], recurring: [] });
  const answer = await runCheckBooks(db as never, CTX, {});
  assert.equal(answer.verdict, 'all-clear');
  assert.equal(answer.summary.totalFindings, 0);
  assert.ok(answer.note);
  assert.equal(answer.findingsNotShown, 0);
  const hebrew = await runCheckBooks(db as never, CTX, { locale: 'he' });
  assert.ok(hebrew.note);
  assert.notEqual(hebrew.note, answer.note);
});

test('check-the-books: loads the extra sources the health monitor reads', async () => {
  const db = fakeDb({
    chartAccounts: [account('cash', 'asset', 'Cash'), account('rev', 'income', 'Revenue')],
    transactions: [{
      id: 'tx1', workspaceId: CTX.workspaceId, date: '2026-03-01', description: 'Sale', status: 'completed',
      currency: 'USD', totalAmountCents: 100, lines: [{ accountId: 'cash', amountCents: 100 }, { accountId: 'rev', amountCents: -100 }],
    }],
    invoices: [], bills: [], recurring: [],
    payments: [{ id: 'pay_missing', workspaceId: CTX.workspaceId, number: 'PAY-1', status: 'completed', amountCents: 5000, paymentDate: '2026-03-05', currency: 'USD' }],
  });
  const answer = await runCheckBooks(db as never, CTX, { asOfDate: '2026-03-15' });
  assert.equal(answer.verdict, 'problems');
  assert.ok(answer.checks.some(check => check.id === 'payment-ledger' && check.title.includes('PAY-1')));
});

test('check-the-books: many findings are capped, and the summary still counts them all', async () => {
  const transactions: Row[] = Array.from({ length: 120 }, (_, index) => ({
    id: `tx${index}`, workspaceId: CTX.workspaceId, date: '2026-01-01', status: 'completed', currency: 'USD',
    description: `Entry ${index}`, lines: [{ accountId: 'missing', amountCents: 100 + index }],
  }));
  const db = fakeDb({ transactions, chartAccounts: [], invoices: [], bills: [], recurring: [] });
  const answer = await runCheckBooks(db as never, CTX, {});
  assert.equal(answer.verdict, 'problems');
  assert.equal(answer.checks.length, 100);
  assert.equal(answer.findingsNotShown, answer.summary.totalFindings - 100);
  assert.ok(answer.summary.totalFindings > 100);
});

test('cash-forecast: a typed opening cash gives week rows; the books’ own cash is read when none is typed', async () => {
  const db = fakeDb({ chartAccounts: [], transactions: [], invoices: [], bills: [], recurring: [] });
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
    invoices: [], bills: [], recurring: [],
  });
  const fromBooks = await runCashForecast(booksDb as never, CTX, { asOfDate: '2026-01-05', weeks: 1 });
  assert.equal(fromBooks.openingCashFromBooks, true);
  assert.equal(fromBooks.openingCashCents, 150000);
});

test('cash-forecast: a month-end recurring rule keeps its anchor day', async () => {
  const db = fakeDb({
    chartAccounts: [account('rent', 'expense', 'Rent')],
    transactions: [], invoices: [], bills: [],
    recurring: [{
      id: 'r_anchor', workspaceId: CTX.workspaceId, description: 'Rent', amountCents: 100000, frequency: 'monthly',
      nextOccurrence: '2027-02-28', anchorDay: 31, endDate: '2027-03-30', isActive: true, status: 'active',
      template: { lines: [{ accountId: 'rent', amountCents: 100000 }] },
    }],
  });
  const answer = await runCashForecast(db as never, CTX, { asOfDate: '2027-02-01', weeks: 10 });
  assert.equal(answer.totalOutflowCents, 100000);
  assert.equal(answer.weekRows.reduce((sum, week) => sum + week.outflowCents, 0), 100000);
});

test('cash-forecast: a ledger reading that fails is refused, with the reason, not approximated', async () => {
  const db = fakeDb({
    chartAccounts: [account('cash', 'asset', 'Cash')],
    transactions: [{
      id: 'tx-overflow', workspaceId: CTX.workspaceId, date: '2026-01-03', description: 'overflow', status: 'completed',
      currency: 'USD', totalAmountCents: 50000, lines: [{ accountId: 'cash', amountCents: 50000, baseAmountCents: 9007199254740992 }],
    }],
    invoices: [], bills: [], recurring: [],
  });
  await assert.rejects(
    () => runCashForecast(db as never, CTX, { asOfDate: '2026-01-05', weeks: 1 }),
    (error: unknown) => {
      const refused = error as { status?: number; code?: string; details?: { reason?: string; detail?: string } };
      return refused.status === 409 && refused.code === 'INVALID_INPUT'
        && refused.details?.reason === 'LEDGER_BALANCE_UNAVAILABLE' && /Monetary overflow/.test(refused.details?.detail ?? '');
    },
  );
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

test('bank-line-suggestions: reason notes are translated and the Hebrew is corrected', async () => {
  const fixtures = await import('../locales/he/server-answers.json', { with: { type: 'json' } });
  const rows = fixtures.default as Record<string, string>;
  assert.doesNotMatch(rows['bookTools.bank.notNamed'], /לא מזמנת/);
  assert.doesNotMatch(rows['bookTools.bank.undone'], /ונבטלה/);
  assert.match(rows['bookTools.bank.notNamed'], /אינה מזכירה/);
  assert.match(rows['bookTools.bank.undone'], /ובוטלה/);
});

test('shownBookToolAnswer: bank and tax numbers in account and party names are cut', () => {
  const shown = shownBookToolAnswer({
    accountNames: { cash: 'Bank 123456789012' },
    lines: [{ accountName: 'Bank 123456789012', partyName: 'Acme 12-3456789' }],
    linkedParty: 'Acme 12-3456789',
  });
  const text = JSON.stringify(shown);
  assert.equal(text.includes('123456789012'), false);
  assert.equal(text.includes('12-3456789'), false);
  assert.match(text, /…9012/);
  assert.match(text, /…6789/);
});

test('runBookTool: wraps the answer with the books currency and the amount unit, in all six tools', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  db.seed(`invoices/inv1`, { id: 'inv1', workspaceId: PARTNER_WS, number: 'INV-1', status: 'open', date: '2026-03-01', dueDate: '2026-04-01', amountCents: 100000, amountPaidCents: 0, currency: 'USD', customerName: 'Acme', customerId: 'cust1' });
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['explain-figure', { accountIds: [`${PARTNER_WS}_rent`] }, 'explain-figure'],
    ['compare-periods', { startDate: '2026-03-01', endDate: '2026-03-31', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28' }, 'compare-periods'],
    ['trace-document', { type: 'invoice', id: 'inv1' }, 'trace-document'],
    ['check-the-books', {}, 'check-the-books'],
    ['cash-forecast', { asOfDate: '2026-03-15', weeks: 1 }, 'cash-forecast'],
    ['bank-line-suggestions', {}, 'bank-line-suggestions'],
  ];
  for (const [tool, input, expected] of cases) {
    const answer = await runBookTool(db as never, context, tool, input);
    assert.equal(answer.tool, expected, tool);
    assert.equal(answer.booksCurrency, 'USD', tool);
    assert.equal(answer.amountUnit, 'minor units of the record’s own currency, else of booksCurrency', tool);
  }
});

test('runBookTool: foreign-currency amounts are not declared as the books currency', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  db.seed('invoices/inv_jpy', {
    id: 'inv_jpy', workspaceId: PARTNER_WS, number: 'INV-JPY', status: 'open', date: '2026-03-01', dueDate: '2026-04-01',
    amountCents: 1000, amountPaidCents: 0, currency: 'JPY', exchangeRate: 0.0067, customerName: 'Tokyo Co', customerId: 'cust_jp',
  });
  const trace = await runBookTool(db as never, context, 'trace-document', { type: 'invoice', id: 'inv_jpy' });
  assert.equal(trace.booksCurrency, 'USD');
  assert.equal(trace.amountUnit, 'minor units of the record’s own currency, else of booksCurrency');
  const document = trace.document as { amountCents: number; currency?: string };
  assert.equal(document.amountCents, 1000);
  assert.equal(document.currency, 'JPY');
});

test('runBookTool: unknown tool is a 404, a bad input is a 400', async () => {
  const { db, context } = partnerFixture();
  await assert.rejects(
    () => runBookTool(db as never, context, 'explain-figure', { accountIds: [] }),
    (error: unknown) => (error as { status?: number }).status === 400 && /Invalid input/.test((error as Error).message),
  );
  await assert.rejects(
    () => runBookTool(db as never, context, 'not-a-tool', {}),
    (error: unknown) => (error as { status?: number }).status === 404 && /No such tool/.test((error as Error).message),
  );
  const missing = await runBookTool(db as never, { ...(context as Record<string, unknown>), workspace: {} } as never, 'check-the-books', {}).catch(error => error);
  assert.equal(missing.status, 409, 'a workspace without a currency is refused before the tool runs');
});

test('runBookTool: a connection tied to one company gets nothing from another company', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  seedPartnerBooks(db, 'ws_other');
  db.seed('invoices/other_inv', { id: 'other_inv', workspaceId: 'ws_other', number: 'OTHER-1', status: 'open', date: '2026-03-01', dueDate: '2026-04-01', amountCents: 999000, amountPaidCents: 0, currency: 'USD', customerName: 'Other Co', customerId: 'other_c' });
  db.seed('transactions/other_tx', { id: 'other_tx', workspaceId: 'ws_other', date: '2026-03-02', status: 'completed', currency: 'USD', description: 'Other company entry', totalAmountCents: 999000, metadata: { invoiceId: 'other_inv' }, lines: [{ accountId: 'ws_other_rent', amountCents: 999000 }] });

  await assert.rejects(
    () => runBookTool(db as never, context, 'trace-document', { type: 'invoice', id: 'other_inv' }),
    (error: unknown) => (error as { status?: number }).status === 404,
  );
  const figures = await runBookTool(db as never, context, 'explain-figure', { accountIds: ['ws_other_rent'] });
  assert.deepEqual(figures.unknownAccountIds, ['ws_other_rent']);
  assert.equal(figures.totalCents, 0);
  const check = await runBookTool(db as never, context, 'check-the-books', {});
  assert.equal((check.summary as { totalFindings: number }).totalFindings, 0);
  const forecast = await runBookTool(db as never, context, 'cash-forecast', { asOfDate: '2026-03-15', weeks: 1 });
  assert.equal(forecast.skippedOtherCurrency, 0);
  const bank = await runBookTool(db as never, context, 'bank-line-suggestions', {});
  assert.deepEqual(bank.suggestions, []);
});

test('runBookTool: a world-scoped books refuses all six explain tools with ASSISTANT_WORLD_SCOPE', async () => {
  const { db, context } = partnerFixture({ workspace: { assistantWorldScope: 'company:one' } });
  const inputs: Record<string, Record<string, unknown>> = {
    'explain-figure': { accountIds: ['cash'] },
    'compare-periods': { startDate: '2026-03-01', endDate: '2026-03-31', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28' },
    'trace-document': { type: 'invoice', id: 'inv1' },
    'check-the-books': {},
    'cash-forecast': {},
    'bank-line-suggestions': {},
  };
  for (const [tool, input] of Object.entries(inputs)) {
    await assert.rejects(
      () => runBookTool(db as never, context, tool, input),
      (error: unknown) => (error as { status?: number; code?: string }).status === 403 && (error as { code?: string }).code === 'ASSISTANT_WORLD_SCOPE',
      tool,
    );
  }
});

test('trace-document: credits applied to another document appear from their allocation rows', async () => {
  const db = fakeDb({
    invoices: [
      { id: 'invA', workspaceId: CTX.workspaceId, number: 'A-1', status: 'open', date: '2026-03-01', amountCents: 10000, amountPaidCents: 0, currency: 'USD', customerId: 'c1' },
      { id: 'invB', workspaceId: CTX.workspaceId, number: 'B-1', status: 'paid', date: '2026-03-02', amountCents: 10000, amountPaidCents: 10000, currency: 'USD', customerId: 'c1' },
    ],
    bills: [
      { id: 'billA', workspaceId: CTX.workspaceId, number: 'BA-1', status: 'open', date: '2026-03-01', amountCents: 5000, amountPaidCents: 0, currency: 'USD', vendorId: 'v1' },
      { id: 'billB', workspaceId: CTX.workspaceId, number: 'BB-1', status: 'paid', date: '2026-03-02', amountCents: 5000, amountPaidCents: 5000, currency: 'USD', vendorId: 'v1' },
    ],
    transactions: [], payments: [],
    paymentAllocations: [
      { id: 'alloc_cn', workspaceId: CTX.workspaceId, documentId: 'invB', documentType: 'invoice', kind: 'credit', sourceType: 'creditNote', sourceId: 'cn1', amountCents: 10000 },
      { id: 'alloc_vc', workspaceId: CTX.workspaceId, documentId: 'billB', documentType: 'bill', kind: 'credit', sourceType: 'vendorCredit', sourceId: 'vc1', amountCents: 5000 },
    ],
    creditNotes: [{ id: 'cn1', workspaceId: CTX.workspaceId, number: 'CN-1', date: '2026-03-03', status: 'applied', amountCents: 10000, remainingCents: 0, currency: 'USD', invoiceId: 'invA' }],
    vendorCredits: [{ id: 'vc1', workspaceId: CTX.workspaceId, number: 'VC-1', date: '2026-03-03', status: 'applied', amountCents: 5000, remainingCents: 0, currency: 'USD', billId: 'billA' }],
  });
  const invoice = await runTraceDocument(db as never, CTX, { type: 'invoice', id: 'invB' });
  assert.equal(invoice.document.openCents, 0);
  assert.deepEqual(invoice.credits.map(credit => credit.id), ['cn1']);
  assert.equal(invoice.credits[0].amountCents, 10000);
  const bill = await runTraceDocument(db as never, CTX, { type: 'bill', id: 'billB' });
  assert.equal(bill.document.openCents, 0);
  assert.deepEqual(bill.credits.map(credit => credit.id), ['vc1']);
  assert.equal(bill.credits[0].amountCents, 5000);
});

test('runBookTool: long numbers in typed text are cut, and pay, bank and tax fields stay out', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  db.seed('transactions/tx_mask', {
    id: 'tx_mask', workspaceId: PARTNER_WS, date: '2026-03-02', status: 'completed', currency: 'USD',
    description: 'Card 4111 1111 1111 1111 rent', payee: 'Acme 123456789012', totalAmountCents: 50000,
    metadata: { invoiceId: 'inv_mask' }, lines: [{ accountId: `${PARTNER_WS}_rent`, amountCents: 50000 }],
  });
  db.seed('invoices/inv_mask', {
    id: 'inv_mask', workspaceId: PARTNER_WS, number: 'INV-9', status: 'partially_paid', date: '2026-03-01', dueDate: '2026-04-01',
    amountCents: 100000, amountPaidCents: 40000, currency: 'USD', customerName: 'Acme', customerId: 'cust1',
    salaryCents: 777700, bankAccount: 'GB82WEST12345698765432', taxId: '12-3456789',
  });
  db.seed('paymentAllocations/alloc_mask', { id: 'alloc_mask', workspaceId: PARTNER_WS, documentId: 'inv_mask', sourceType: 'payment', sourceId: 'pay_mask', kind: 'payment', amountCents: 40000 });
  db.seed('payments/pay_mask', {
    id: 'pay_mask', workspaceId: PARTNER_WS, number: 'P-9', date: '2026-03-03', amountCents: 40000, currency: 'USD', method: 'bank',
    reference: 'Transfer 123456789012', allocations: [{ documentId: 'inv_mask', documentType: 'invoice', amountCents: 40000 }],
  });
  db.seed('creditNotes/cn_mask', {
    id: 'cn_mask', workspaceId: PARTNER_WS, number: 'CN-9', date: '2026-03-04', status: 'paid', amountCents: 10000, remainingCents: 0,
    reason: 'Tax 12-3456789', invoiceId: 'inv_mask',
  });
  const figures = await runBookTool(db as never, context, 'explain-figure', { accountIds: [`${PARTNER_WS}_rent`] });
  const text = JSON.stringify(figures);
  assert.equal(text.includes('4111 1111 1111 1111'), false);
  assert.equal(text.includes('123456789012'), false);
  assert.match(text, /…1111/);
  assert.match(text, /…9012/);
  const lines = figures.lines as Array<{ payee?: string; description?: string }>;
  assert.match(lines[0]?.payee ?? '', /…9012/);
  assert.match(lines[0]?.description ?? '', /…1111/);

  const trace = await runBookTool(db as never, context, 'trace-document', { type: 'invoice', id: 'inv_mask' });
  const traceText = JSON.stringify(trace);
  assert.equal(traceText.includes('123456789012'), false);
  assert.equal(traceText.includes('12-3456789'), false);
  assert.equal(traceText.includes('777700'), false);
  assert.equal(traceText.includes('GB82WEST12345698765432'), false);
  assert.match(traceText, /…9012/);
  assert.match(traceText, /…6789/);
});

test('runBookTool: a grant revoked during a read stops the answer before it is given out', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  const realCollection = db.collection.bind(db);
  let revoked = false;
  (db as unknown as { collection: (name: string) => unknown }).collection = (name: string) => {
    const collection = realCollection(name) as { where: (...args: unknown[]) => unknown };
    if (name !== 'chartAccounts') return collection;
    return new Proxy(collection, {
      get(target, prop, receiver) {
        if (prop !== 'where') return Reflect.get(target, prop, receiver);
        return (...args: unknown[]) => {
          const query = (target.where as (...a: unknown[]) => { get: () => Promise<unknown> })(...args);
          const originalGet = query.get.bind(query);
          query.get = async () => {
            const snapshot = await originalGet();
            if (!revoked) {
              revoked = true;
              const grant = db.read(`agentGrants/${PARTNER_GRANT}`)!;
              db.seed(`agentGrants/${PARTNER_GRANT}`, { ...grant, status: 'revoked', revokedAt: new Date().toISOString() });
            }
            return snapshot;
          };
          return query;
        };
      },
    });
  };
  await assert.rejects(
    () => runBookTool(db as never, context, 'explain-figure', { accountIds: [`${PARTNER_WS}_rent`] }),
    (error: unknown) => (error as { status?: number; code?: string }).status === 401 && (error as { code?: string }).code === 'AGENT_GRANT_REVOKED',
  );
  assert.equal(revoked, true);
});

test('runBookTool: the six tools never call an AI provider, with provider keys removed', async () => {
  const keys = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('the tools must not call the network'); }) as typeof fetch;
  try {
    const { db, context } = partnerFixture();
    seedPartnerBooks(db);
    db.seed('invoices/inv_ai', { id: 'inv_ai', workspaceId: PARTNER_WS, number: 'INV-AI', status: 'open', date: '2026-03-01', dueDate: '2026-04-01', amountCents: 1000, amountPaidCents: 0, currency: 'USD', customerName: 'Acme', customerId: 'cust1' });
    const answers = await Promise.all([
      runBookTool(db as never, context, 'explain-figure', { accountIds: [`${PARTNER_WS}_rent`] }),
      runBookTool(db as never, context, 'compare-periods', { startDate: '2026-03-01', endDate: '2026-03-31', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28' }),
      runBookTool(db as never, context, 'trace-document', { type: 'invoice', id: 'inv_ai' }),
      runBookTool(db as never, context, 'check-the-books', {}),
      runBookTool(db as never, context, 'cash-forecast', { asOfDate: '2026-03-15', weeks: 1 }),
      runBookTool(db as never, context, 'bank-line-suggestions', {}),
    ]);
    assert.equal(answers.length, 6);
    assert.equal(calls, 0, 'no provider or network call');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test('MCP tools/call reaches all six explain tools, not only tools/list', async () => {
  const { db, context } = partnerFixture();
  seedPartnerBooks(db);
  db.seed('invoices/inv_mcp', { id: 'inv_mcp', workspaceId: PARTNER_WS, number: 'INV-MCP', status: 'open', date: '2026-03-01', dueDate: '2026-04-01', amountCents: 1000, amountPaidCents: 0, currency: 'USD', customerName: 'Acme', customerId: 'cust1' });
  const app = express();
  app.use(express.json());
  app.post('/mcp', (req, _res, next) => {
    const tagged = req as unknown as { agentGrant: unknown; correlationId: string };
    tagged.agentGrant = context;
    tagged.correlationId = 'mcp-book-tools-test';
    next();
  }, createMcpHandler(() => db as never));
  const server = await new Promise<Server>(resolve => { const listening = app.listen(0, () => resolve(listening)); });
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } }),
      });
      const text = await response.text();
      return JSON.parse(text) as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> }; error?: unknown };
    };
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['ledgerflow_explain_figure', { accountIds: [`${PARTNER_WS}_rent`] }, 'explain-figure'],
      ['ledgerflow_compare_periods', { startDate: '2026-03-01', endDate: '2026-03-31', previousStartDate: '2026-02-01', previousEndDate: '2026-02-28' }, 'compare-periods'],
      ['ledgerflow_trace_document', { type: 'invoice', id: 'inv_mcp' }, 'trace-document'],
      ['ledgerflow_check_the_books', {}, 'check-the-books'],
      ['ledgerflow_cash_forecast', { asOfDate: '2026-03-15', weeks: 1 }, 'cash-forecast'],
      ['ledgerflow_bank_line_suggestions', {}, 'bank-line-suggestions'],
    ];
    for (const [name, args, expected] of cases) {
      const body = await call(name, args);
      assert.ok(body.result, `${name}: ${JSON.stringify(body)}`);
      assert.notEqual(body.result?.isError, true, `${name}: ${JSON.stringify(body)}`);
      const payload = body.result?.structuredContent as { status?: string; result?: { tool?: string } };
      assert.equal(payload.status, 'success', name);
      assert.equal(payload.result?.tool, expected, name);
    }
    const listResponse = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'list', method: 'tools/list' }),
    });
    const listed = JSON.parse(await listResponse.text()) as { result?: { tools?: Array<{ name: string }> } };
    const names = listed.result?.tools?.map(tool => tool.name) ?? [];
    for (const [name] of cases) assert.equal(names.includes(name), true, `${name} is listed`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
