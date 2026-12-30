/**
 * F-19: the real year-end close. It posts one balanced closing entry dated the last day of the
 * year (one per company, or once for the whole books), moves every income and expense balance to
 * Retained Earnings, refuses named blockers, lets an owner reopen it with a reversal and reason,
 * and splits Retained Earnings brought forward from Profit for the year on the balance sheet.
 *
 * Planted fictional books: Harbor Books (USD), one calendar year 2025.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { commandHarness, type CommandHarness, type MemoryDb } from './helpers/commandTestUtils';
import { periodYearEndCloseCommand, periodYearEndReopenCommand } from '../server/commands/periods';
import { computeBalanceSheet, computeProfitAndLoss, computeTrialBalance } from '../server/reports/computeReports';
import { buildHealthCheckReport } from '../lib/ledgerHealthCheck';
import { buildCloseChecklist } from '../lib/closeChecklist';
import type { ChartAccount, Transaction } from '../types';

const WS = 'ws_harbor_books';
const OWNER = 'owner-1';
const ACCOUNTANT = 'acc-1';

const account = (id: string, code: string, name: string, type: ChartAccount['type'], extra: Partial<ChartAccount> = {}): ChartAccount => ({
  id: `${WS}_${id}`, uid: OWNER, workspaceId: WS, code, name, type, balanceCents: 0, ...extra,
});

const cash = account('cash', '1000', 'Cash', 'asset');
const sales = account('sales', '4000', 'Sales', 'income');
const rent = account('rent', '6000', 'Rent', 'expense');
const retained = account('retained', '3100', 'Retained Earnings', 'equity', { subtype: 'retained_earnings' } as Partial<ChartAccount>);

const sale: Transaction = {
  id: `${WS}_sale`, uid: OWNER, workspaceId: WS, date: '2025-03-01', description: 'Spring sales', totalAmountCents: 100000,
  currency: 'USD', status: 'completed', type: 'actual', createdAt: '2025-03-01T10:00:00.000Z',
  lines: [
    { accountId: cash.id, accountName: 'Cash', amountCents: 100000 },
    { accountId: sales.id, accountName: 'Sales', amountCents: -100000 },
  ],
};
const rentBill: Transaction = {
  id: `${WS}_rent`, uid: OWNER, workspaceId: WS, date: '2025-04-01', description: 'Shop rent', totalAmountCents: 30000,
  currency: 'USD', status: 'completed', type: 'actual', createdAt: '2025-04-01T10:00:00.000Z',
  lines: [
    { accountId: rent.id, accountName: 'Rent', amountCents: 30000 },
    { accountId: cash.id, accountName: 'Cash', amountCents: -30000 },
  ],
};

interface SeedOptions {
  accounts?: ChartAccount[];
  transactions?: Transaction[];
  workspace?: Record<string, unknown>;
  extra?: (db: MemoryDb) => void;
}

function seedBooks(db: MemoryDb, options: SeedOptions = {}) {
  const { accounts = [cash, sales, rent, retained], transactions = [sale, rentBill], workspace = {}, extra } = options;
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Harbor Books', currency: 'USD', members: [OWNER, ACCOUNTANT],
    roles: { [ACCOUNTANT]: 'accountant' },
    lockDate: '2025-12-31',
    defaultAccountMappings: { 'retained earnings': retained.id },
    ...workspace,
  });
  for (const a of accounts) db.seed(`chartAccounts/${a.id}`, { ...a });
  for (const tx of transactions) db.seed(`transactions/${tx.id}`, { ...tx });
  extra?.(db);
}

async function withBooks(options: SeedOptions, run: (harness: CommandHarness) => Promise<void>) {
  const harness = await commandHarness({
    commands: [periodYearEndCloseCommand, periodYearEndReopenCommand],
    workspaceId: WS,
    seed: db => seedBooks(db, options),
  });
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}

async function call(harness: CommandHarness, uid: string, name: string, input: Record<string, unknown>) {
  const response = await harness.run(uid, name, input);
  const body = await response.json() as Record<string, unknown>;
  return {
    status: response.status,
    body,
    data: (body.data ?? body) as Record<string, unknown>,
    message: String(body.message || body.error || ''),
  };
}

function books(harness: CommandHarness, extra: Transaction[] = []) {
  const stored = harness.db.entries('transactions').map(row => ({ ...(row.data as unknown as Transaction), id: row.id }));
  return [...stored, ...extra];
}

const closingEntries = (harness: CommandHarness) => books(harness).filter(tx => tx.metadata?.yearEndClose === true);
const lineOf = (tx: Transaction, accountId: string) => tx.lines.find(line => line.accountId === accountId);

describe('F-19 year-end close: closes the year into Retained Earnings', () => {
  test('posts one plainly named closing entry dated 2025-12-31 with a line per income/expense account and Retained Earnings; balances become zero', async () => {
    await withBooks({}, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const entries = closingEntries(harness);
      assert.equal(entries.length, 1, 'one closing entry');
      const entry = entries[0];
      assert.equal(entry.date, '2025-12-31');
      assert.equal(entry.description, 'Year-end close 2025');
      assert.equal(lineOf(entry, sales.id)?.amountCents, 100000, 'income balance closed by a debit');
      assert.equal(lineOf(entry, rent.id)?.amountCents, -30000, 'expense balance closed by a credit');
      assert.equal(lineOf(entry, retained.id)?.amountCents, -70000, 'Retained Earnings carries the 700.00 profit');
      assert.equal(entry.lines.length, 3, 'one line per closed income/expense account plus Retained Earnings');
      assert.equal(entry.lines.reduce((sum, line) => sum + line.amountCents, 0), 0, 'entry balances');

      const all = books(harness);
      const bs = computeBalanceSheet([cash, sales, rent, retained], all, '2025-12-31', undefined, 'USD');
      assert.equal(bs.retainedEarningsBroughtForward, 70000);
      assert.equal(bs.profitForTheYear, 0);
      assert.equal(bs.netIncome, 0);
      assert.equal(bs.isBalanced, true);
      assert.equal(bs.totalAssets, 70000);
      const tb = computeTrialBalance([cash, sales, rent, retained], all, '2025-12-31', undefined, 'USD');
      assert.equal(tb.accounts.find(a => a.id === sales.id)?.netSigned, 0);
      assert.equal(tb.accounts.find(a => a.id === rent.id)?.netSigned, 0);
      assert.equal(tb.accounts.find(a => a.id === retained.id)?.netSigned, 70000);
      assert.equal(computeProfitAndLoss([cash, sales, rent, retained], all, '2025-01-01', '2025-12-31', 'USD').netIncome, 0);

      const audit = harness.db.entries('auditLogs').map(row => row.data).find(row => row.action === 'FISCAL_YEAR_CLOSED');
      assert.ok(audit, 'audit trail records the close');
      assert.equal((audit?.details as { entryId?: string; netIncomeCents?: number })?.entryId, entry.id);
      assert.equal((audit?.details as { netIncomeCents?: number })?.netIncomeCents, 70000);
      const record = harness.db.entries('periodClosings').map(row => row.data).find(row => row.kind === 'yearEndClose');
      assert.equal(record?.status, 'closed');
      assert.equal((record?.entryId as string), entry.id);
    });
  });

  test('next year income and expense start at zero in the trial balance and balance sheet', async () => {
    await withBooks({}, async harness => {
      assert.equal((await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' })).status, 200);
      const all = books(harness);
      const tb = computeTrialBalance([cash, sales, rent, retained], all, '2026-01-01', undefined, 'USD');
      assert.equal(tb.accounts.find(a => a.id === sales.id)?.netSigned, 0);
      assert.equal(tb.accounts.find(a => a.id === rent.id)?.netSigned, 0);
      const bs = computeBalanceSheet([cash, sales, rent, retained], all, '2026-01-01', undefined, 'USD');
      assert.equal(bs.profitForTheYear, 0);
      assert.equal(bs.retainedEarningsBroughtForward, 70000);
      assert.equal(bs.totalEquity, 70000, 'Retained Earnings holds the closed profit');
      assert.equal(bs.isBalanced, true);
    });
  });

  test('balance sheet split shows Retained earnings brought forward and Profit for the year separately after a later year', async () => {
    await withBooks({}, async harness => {
      assert.equal((await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' })).status, 200);
      const laterSale: Transaction = {
        id: `${WS}_sale2026`, uid: OWNER, workspaceId: WS, date: '2026-02-01', description: '2026 sales', totalAmountCents: 20000,
        currency: 'USD', status: 'completed', type: 'actual', createdAt: '2026-02-01T10:00:00.000Z',
        lines: [{ accountId: cash.id, accountName: 'Cash', amountCents: 20000 }, { accountId: sales.id, accountName: 'Sales', amountCents: -20000 }],
      };
      const laterRent: Transaction = {
        id: `${WS}_rent2026`, uid: OWNER, workspaceId: WS, date: '2026-03-01', description: '2026 rent', totalAmountCents: 5000,
        currency: 'USD', status: 'completed', type: 'actual', createdAt: '2026-03-01T10:00:00.000Z',
        lines: [{ accountId: rent.id, accountName: 'Rent', amountCents: 5000 }, { accountId: cash.id, accountName: 'Cash', amountCents: -5000 }],
      };
      const bs = computeBalanceSheet([cash, sales, rent, retained], [...books(harness), laterSale, laterRent], '2026-03-31', undefined, 'USD');
      assert.equal(bs.retainedEarningsBroughtForward, 70000, 'profit brought forward from the closed year');
      assert.equal(bs.profitForTheYear, 15000, 'only the current year profit is profit for the year');
      assert.equal(bs.netIncome, 15000, 'existing callers still see the unclosed profit');
      assert.equal(bs.totalEquity, 70000, 'Retained Earnings account holds the brought-forward profit');
      assert.equal(bs.totalAssets, 85000);
      assert.equal(bs.isBalanced, true);
      const health = buildHealthCheckReport([...books(harness), laterSale, laterRent], [], 'USD', { today: '2026-12-30' });
      assert.equal(health.results.find(r => r.id === 'year-end-close')?.status, 'pass');
      const checklist = buildCloseChecklist({
        month: '2025-12', baseCurrency: 'USD', transactions: books(harness), bankLines: [], invoices: [], bills: [],
        yearEndClose: { yearEnd: '2025-12-31', closed: true },
      });
      assert.equal(checklist.find(i => i.id === 'year-end')?.status, 'done');
    });
  });

  test('closing the whole books posts one closing entry per company, each with only its own balances', async () => {
    const axis = { id: 'world', name: 'Company', isWorld: true };
    const n1Sale: Transaction = {
      id: `${WS}_n1`, uid: OWNER, workspaceId: WS, date: '2025-05-01', description: 'Northwind sale', totalAmountCents: 50000,
      currency: 'USD', status: 'completed', type: 'actual', createdAt: '2025-05-01T10:00:00.000Z',
      dimensions: { world: 'Northwind' },
      lines: [
        { accountId: cash.id, amountCents: 50000, dimensions: { world: 'Northwind' } },
        { accountId: sales.id, amountCents: -50000, dimensions: { world: 'Northwind' } },
      ],
    };
    const s1Sale: Transaction = {
      id: `${WS}_s1`, uid: OWNER, workspaceId: WS, date: '2025-06-01', description: 'Southwind sale', totalAmountCents: 20000,
      currency: 'USD', status: 'completed', type: 'actual', createdAt: '2025-06-01T10:00:00.000Z',
      dimensions: { world: 'Southwind' },
      lines: [
        { accountId: cash.id, amountCents: 20000, dimensions: { world: 'Southwind' } },
        { accountId: sales.id, amountCents: -20000, dimensions: { world: 'Southwind' } },
      ],
    };
    await withBooks({
      transactions: [n1Sale, s1Sale],
      workspace: { dimensions: [axis], defaultAccountMappings: { 'retained earnings': retained.id } },
    }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((result.data.entries as Transaction[]).length, 2, 'one closing entry per company');
      const entries = closingEntries(harness);
      assert.deepEqual(entries.map(e => e.metadata?.company).sort(), ['Northwind', 'Southwind']);
      const north = entries.find(e => e.metadata?.company === 'Northwind')!;
      const south = entries.find(e => e.metadata?.company === 'Southwind')!;
      assert.equal(lineOf(north, sales.id)?.amountCents, 50000);
      assert.equal(lineOf(north, retained.id)?.amountCents, -50000);
      assert.equal(lineOf(south, sales.id)?.amountCents, 20000);
      assert.equal(lineOf(south, retained.id)?.amountCents, -20000);
      assert.ok(north.lines.every(l => l.dimensions?.world === 'Northwind'));
      assert.ok(south.lines.every(l => l.dimensions?.world === 'Southwind'));
      const records = harness.db.entries('periodClosings').map(row => row.data).filter(row => row.kind === 'yearEndClose');
      assert.equal(records.length, 2);
      assert.deepEqual(records.map(r => r.company).sort(), ['Northwind', 'Southwind']);
      // a second close of only one company is refused as already closed
      const again = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31', company: 'Northwind' });
      assert.equal(again.status, 409);
      assert.match(again.message, /already closed/);
    });
  });
});

describe('F-19 year-end close: refusals name the blocker and post nothing', () => {
  const noClosingEntry = (harness: CommandHarness) => assert.equal(closingEntries(harness).length, 0);

  test('a period in the year that is not closed is named', async () => {
    await withBooks({ workspace: { lockDate: '2025-11-30' } }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 409);
      assert.match(result.message, /2025-12/);
      assert.match(result.message, /not closed/);
      noClosingEntry(harness);
    });
  });

  test('an entry posted in a closed period of the year is named', async () => {
    await withBooks({
      extra: db => {
        db.seed(`periods/${WS}_2025-12`, { workspaceId: WS, periodId: '2025-12', status: 'closed', closeMode: 'hard', closedAt: '2026-01-05T00:00:00.000Z', endDate: '2025-12-31' });
        db.seed(`transactions/${WS}_late`, {
          ...rentBill, id: `${WS}_late`, date: '2025-12-15', description: 'Late rent', createdAt: '2026-01-10T00:00:00.000Z',
        });
      },
    }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 409);
      assert.match(result.message, /posted in a closed period/);
      assert.match(result.message, new RegExp(`${WS}_late`));
      noClosingEntry(harness);
    });
  });

  test('a draft waiting for review in the year is named', async () => {
    await withBooks({
      extra: db => db.seed(`transactions/${WS}_draft`, {
        ...rentBill, id: `${WS}_draft`, date: '2025-06-15', description: 'Draft supplier bill', status: 'draft', createdAt: '2025-06-15T10:00:00.000Z',
      }),
    }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 409);
      assert.match(result.message, /draft/i);
      assert.match(result.message, /waiting for review/);
      assert.match(result.message, /Draft supplier bill/);
      noClosingEntry(harness);
    });
  });

  test('an unbalanced company is named', async () => {
    const unbalanced: Transaction = {
      id: `${WS}_unbalanced`, uid: OWNER, workspaceId: WS, date: '2025-07-01', description: 'Wrong lines', totalAmountCents: 100000,
      currency: 'USD', status: 'completed', type: 'actual', createdAt: '2025-07-01T10:00:00.000Z',
      dimensions: { world: 'Harbor North' },
      lines: [
        { accountId: cash.id, amountCents: 100000, dimensions: { world: 'Harbor North' } },
        { accountId: sales.id, amountCents: -90000, dimensions: { world: 'Harbor North' } },
      ],
    };
    await withBooks({
      transactions: [unbalanced],
      workspace: { dimensions: [{ id: 'world', name: 'Company', isWorld: true }] },
    }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 409);
      assert.match(result.message, /Harbor North is unbalanced/);
      assert.match(result.message, /debits and credits differ by/);
      noClosingEntry(harness);
    });
  });

  test('no Retained Earnings account refuses and never creates one', async () => {
    const noRetained = [cash, sales, rent];
    await withBooks({
      accounts: noRetained,
      workspace: { defaultAccountMappings: {} },
    }, async harness => {
      const result = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(result.status, 409);
      assert.match(result.message, /Retained Earnings/);
      assert.match(result.message, /Pick a Retained Earnings account/);
      noClosingEntry(harness);
      assert.equal(harness.db.entries('chartAccounts').length, noRetained.length, 'no account was created');
    });
  });

  test('a second close of the same year is refused and says when it was closed', async () => {
    await withBooks({}, async harness => {
      assert.equal((await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' })).status, 200);
      const again = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(again.status, 409);
      assert.match(again.message, /already closed on \d{4}-\d{2}-\d{2}/);
      assert.match(again.message, /Reopen it first/);
      assert.equal(closingEntries(harness).length, 1, 'no second closing entry was posted');
    });
  });
});

describe('F-19 year-end reopen: owner reverses the entry with a reason', () => {
  test('an owner reopens the year: the closing entry is reversed, the audit trail keeps the reason, and the books read open again', async () => {
    await withBooks({}, async harness => {
      const closed = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(closed.status, 200, JSON.stringify(closed.body));
      const closingEntry = closingEntries(harness)[0];
      const original = {
        ...closingEntry,
        metadata: { ...closingEntry.metadata, yearEndClose: true },
      } satisfies Transaction;
      // another role cannot reopen
      const refused = await call(harness, ACCOUNTANT, 'period.yearendreopen', { closingDate: '2025-12-31', reason: 'Correct a late supplier bill' });
      assert.equal(refused.status, 403);
      assert.match(refused.message, /owner|administrator/i);

      const reopened = await call(harness, OWNER, 'period.yearendreopen', {
        closingDate: '2025-12-31', reason: 'Correct a late supplier bill',
      });
      assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
      assert.match(String(reopened.data.message), /reopened/);
      assert.match(String(reopened.data.message), /reversed/);
      const all = books(harness);
      const reversal = all.find(tx => tx.metadata?.yearEndCloseReversal === true)!;
      assert.ok(reversal, 'reversal entry exists');
      assert.equal(reversal.type, 'reversal');
      assert.equal(reversal.date, '2025-12-31');
      assert.equal(reversal.metadata?.reversesTxId, closingEntry.id);
      assert.equal(reversal.metadata?.reason, 'Correct a late supplier bill');
      assert.equal(lineOf(reversal, sales.id)?.amountCents, -100000, 'reversal takes back the income closing line');
      assert.equal(lineOf(reversal, rent.id)?.amountCents, 30000, 'reversal takes back the expense closing line');
      assert.equal(lineOf(reversal, retained.id)?.amountCents, 70000, 'reversal takes back the Retained Earnings line');
      assert.equal(reversal.lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
      assert.ok(all.some(tx => tx.id === closingEntry.id), 'the original closing entry stays for the audit trail');

      const record = harness.db.entries('periodClosings').map(row => row.data).find(row => row.kind === 'yearEndClose')!;
      assert.equal(record.status, 'reopened');
      assert.equal(record.reversalEntryId, reversal.id);
      assert.equal(record.reopenReason, 'Correct a late supplier bill');
      const audit = harness.db.entries('auditLogs').map(row => row.data).find(row => row.action === 'FISCAL_YEAR_REOPENED');
      assert.ok(audit, 'audit trail records the reopen');
      const auditText = String((audit?.details as { description?: string })?.description || '');
      assert.match(auditText, /Correct a late supplier bill/);
      assert.match(auditText, /period locks are unchanged/);
      assert.equal((audit?.details as { reversalEntryId?: string })?.reversalEntryId, reversal.id);

      const bsAfter = computeBalanceSheet([cash, sales, rent, retained], all, '2025-12-31', undefined, 'USD');
      assert.equal(bsAfter.retainedEarningsBroughtForward, 0, 'Retained Earnings no longer carries the reversed profit');
      assert.equal(bsAfter.profitForTheYear, 70000, 'income and expense carry the year again');
      assert.equal(bsAfter.isBalanced, true);

      // the year can now be closed again; the posted-lines test covers the first close
      const again = await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(closingEntries(harness).length, 2, 'a new closing entry after reopening');
      assert.equal(original.id, closingEntry.id);
    });
  });

  test('reopen requires a reason and says when the year is not closed', async () => {
    await withBooks({}, async harness => {
      const notClosed = await call(harness, OWNER, 'period.yearendreopen', { closingDate: '2025-12-31', reason: 'Correct a late supplier bill' });
      assert.equal(notClosed.status, 409);
      assert.match(notClosed.message, /not closed/);
      assert.equal((await call(harness, OWNER, 'period.yearendclose', { closingDate: '2025-12-31' })).status, 200);
      const short = await call(harness, OWNER, 'period.yearendreopen', { closingDate: '2025-12-31', reason: 'x' });
      assert.equal(short.status, 400);
      assert.match(short.message, /at least 5 characters/);
    });
  });
});
