/**
 * Correcting a home currency that was picked wrong (#1319 ANY-8 a) on real PostgreSQL: every number stays, every name
 * changes, the ledger still balances, a neighbour's books are untouched, and books that show the old currency was right
 * are refused with nothing changed.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { workspaceCorrectCurrencyCommand } from '../server/commands/correctCurrency';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';

const url = process.env.LF_TEST_DATABASE_URL;
type Row = Record<string, unknown>;
const TABLES = ['transactions', 'invoices', 'customers', 'dimensionNodes', 'chartAccounts', 'payments', 'bankLines', 'payRuns', 'taxReturns', 'documents', 'auditLogs', 'outboxEvents', 'notifications'];

describe('correcting a home currency on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  before(() => { db = new Firestore({ connectionString: url, max: 6 }); });
  after(async () => {
    for (const table of TABLES) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  /** Books opened in dollars by mistake, with an invoice, its entry, a customer and a label value. */
  async function books(over: Row = {}) {
    const id = `fix-${randomUUID()}`; const owner = `${id}-owner`; const helper = `${id}-helper`;
    made.push(id);
    const put = (table: string, name: string, row: Row) => db.doc(`${table}/${id}-${name}`).set({ id: `${id}-${name}`, workspaceId: id, ...row });
    await db.doc(`workspaces/${id}`).set({ uid: owner, name: 'Tern Boat Repair', members: [owner, helper], roles: { [owner]: 'owner', [helper]: 'accountant' }, currency: 'USD', ...over });
    await put('chartAccounts', 'ar', { code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' });
    await put('chartAccounts', 'sales', { code: '4000', name: 'Sales', type: 'revenue', category: 'Income' });
    await put('customers', 'one', { name: 'Blue Heron Catering', currency: 'USD' });
    await put('customers', 'two', { name: 'Orchid Print Shop', currency: 'GBP' });
    await put('dimensionNodes', 'north', { dimensionId: 'location', description: 'North', defaultCurrency: 'USD' });
    await put('invoices', '1', { status: 'sent', number: 'INV-1', customerId: `${id}-one`, currency: 'USD', amountCents: 45_125, date: '2026-12-01', issueDate: '2026-12-01', dueDate: '2026-12-31' });
    await put('transactions', '1', { status: 'posted', type: 'invoice', date: '2026-12-01', description: 'Invoice 1', currency: 'USD', exchangeRate: 1,
      lines: [{ accountId: `${id}-ar`, amountCents: 45_125, currency: 'USD' }, { accountId: `${id}-sales`, amountCents: -45_125, currency: 'USD' }] });
    // an entry that never said its currency is in the books' own
    await put('transactions', '2', { status: 'posted', type: 'journal', date: '2026-12-02', description: 'Second', lines: [{ accountId: `${id}-ar`, amountCents: 300 }, { accountId: `${id}-sales`, amountCents: -300 }] });
    const read = async (table: string, name: string) => (await db.doc(`${table}/${id}-${name}`).get()).data() as Row;
    const home = async () => ((await db.doc(`workspaces/${id}`).get()).data() as Row).currency;
    const invocation = (input: Row) => ({ definition: workspaceCorrectCurrencyCommand as never, workspaceId: id, input });
    const correct = (input: Row = { from: 'USD', to: 'EUR' }, as = owner) => runRegisteredCommand(syntheticReq(as, randomUUID(), input), invocation(input), { getDb: () => db });
    const look = (input: Row = { from: 'USD', to: 'EUR' }) => previewCommand(syntheticReq(owner, randomUUID(), input), invocation(input), { getDb: () => db });
    const sums = async () => (await db.pool.query('select account_id, amount_cents::text, base_amount_cents::text from public.transaction_lines where workspace_id = $1 order by transaction_id, line_idx', [id])).rows;
    return { id, owner, helper, put, read, home, correct, look, sums };
  }

  test('every name changes, no number does, and it can be turned back', async () => {
    const mine = await books(); const neighbour = await books();
    const before = await mine.sums();
    const shown = await mine.look();
    assert.ok(shown.ok, JSON.stringify(shown));
    assert.deepEqual(shown.preview.counts, { records: 4, sentInvoices: 1, matching: 0 });
    assert.equal(await mine.home(), 'USD', 'looking changes nothing');

    const done = await mine.correct();
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(await mine.home(), 'EUR');
    const invoice = await mine.read('invoices', '1');
    assert.deepEqual([invoice.currency, invoice.amountCents, invoice.status], ['EUR', 45_125, 'sent']);
    const entry = await mine.read('transactions', '1');
    assert.equal(entry.currency, 'EUR');
    assert.deepEqual((entry.lines as Row[]).map(line => [line.amountCents, line.currency]), [[45_125, 'EUR'], [-45_125, 'EUR']]);
    assert.equal((await mine.read('customers', 'one')).currency, 'EUR');
    assert.equal((await mine.read('customers', 'two')).currency, 'GBP', 'a customer who is billed in pounds still is');
    assert.equal((await mine.read('dimensionNodes', 'north')).defaultCurrency, 'EUR');
    assert.deepEqual(await mine.sums(), before);

    assert.equal(await neighbour.home(), 'USD');
    assert.equal((await neighbour.read('invoices', '1')).currency, 'USD');
    const history = await db.collection('auditLogs').where('workspaceId', '==', mine.id).get();
    assert.ok(history.docs.some(doc => JSON.stringify(doc.data()).includes('Home currency corrected from USD to EUR')));

    const back = await mine.correct({ from: 'EUR', to: 'USD' });
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal((await mine.read('invoices', '1')).currency, 'USD');
  });

  const refused: Array<[string, string[], (b: Awaited<ReturnType<typeof books>>) => Promise<unknown>]> = [
    ['an invoice in another currency', ['rate', 'otherCurrency'], b => b.put('invoices', 'gbp', { status: 'sent', currency: 'GBP', exchangeRate: 1.3, amountCents: 100, date: '2026-12-03' })],
    ['a rate on something in the new currency', ['rate'], b => b.put('invoices', 'eur', { status: 'sent', currency: 'EUR', exchangeRate: 1.1, amountCents: 100, date: '2026-12-03' })],
    ['a bank that reports dollars', ['bank'], b => b.put('bankLines', 'x', { source: 'plaid', currency: 'USD', amountCents: 100, date: '2026-12-03', status: 'pending', description: 'Card' })],
    ['an online payment', ['online'], b => b.put('payments', 'x', { currency: 'USD', amountCents: 100, date: '2026-12-03', metadata: { stripeSessionId: 'cs_test_1' } })],
    ['a pay run', ['payroll'], b => b.put('payRuns', 'x', { status: 'draft' })],
    ['a saved tax return', ['taxReturn'], b => b.put('taxReturns', 'x', { status: 'filed' })],
  ];
  for (const [what, blockers, add] of refused) test(`refused with ${what}, and nothing changes`, async () => {
    const b = await books();
    await add(b);
    for (const outcome of [await b.look(), await b.correct()]) {
      assert.ok(!outcome.ok);
      assert.equal(outcome.status, 409);
      assert.deepEqual((outcome.details as { blockers: string[] }).blockers.sort(), blockers.sort());
    }
    assert.equal(await b.home(), 'USD');
    assert.equal((await b.read('invoices', '1')).currency, 'USD');
  });

  test('refused with a closed month, and between currencies with other decimals', async () => {
    const closed = await books({ lockDate: '2026-11-30' });
    const first = await closed.correct();
    assert.deepEqual(!first.ok && (first.details as Row).blockers, ['closed']);
    const open = await books();
    const second = await open.correct({ from: 'USD', to: 'JPY' });
    assert.deepEqual(!second.ok && (second.details as Row).blockers, ['decimals']);
    assert.equal(await open.home(), 'USD');
  });

  test('only an owner, only from the currency the books have, and only once from two pages', async () => {
    const b = await books();
    const helper = await b.correct(undefined, b.helper);
    assert.equal(!helper.ok && helper.status, 403);
    const stale = await b.correct({ from: 'GBP', to: 'EUR' });
    assert.equal(!stale.ok && stale.status, 409);
    const unknown = await b.correct({ from: 'USD', to: 'XXX' });
    assert.equal(!unknown.ok && unknown.status, 400);
    const both = await Promise.all([b.correct({ from: 'USD', to: 'EUR' }), b.correct({ from: 'USD', to: 'GBP' })]);
    assert.equal(both.filter(outcome => outcome.ok).length, 1);
    const home = await b.home();
    assert.equal((await b.read('invoices', '1')).currency, home, 'the invoice and the books agree');
  });
});
