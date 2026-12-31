/**
 * Recording clear bank matches alone (docs/PLAN.md §20) on real PostgreSQL. Nearly every case here is money that must NOT be
 * recorded, or must be recorded once: two workers, a switch turned off, a line the bank changed, a closed month, a person
 * who left, a payment taken back, yen and dinar books, and two sets of books side by side.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { findBankLineMatches } from '../areas/banking/server/bankLineMatchService';
import { mayRecordAlone, recordClearMatches, recordMatchAlone } from '../server/services/matchRecordingService';
import { paymentVoidCommand } from '../server/commands/payments';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { recordMatchesOn } from '../lib/scheduledWork';
import { dayRateSource } from '../server/services/dayRateService';
import { bankLinePayCommand, bankLineSplitCommand } from '../areas/banking/commands/reconciliations';

const url = process.env.LF_TEST_DATABASE_URL;
const TABLES = ['bankLines', 'invoices', 'bills', 'customers', 'vendors', 'chartAccounts', 'banks', 'payments', 'transactions', 'notifications', 'outboxEvents', 'auditLogs'];
type Row = Record<string, unknown>;

describe('recording clear bank matches alone on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  /** What the rate service says in these tests, by currency and day; nothing is fetched. */
  let rates: Record<string, number> = {};
  const readRate = dayRateSource.read;
  before(() => { db = new Firestore({ connectionString: url, max: 6 }); dayRateSource.read = async (currency, _home, date) => rates[`${currency} ${date}`]; });
  beforeEach(() => { rates = {}; });
  after(async () => {
    dayRateSource.read = readRate;
    for (const table of TABLES) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  /** Books with a bank account, one customer and one vendor, and the switch on up to 100,000 of the smallest unit. */
  async function books(currency = 'USD', over: Row = {}) {
    const id = `alone-${randomUUID()}`; const owner = `${id}-owner`;
    made.push(id);
    const put = (table: string, name: string, row: Row) => db.doc(`${table}/${id}-${name}`).set({ id: `${id}-${name}`, workspaceId: id, ...row });
    const workspace = { uid: owner, name: 'Kestrel Bicycle Workshop', members: [owner], roles: { [owner]: 'owner' }, currency, timezone: 'UTC',
      scheduledWorkflows: { recordMatches: { enabled: true, byUid: owner, at: '2026-12-01T00:00:00.000Z', askAboveCents: 100_000, currency } }, ...over };
    await db.doc(`workspaces/${id}`).set(workspace);
    for (const [name, code, title, type, category] of [['cash', '1000', 'Operating bank', 'asset', 'Cash'], ['ar', '1200', 'Accounts Receivable', 'asset', 'Receivables'],
      ['ap', '2000', 'Accounts Payable', 'liability', 'Payables'], ['sales', '4000', 'Sales', 'revenue', 'Income'], ['cost', '6000', 'Operating Expense', 'expense', 'Expense']]) await put('chartAccounts', name, { code, name: title, type, category });
    await put('customers', 'heron', { name: 'Blue Heron Catering' });
    await put('vendors', 'orchid', { name: 'Orchid Print Shop' });
    const invoice = (name: string, cents: number, row: Row = {}) => put('invoices', name, { status: 'sent', number: `INV-${name}`, customerId: `${id}-heron`, currency, amountCents: cents, date: '2026-12-01', issueDate: '2026-12-01', dueDate: '2026-12-31', ...row });
    const bill = (name: string, cents: number, row: Row = {}) => put('bills', name, { status: 'approved', number: `B-${name}`, vendorId: `${id}-orchid`, currency, amountCents: cents, date: '2026-12-01', issueDate: '2026-12-01', dueDate: '2026-12-31', ...row });
    const line = (name: string, cents: number, row: Row = {}) => put('bankLines', name, { date: '2026-12-10', description: cents > 0 ? 'ACH BLUE HERON CATERING' : 'CARD ORCHID PRINT SHOP', status: 'pending', amountCents: cents, accountId: `${id}-cash`, source: 'plaid', ...row });
    const read = async (path: string) => (await db.doc(path).get()).data() as Row;
    const entries = async () => (await db.collection('transactions').where('workspaceId', '==', id).get()).docs.map(doc => doc.data() as Row);
    const matches = async () => (await findBankLineMatches(db, id, await read(`workspaces/${id}`))).matches;
    return { id, owner, put, invoice, bill, line, read, entries, matches, of: (table: string, name: string) => read(`${table}/${id}-${name}`) };
  }
  /** The daily job looks at every set of books in the database, and other tests put theirs there too. */
  const daily = () => recordClearMatches(db);

  for (const currency of ['USD', 'JPY', 'KWD']) test(`${currency} books: a clear receipt and a clear payment are recorded once, marked, and told`, { timeout: 60_000 }, async () => {
    const b = await books(currency);
    await b.invoice('1', 45_125); await b.bill('1', 8_001);
    await b.line('in', 45_125); await b.line('out', -8_001);
    await daily();
    const entries = await b.entries();
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      const lines = entry.lines as Array<{ amountCents: number }>;
      assert.equal(lines.reduce((sum, row) => sum + row.amountCents, 0), 0, 'the entry balances');
      const origin = entry.entryOrigin as Row;
      assert.deepEqual([origin.via, origin.switchedOnBy], ['auto_match', b.owner]);
    }
    assert.deepEqual(entries.map(entry => Math.max(...(entry.lines as Array<{ amountCents: number }>).map(row => row.amountCents))).sort((x, y) => x - y), [8_001, 45_125]);
    const line = await b.of('bankLines', 'in');
    assert.equal(line.status, 'matched');
    assert.equal((line.recordedAlone as Row).transactionId, line.matchedTransactionId);
    assert.equal((await b.of('invoices', '1')).amountPaidCents, 45_125);
    assert.equal((await b.of('bills', '1')).amountPaidCents, 8_001);
    const said = (await db.collection('notifications').where('workspaceId', '==', b.id).get()).docs.map(doc => doc.data().title);
    assert.deepEqual(said, ['2 bank payments were recorded for you']);
    const history = (await db.collection('auditLogs').where('workspaceId', '==', b.id).get()).docs.map(doc => String(doc.data().details?.description ?? doc.data().description ?? JSON.stringify(doc.data())));
    assert.equal(history.filter(text => text.includes('Recorded without asking')).length, 2);
    // the same day again, and the next day
    await daily(); await daily();
    assert.equal((await b.entries()).length, 2);
  });

  test('nothing uncertain, too large, changed by the bank or half read is recorded', { timeout: 60_000 }, async () => {
    const b = await books();
    await b.invoice('two-a', 1_000); await b.invoice('two-b', 1_000); await b.line('several', 1_000);
    await b.invoice('part', 2_000); await b.line('part', 1_999);
    await b.invoice('eur', 3_000, { currency: 'EUR' }); await b.line('eur', 3_000, { currency: 'EUR' });
    await b.invoice('unnamed', 4_000); await b.line('unnamed', 4_000, { description: 'ONLINE TRANSFER 7731' });
    await b.invoice('large', 100_001); await b.line('large', 100_001);
    await b.invoice('changed', 5_000); await b.line('changed', 5_000, { bankChange: 'modified' });
    await b.invoice('nowhere', 6_000); await b.line('nowhere', 6_000, { accountId: '' });
    await b.put('chartAccounts', 'second', { code: '1010', name: 'Second bank', type: 'asset', category: 'Cash' });
    await b.put('banks', 'second', { accountId: `${b.id}-second`, status: 'active', syncLoopStart: '' });
    await b.invoice('reading', 70_707); await b.line('reading', 70_707, { accountId: `${b.id}-second` });
    await daily();
    assert.deepEqual(await b.entries(), []);
    await b.put('banks', 'second', { accountId: `${b.id}-second`, status: 'active', syncLoopStart: null });
    await daily();
    assert.deepEqual((await b.entries()).map(entry => (entry.entryOrigin as { pays: Row }).pays), [{ kind: 'invoice', id: `${b.id}-reading` }], 'the bank finished sending: only that line');
  });

  /** An invoice of 450.00 euros at 1.10 and the same amount on the bank ten days later, in dollar books. */
  async function euroBooks(row: Row = {}, invoice: Row = {}) {
    const b = await books();
    await b.put('chartAccounts', 'fx', { code: '7900', name: 'Exchange gain or loss', type: 'expense', category: 'Rounding Differences' });
    await b.invoice('eur', 45_000, { currency: 'EUR', exchangeRate: 1.1, ...invoice }); await b.line('eur', 45_000, { currency: 'EUR', ...row });
    return b;
  }
  const legs = (entry: Row, b: { id: string }) => Object.fromEntries((entry.lines as Array<{ accountId: string; amountCents: number }>).map(row => [row.accountId.slice(b.id.length + 1), row.amountCents]));

  test('money in another currency is recorded at the rate of its day, and the difference is an exchange gain', { timeout: 60_000 }, async () => {
    rates = { 'EUR 2026-12-01': 1.1, 'EUR 2026-12-10': 1.12 };
    const b = await euroBooks();
    await daily(); await daily();
    const entries = await b.entries();
    assert.equal(entries.length, 1);
    assert.deepEqual(legs(entries[0], b), { cash: 50_400, ar: -49_500, fx: -900 }, 'dollars: 450 at 1.12 came in, 450 at 1.10 was owed');
    assert.equal((await b.of('invoices', 'eur')).amountPaidCents, 45_000, 'in euros');
    assert.equal((await b.of('bankLines', 'eur')).status, 'matched');
    const [said] = (await db.collection('notifications').where('workspaceId', '==', b.id).get()).docs.map(doc => String(doc.data().message));
    assert.match(said, /€450\.00/);
  });

  test('in another currency nothing is recorded alone without sound rates, or above the amount in the books\' currency', { timeout: 60_000 }, async () => {
    const day = { 'EUR 2026-12-01': 1.1, 'EUR 2026-12-10': 1.12 };
    const cases: Array<[string, Record<string, number>, Row, Row, string[]]> = [
      ['no rate for the day', {}, {}, {}, ['noRate']],
      ['the invoice has no rate', day, {}, { exchangeRate: null }, ['noRate']],
      ['the invoice has a rate of 1', day, {}, { exchangeRate: 1 }, ['rateApart']],
    ];
    for (const [what, known, row, invoice, reasons] of cases) {
      rates = known;
      const b = await euroBooks(row, invoice);
      assert.deepEqual((await b.matches()).map(match => match.reasons), [reasons], what);
      await daily();
      assert.deepEqual(await b.entries(), [], what);
    }
    rates = { 'EUR 2026-12-01': 1.1, 'EUR 2026-12-10': 1.12 };
    const large = await euroBooks({ amountCents: 90_000 }, { amountCents: 90_000 });
    await daily();
    assert.deepEqual(await large.entries(), [], '900 euros are 1,008 dollars, and the owner said 1,000');
    const entered = await euroBooks();
    await entered.put('transactions', 'byhand', { date: '2026-12-09', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 50_000,
      lines: [{ accountId: `${entered.id}-cash`, amountCents: 50_000 }, { accountId: `${entered.id}-sales`, amountCents: -50_000 }] });
    await daily();
    assert.equal((await entered.entries()).length, 1, 'entered by hand in dollars');
  });

  test('a rate that is not there any more when the payment is saved stops it', { timeout: 60_000 }, async () => {
    rates = { 'EUR 2026-12-01': 1.1, 'EUR 2026-12-10': 1.12 };
    const b = await euroBooks();
    const on = recordMatchesOn(await b.read(`workspaces/${b.id}`), 'USD')!;
    const [match] = await b.matches();
    assert.equal(match.verdict, 'clear');
    assert.ok('refused' in await recordMatchAlone(db, b.id, on, match as never), 'without the rates that were read');
    assert.deepEqual(await b.entries(), []);
  });

  test('a person pays from a line in another currency too; the line is never booked as the books\' own money', { timeout: 60_000 }, async () => {
    const press = (b: { id: string; owner: string }, definition: unknown, input: Row, once: string) =>
      runRegisteredCommand(syntheticReq(b.owner, `${once}:${b.id}`, input), { definition: definition as never, workspaceId: b.id, input }, { getDb: () => db });
    // the line has no currency of its own: its bank account's counts
    const b = await euroBooks({ currency: '' });
    await db.doc(`chartAccounts/${b.id}-cash`).update({ currency: 'EUR' });
    const pay = { id: `${b.id}-eur`, bankAccountId: `${b.id}-cash`, allocations: [{ documentId: `${b.id}-eur`, amountCents: 45_000 }] };
    const without = await press(b, bankLinePayCommand, pay, 'a');
    assert.ok(!without.ok && /exchange rate of EUR on 2026-12-10 is not available/.test(without.message), JSON.stringify(without));
    const split = await press(b, bankLineSplitCommand, { id: `${b.id}-eur`, bankAccountId: `${b.id}-cash`, splits: [{ accountId: `${b.id}-sales`, amountCents: 45_000 }] }, 'b');
    assert.ok(!split.ok && /exchange rate of EUR on 2026-12-10 is not available/.test(split.message), JSON.stringify(split));
    rates = { 'EUR 2026-12-10': 1.12 };
    await b.invoice('usd', 45_000);
    const mixed = await press(b, bankLinePayCommand, { ...pay, allocations: [{ documentId: `${b.id}-usd`, amountCents: 45_000 }] }, 'c');
    assert.ok(!mixed.ok && /in USD, not EUR/.test(mixed.message), JSON.stringify(mixed));
    assert.deepEqual(await b.entries(), []);
    const paid = await press(b, bankLinePayCommand, pay, 'd');
    assert.equal(paid.ok, true, JSON.stringify(paid));
    assert.deepEqual(legs((await b.entries())[0], b), { cash: 50_400, ar: -49_500, fx: -900 });
  });

  test('two workers at once record one payment', { timeout: 60_000 }, async () => {
    const b = await books();
    await b.invoice('1', 45_000); await b.line('in', 45_000);
    const on = recordMatchesOn(await b.read(`workspaces/${b.id}`), 'USD')!;
    const [match] = await b.matches();
    assert.ok(mayRecordAlone(match, on));
    const answers = await Promise.all([1, 2, 3].map(() => recordMatchAlone(db, b.id, on, match)));
    assert.equal(answers.filter(answer => 'recorded' in answer).length, 1, JSON.stringify(answers));
    assert.equal((await b.entries()).length, 1);
    assert.equal((await b.of('invoices', '1')).amountPaidCents, 45_000);
  });

  test('what changes between looking and saving stops it', { timeout: 60_000 }, async () => {
    const changes: Array<[string, (b: Awaited<ReturnType<typeof books>>) => Promise<unknown>]> = [
      ['the switch is turned off', b => db.doc(`workspaces/${b.id}`).update({ scheduledWorkflows: { recordMatches: { enabled: false } } })],
      ['the amount is lowered', b => db.doc(`workspaces/${b.id}`).update({ scheduledWorkflows: { recordMatches: { enabled: true, byUid: b.owner, at: '2026-12-01T00:00:00.000Z', askAboveCents: 100, currency: 'USD' } } })],
      ['the owner became a bookkeeper', b => db.doc(`workspaces/${b.id}`).update({ uid: 'someone-else', roles: { 'someone-else': 'owner', [b.owner]: 'bookkeeper' }, members: ['someone-else', b.owner] })],
      ['the bank withdrew the line', b => db.doc(`bankLines/${b.id}-in`).update({ bankChange: 'removed' })],
      ['the bank deleted the line', b => db.doc(`bankLines/${b.id}-in`).delete()],
      ['the bank corrected the name', b => db.doc(`bankLines/${b.id}-in`).update({ description: 'ACH SOMEBODY ELSE' })],
      ['a person paid a part', b => db.doc(`invoices/${b.id}-1`).update({ amountPaidCents: 100 })],
      ['a second invoice of that amount came in', b => b.invoice('2', 45_000)],
      ['the bank sent a second line of that amount', b => b.line('in2', 45_000)],
      ['a person entered the receipt by hand', b => b.put('transactions', 'byhand', { date: '2026-12-10', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 45_000, madeByTest: true,
        lines: [{ accountId: `${b.id}-cash`, amountCents: 45_000 }, { accountId: `${b.id}-sales`, amountCents: -45_000 }] })],
      ['the month was closed', b => db.doc(`workspaces/${b.id}`).update({ lockDate: '2026-12-31' })],
    ];
    for (const [what, change] of changes) {
      const b = await books();
      await b.invoice('1', 45_000); await b.line('in', 45_000);
      const on = recordMatchesOn(await b.read(`workspaces/${b.id}`), 'USD')!;
      const [match] = await b.matches();
      assert.equal(match.verdict, 'clear');
      await change(b);
      const answer = await recordMatchAlone(db, b.id, on, match as never);
      assert.ok('refused' in answer, what);
      assert.deepEqual((await b.entries()).filter(entry => !(entry as Record<string, unknown>).madeByTest), [], what);
    }
  });

  test('a person who is no longer an owner no longer answers for it, and a switch without an amount is off', { timeout: 60_000 }, async () => {
    const left = await books(); const half = await books();
    for (const b of [left, half]) { await b.invoice('1', 45_000); await b.line('in', 45_000); }
    await db.doc(`workspaces/${left.id}`).update({ uid: 'new-owner', roles: { 'new-owner': 'owner' }, members: ['new-owner'] });
    await db.doc(`workspaces/${half.id}`).update({ scheduledWorkflows: { recordMatches: { enabled: true, byUid: half.owner, at: '2026-12-01T00:00:00.000Z' } } });
    await daily();
    assert.deepEqual([await left.entries(), await half.entries()], [[], []]);
  });

  test('two sets of books with the same names and amounts keep to themselves', { timeout: 60_000 }, async () => {
    const [on, off] = [await books(), await books('USD', { scheduledWorkflows: {} })];
    for (const b of [on, off]) { await b.invoice('1', 45_000); await b.line('in', 45_000); }
    await daily();
    assert.equal((await on.entries()).length, 1);
    assert.equal((await on.entries())[0].workspaceId, on.id);
    assert.deepEqual(await off.entries(), []);
    assert.equal((await off.of('bankLines', 'in')).status, 'pending');
  });

  test('what a person took back is asked about, not recorded again', { timeout: 60_000 }, async () => {
    const b = await books();
    await b.invoice('1', 45_000); await b.line('in', 45_000);
    await daily();
    assert.equal((await b.entries()).length, 1);
    const { recordedAlone } = await b.of('bankLines', 'in') as { recordedAlone: { paymentId: string } };
    const input = { paymentId: recordedAlone.paymentId };
    const undone = await runRegisteredCommand(syntheticReq(b.owner, `undo:${b.id}`, input), { definition: paymentVoidCommand as never, workspaceId: b.id, input }, { getDb: () => db });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const line = await b.of('bankLines', 'in');
    assert.deepEqual([line.status, Boolean(line.recordedAlone)], ['pending', true]);
    assert.equal((await b.of('invoices', '1')).amountPaidCents, 0);
    assert.deepEqual((await b.matches()).map(match => [match.verdict, match.reasons]), [['ask', ['undone']]]);
    const before = (await b.entries()).length;
    await daily();
    assert.equal((await b.entries()).length, before);
  });

  test('a payment returned on a later day did happen: its bank line stays matched', { timeout: 60_000 }, async () => {
    const b = await books();
    await b.invoice('1', 45_000); await b.line('in', 45_000);
    await daily();
    const { recordedAlone } = await b.of('bankLines', 'in') as { recordedAlone: { paymentId: string } };
    const input = { paymentId: recordedAlone.paymentId, date: '2026-12-14', reason: 'Cheque returned' };
    const undone = await runRegisteredCommand(syntheticReq(b.owner, `undo:${b.id}`, input), { definition: paymentVoidCommand as never, workspaceId: b.id, input }, { getDb: () => db });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal((await b.of('bankLines', 'in')).status, 'matched');
  });
});
