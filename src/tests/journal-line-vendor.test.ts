/**
 * F-7 (#2086): a journal expense line may name a vendor. The vendor is checked like a bill's
 * (exists in these books, only on an expense line), the journal expense counts in expenses by
 * vendor and in 1099 totals for its named vendor, and an unassigned journal expense stays unassigned.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';
import type { AnyCommandDefinition } from '../server/commands/types';
import { journalCreateCommand } from '../server/commands/ledger';
import { ledgerBulkCommand } from '../server/commands/ledgerBulk';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { contactDeleteCommand } from '../server/commands/workspaceHousekeeping';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { executeRegisteredReport } from '../server/services/registeredReportsService';
import type { Firestore } from '../server/db/firestore';
import { COMPLIANCE_1099_ALGO } from '../lib/algorithms/compliance-1099';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import type { ChartAccount, Transaction } from '../types';

const OWNER = 'owner-1';
const WS = 'ws-jv';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [journalCreateCommand, ledgerBulkCommand, journalReverseCommand, contactDeleteCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, { uid: OWNER, name: 'Vendor Journal Co', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' } });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Pipes Ltd' });
  db.seed('vendors/foreign-vendor', { workspaceId: 'ws-other', uid: OWNER, name: 'Other Books Ltd' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const journal = (lines: Array<{ accountId: string; amountCents: number; vendorId?: string }>, extra: Record<string, unknown> = {}) => ({
  transaction: {
    workspaceId: WS, date: '2026-03-10', description: 'Journal entry', currency: 'USD',
    totalAmountCents: Math.max(...lines.map(line => Math.abs(line.amountCents))), status: 'completed', type: 'journal', lines, ...extra,
  },
});

const refusal = async (answer: Response) => {
  const body = await answer.json() as { message?: string; code?: string };
  return { status: answer.status, message: String(body.message || ''), code: String(body.code || '') };
};

describe('F-7 journal expense vendor', () => {
  test('an expense line keeps its vendor on the saved entry', async () => {
    const h = await harness();
    const ok = await h.run(OWNER, 'journal.create', journal([
      { accountId: id('rent'), amountCents: 25000, vendorId: id('v1') },
      { accountId: id('bank'), amountCents: -25000 },
    ]));
    assert.equal(ok.status, 200, await ok.clone().text());
    const saved = h.db.entries('transactions').find(entry => JSON.stringify(entry.data).includes(id('v1')));
    assert.ok(saved, 'the saved journal names the vendor');
    const lines = saved!.data.lines as Array<{ vendorId?: string }>;
    assert.equal(lines[0].vendorId, id('v1'));
  });

  test('a missing vendor is refused with a clear reason', async () => {
    const h = await harness();
    const bad = await refusal(await h.run(OWNER, 'journal.create', journal([
      { accountId: id('rent'), amountCents: 25000, vendorId: id('nope') },
      { accountId: id('bank'), amountCents: -25000 },
    ])));
    assert.equal(bad.status, 400, bad.message);
    assert.equal(bad.code, 'INVALID_INPUT');
    assert.match(bad.message, /does not exist in these books/);
  });

  test('a foreign vendor is refused', async () => {
    const h = await harness();
    const bad = await refusal(await h.run(OWNER, 'journal.create', journal([
      { accountId: id('rent'), amountCents: 25000, vendorId: 'foreign-vendor' },
      { accountId: id('bank'), amountCents: -25000 },
    ])));
    assert.equal(bad.status, 403, bad.message);
    assert.equal(bad.code, 'WRONG_WORKSPACE');
    assert.match(bad.message, /does not exist in these books/);
  });

  test('a vendor on a line that is not an expense is refused', async () => {
    const h = await harness();
    const bad = await refusal(await h.run(OWNER, 'journal.create', journal([
      { accountId: id('bank'), amountCents: 25000, vendorId: id('v1') },
      { accountId: id('sales'), amountCents: -25000 },
    ])));
    assert.equal(bad.status, 400, bad.message);
    assert.equal(bad.code, 'INVALID_INPUT');
    assert.match(bad.message, /is not an expense account/);
  });

  test('a vendor used on a journal expense cannot be deleted, so the entry can still be reversed', async () => {
    const h = await harness();
    const made = await h.run(OWNER, 'journal.create', journal([
      { accountId: id('rent'), amountCents: 25000, vendorId: id('v1') },
      { accountId: id('bank'), amountCents: -25000 },
    ]));
    assert.equal(made.status, 200, await made.clone().text());
    const original = h.db.entries('transactions').find(entry => JSON.stringify(entry.data).includes(id('v1')));
    assert.ok(original, 'the saved journal names the vendor');
    const used = await refusal(await h.run(OWNER, 'contact.delete', { side: 'vendor', id: id('v1') }));
    assert.equal(used.status, 409, used.message);
    assert.match(used.message, /used by/);
    const reversed = await h.run(OWNER, 'journal.reverse', { id: original!.id, reversalDate: '2026-03-11', reason: 'Correction' });
    assert.equal(reversed.status, 200, await reversed.clone().text());
    const reversal = h.db.entries('transactions').find(entry => (entry.data.metadata as { reversesTxId?: string } | undefined)?.reversesTxId === original!.id);
    assert.ok(reversal, 'the entry reverses');
    const lines = reversal!.data.lines as Array<{ vendorId?: string }>;
    assert.ok(lines.some(line => line.vendorId === id('v1')), 'the reversal copies the journal line vendor');
  });

  test('a journal payment and its reversal in the same year net to zero in 1099 totals', async () => {
    const h = await harness();
    const made = await h.run(OWNER, 'journal.create', journal([
      { accountId: id('rent'), amountCents: 300000, vendorId: id('v1') },
      { accountId: id('bank'), amountCents: -300000 },
    ]));
    assert.equal(made.status, 200, await made.clone().text());
    const original = h.db.entries('transactions').find(entry => JSON.stringify(entry.data).includes(id('v1')));
    assert.ok(original, 'the saved journal names the vendor');
    const reversed = await h.run(OWNER, 'journal.reverse', { id: original!.id, reversalDate: '2026-03-11', reason: 'Undo' });
    assert.equal(reversed.status, 200, await reversed.clone().text());
    const transactions = h.db.entries('transactions').map(entry => entry.data as unknown as Transaction);
    const accounts = [
      { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
      { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    ] as unknown as ChartAccount[];
    const ctx = buildAlgorithmContext(transactions, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD',
      { vendors: [{ id: id('v1'), name: 'Pipes Ltd', is1099: true }], bills: [], payments: [] } as never);
    const out = COMPLIANCE_1099_ALGO.compute(ctx, { year: '2026', threshold: 600 });
    assert.deepEqual(out.rows, [], 'the payment and its reversal net to zero');
    const total = out.metrics.find(m => /Total 1099/i.test(String(m.label)));
    assert.ok(total, 'the total metric is present');
    assert.match(String(total!.value), /0\.00/);
  });

  test('journal.bulk refuses the same bad vendor per entry', async () => {
    const h = await harness();
    const { workspaceId: _workspaceId, ...entry } = journal([
      { accountId: id('rent'), amountCents: 25000, vendorId: id('nope') },
      { accountId: id('bank'), amountCents: -25000 },
    ]).transaction;
    const bad = await refusal(await h.run(OWNER, 'journal.bulk', { transactions: [entry] }));
    assert.equal(bad.status, 400, bad.message);
    assert.match(bad.message, /does not exist in these books/);
  });
});

describe('F-7 journal expense in reports', () => {
  const reportWs = 'ws-jv-report';
  function reportBooks(): { db: MemoryDb; execute: (reportId: string, params?: Record<string, unknown>) => Promise<Awaited<ReturnType<typeof executeRegisteredReport>>> } {
    const db = new MemoryDb();
    db.seed(`workspaces/${reportWs}`, {
      id: reportWs, uid: OWNER, currency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, roles: { [OWNER]: 'owner' },
    });
    for (const account of [
      { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1010' },
      { id: 'rent', name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    ]) db.seed(`chartAccounts/${reportWs}:${account.id}`, { ...account, workspaceId: reportWs, uid: OWNER });
    db.seed(`vendors/${reportWs}:v1`, { id: `${reportWs}:v1`, workspaceId: reportWs, uid: OWNER, name: 'Pipes Ltd' });
    const tx = (id: string, date: string, lines: unknown[]) => db.seed(`transactions/${reportWs}:${id}`, {
      id: `${reportWs}:${id}`, workspaceId: reportWs, uid: OWNER, date, status: 'completed', type: 'journal',
      currency: 'USD', lines, metadata: { entryClass: 'manual' },
    });
    tx('j1', '2026-03-10', [
      { accountId: 'rent', amountCents: 25000, vendorId: `${reportWs}:v1` },
      { accountId: 'bank', amountCents: -25000 },
    ]);
    tx('j2', '2026-03-11', [
      { accountId: 'rent', amountCents: 5000 },
      { accountId: 'bank', amountCents: -5000 },
    ]);
    const readScope = {
      db: db as unknown as Firestore,
      authorize: async (workspace: string) => ({ wsDoc: null, data: db.read(`workspaces/${workspace}`) ?? {} }),
    };
    return {
      db,
      execute: (reportId, params = {}) => executeRegisteredReport(readScope as never, { uid: OWNER } as never, reportWs, reportId, params),
    };
  }

  test('expenses by vendor counts a named journal expense and shows an unassigned one apart', async () => {
    const { execute } = reportBooks();
    const out = await execute('expenses-by-vendor', { startDate: '2026-01-01', endDate: '2026-12-31' });
    const row = (id: string) => out.rows.find(r => r.id === id)?.cells;
    const named = row(`vendor:${reportWs}:v1`);
    assert.ok(named, 'the named vendor has a row');
    assert.equal(named!.journalExpenseCount, 1);
    assert.equal(named!.journalExpensesCents, 25000);
    assert.equal(named!.netExpensesCents, 25000);
    const unassigned = row('vendor:unassigned');
    assert.ok(unassigned, 'the journal expense with no vendor shows as unassigned');
    assert.equal(unassigned!.journalExpenseCount, 1);
    assert.equal(unassigned!.journalExpensesCents, 5000);
    assert.equal(out.totals!.journalExpensesCents, 30000);
    assert.equal(out.totals!.netExpensesCents, 30000);
  });

  test('the 1099 total counts a journal expense only for the vendor named on its line', () => {
    const vendors = [{ id: 'v1', name: 'Pipes Ltd', is1099: true }, { id: 'v2', name: 'Brick Co', is1099: true }];
    const accounts = [
      { id: 'rent', name: 'Rent', type: 'expense' },
      { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' },
    ] as unknown as ChartAccount[];
    const journalTx = (id: string, amountCents: number, extra: Record<string, unknown> = {}): Transaction => ({
      id, workspaceId: 'w', date: '2026-03-10', status: 'completed', type: 'journal', currency: 'USD',
      lines: [
        { id: 'l1', accountId: 'rent', amountCents, ...(extra.vendorId ? { vendorId: extra.vendorId } : {}) },
        { id: 'l2', accountId: 'bank', amountCents: -amountCents },
      ],
      ...extra,
    } as unknown as Transaction);
    const transactions = [
      journalTx('named', 300000, { vendorId: 'v1' }),
      // no line vendor: even a payee and description naming the vendor is never guessed onto it
      journalTx('guessed', 400000, { payee: 'Brick Co', description: 'Paid Pipes Ltd' }),
    ];
    const ctx = buildAlgorithmContext(transactions, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD',
      { vendors, bills: [], payments: [] } as never);
    const out = COMPLIANCE_1099_ALGO.compute(ctx, { year: '2026', threshold: 600 });
    const rows = out.rows as Array<{ id: string; amount: string }>;
    assert.deepEqual(rows.map(r => r.id), ['v1']);
    const total = out.metrics.find(m => /Total 1099/i.test(String(m.label)));
    assert.ok(total, 'the total metric is present');
    assert.match(String(total!.value), /3,000\.00/);
    assert.doesNotMatch(String(total!.value), /7,000|4,000/);
  });

  test('the 1099 total requires the journal credit to be a real cash or bank account', () => {
    const vendors = [{ id: 'v1', name: 'Pipes Ltd', is1099: true }];
    const accounts = [
      { id: 'rent', name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
      { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1010' },
      { id: 'loan', name: 'Bank Loan', type: 'liability', category: 'Long Term Liabilities', code: '2500' },
    ] as unknown as ChartAccount[];
    const journalTx = (id: string, credit: string): Transaction => ({
      id, workspaceId: 'w', date: '2026-03-10', status: 'completed', type: 'journal', currency: 'USD',
      lines: [
        { id: 'l1', accountId: 'rent', amountCents: 300000, vendorId: 'v1' },
        { id: 'l2', accountId: credit, amountCents: -300000 },
      ],
    } as unknown as Transaction);
    const run = (credit: string) => {
      const ctx = buildAlgorithmContext([journalTx('t', credit)], accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD',
        { vendors, bills: [], payments: [] } as never);
      return COMPLIANCE_1099_ALGO.compute(ctx, { year: '2026', threshold: 600 }).rows as Array<{ amount: string }>;
    };
    assert.deepEqual(run('loan'), [], 'an expense against a loan moved no cash');
    assert.match(String(run('bank')[0]?.amount), /3,000\.00/, 'an expense paid from the bank counts');
  });
});

describe('F-7 journal expense vendor (PostgreSQL)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, vendorId: string, bankId: string, rentId: string;
  before(async () => {
    app = await startCompanies('journal-vendor');
    c = await app.company({ name: 'Journal Vendor PG', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.addAccount('9101', 'PG Rent', 'expense', 'Expenses');
    await c.addAccount('9102', 'PG Bank', 'asset', 'Cash');
    rentId = c.account('9101'); bankId = c.account('9102');
    await c.importRows('vendors', [{ name: 'Pipes Ltd' }]);
    vendorId = await c.idOf('vendors', 'Pipes Ltd');
  });
  after(() => app?.stop());

  test('post with vendor, refuse deleting the vendor, then reverse the entry', { timeout: 60_000 }, async () => {
    const created = await c.run('journal.create', {
      transaction: {
        workspaceId: c.id, date: '2026-03-10', description: 'Rent', currency: 'USD', status: 'completed', type: 'journal',
        lines: [{ accountId: rentId, amountCents: 1000, vendorId }, { accountId: bankId, amountCents: -1000 }],
      },
    });
    const transactionId = String(created.transaction?.id ?? created.id ?? '');
    assert.ok(transactionId, JSON.stringify(created));
    const deleted = await c.refused('contact.delete', { side: 'vendor', id: vendorId });
    assert.equal(deleted.status, 409, JSON.stringify(deleted.body));
    await c.run('journal.reverse', { id: transactionId, reversalDate: '2026-03-11', reason: 'Review' });
    const rows = await c.rows('transactions') as Array<{ metadata?: { reversesTxId?: string }; lines?: Array<{ vendorId?: string }> }>;
    const reversal = rows.find(row => row.metadata?.reversesTxId === transactionId);
    assert.ok(reversal, 'the entry reverses');
    assert.ok((reversal!.lines || []).some(line => line.vendorId === vendorId), 'the reversal copies the journal line vendor');
  });
});
