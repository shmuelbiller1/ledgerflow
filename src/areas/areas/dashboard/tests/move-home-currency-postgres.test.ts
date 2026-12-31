/**
 * A business that moves to another home currency (#1319 ANY-8 b) on real PostgreSQL: new books with the same records and
 * the balances at the confirmed rate, unpaid invoices in their own currency, and old books that stay as they were.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { invoiceCreateCommand } from '../server/commands/documents';
import { workspaceMoveCurrencyCommand, workspaceReopenMovedCommand } from '../server/commands/moveCurrency';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { addDaysYMD } from '../lib/calendarDate';
import { todayIn } from '../server/services/postingContextLoader';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';

const url = process.env.LF_TEST_DATABASE_URL;
type Row = Record<string, unknown>;
/** Today where these books are, and days counted from it: a move is refused for a day still to come. */
const DAY = todayIn('Europe/Lisbon');
const TABLES = ['transactions', 'invoices', 'bills', 'customers', 'vendors', 'projects', 'dimensionNodes', 'chartAccounts', 'autoRules', 'inventory', 'recurring', 'auditLogs', 'outboxEvents', 'notifications', 'idempotencyKeys'];

describe('moving to another home currency on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  before(() => { db = new Firestore({ connectionString: url, max: 6 }); });
  after(async () => {
    for (const table of TABLES) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  /** Dollar books of a repair shop: $1,000 in the bank, $400 of tools, an unpaid $300 invoice of two branches and a £50 bill. */
  async function books(over: Row = {}) {
    const id = `mv-${randomUUID()}`; const owner = `${id}-owner`; const helper = `${id}-helper`;
    made.push(id);
    const put = (table: string, name: string, row: Row) => db.doc(`${table}/${id}-${name}`).set({ id: `${id}-${name}`, workspaceId: id, ...row });
    const north = { dimensions: { location: 'N1' } }; const south = { dimensions: { location: 'S1' } };
    const line = (account: string, amountCents: number, more: Row = {}) => ({ accountId: `${id}-${account}`, amountCents, ...more });
    await db.doc(`workspaces/${id}`).set({
      uid: owner, name: 'Tern Boat Repair', members: [owner, helper], roles: { [owner]: 'owner', [helper]: 'accountant' }, currency: 'USD', timezone: 'Europe/Lisbon', plan: 'pro',
      dimensions: [{ id: 'location', name: 'Location' }], defaultAccountMappings: { cash: `${id}-bank` }, ...over,
    });
    await put('chartAccounts', 'bank', { code: '1000', name: 'Checking', type: 'asset', subtype: 'Checking', category: 'Cash', balanceCents: 77 });
    await put('chartAccounts', 'ar', { code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' });
    await put('chartAccounts', 'tools', { code: '1500', name: 'Tools', type: 'asset', category: 'Fixed Assets' });
    await put('chartAccounts', 'ap', { code: '2000', name: 'Accounts Payable', type: 'liability', category: 'Payables' });
    await put('chartAccounts', 'obe', { code: '3900', name: 'Opening Balance Equity', type: 'equity' });
    await put('chartAccounts', 'sales', { code: '4000', name: 'Sales', type: 'revenue', category: 'Income' });
    await put('chartAccounts', 'parts', { code: '5000', name: 'Parts', type: 'expense' });
    await put('customers', 'one', { name: 'Blue Heron Catering', currency: 'USD', portalToken: 'secret-link', metadata: { creditLimitCents: 1000_00 } });
    await put('vendors', 'one', { name: 'Orchid Print Shop' });
    await db.doc(`dimensionNodes/${id}_location_N1`).set({ id: 'N1', workspaceId: id, dimensionId: 'location', description: 'North' });
    await put('autoRules', 'fuel', { condition: { descriptionContains: 'FUEL', minAmountCents: 500 }, action: { targetAccountId: `${id}-parts`, contactId: `${id}-one` }, isActive: true });
    await put('transactions', '1', { status: 'posted', date: '2026-11-01', description: 'Sales', currency: 'USD', exchangeRate: 1, lines: [line('bank', 1400_00, north), line('sales', -1400_00, north)] });
    await put('transactions', '2', { status: 'posted', date: '2026-11-02', description: 'Tools', currency: 'USD', exchangeRate: 1, lines: [line('tools', 400_00, north), line('bank', -400_00, north)] });
    await put('invoices', '1', { status: 'sent', number: 'INV-7', customerId: `${id}-one`, customerName: 'Blue Heron Catering', currency: 'USD', amountCents: 300_00, date: '2026-12-01', dueDate: '2026-12-31',
      items: [{ id: 'a', description: 'Hull', amountCents: 100_00, ...north }, { id: 'b', description: 'Sail', amountCents: 200_00, ...south }] });
    await put('transactions', '3', { status: 'posted', date: '2026-12-01', description: 'Invoice', currency: 'USD', exchangeRate: 1, metadata: { invoiceId: `${id}-1` }, lines: [line('ar', 300_00), line('sales', -300_00)] });
    await put('bills', '1', { status: 'pending', number: 'B-3', vendorId: `${id}-one`, vendorName: 'Orchid Print Shop', currency: 'GBP', exchangeRate: 1.3, amountCents: 50_00, date: '2026-12-02', splits: [{ accountId: `${id}-parts`, amountCents: 50_00 }] });
    await put('transactions', '4', { status: 'posted', date: '2026-12-02', description: 'Bill', currency: 'USD', exchangeRate: 1, metadata: { billId: `${id}-1` }, lines: [line('parts', 65_00), line('ap', -65_00)] });
    const run = (definition: unknown, input: Row, as = owner, workspaceId = id) => runRegisteredCommand(syntheticReq(as, randomUUID(), input), { definition: definition as never, workspaceId, input }, { getDb: () => db });
    const input: Row = { from: 'USD', to: 'EUR', date: DAY, rates: { USD: 0.9, GBP: 1.15 } };
    const move = async (more: Row = {}, as = owner) => {
      const outcome = await run(workspaceMoveCurrencyCommand, { ...input, ...more }, as);
      if (outcome.ok) made.push((outcome.data as { newWorkspaceId: string }).newWorkspaceId);
      return outcome;
    };
    const look = (more: Row = {}) => previewCommand(syntheticReq(owner, randomUUID(), input), { definition: workspaceMoveCurrencyCommand as never, workspaceId: id, input: { ...input, ...more } }, { getDb: () => db });
    return { id, owner, helper, put, run, move, look };
  }
  const rowsOf = async (table: string, workspaceId: string) => (await db.collection(table).where('workspaceId', '==', workspaceId).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }) as Row & { id: string });
  const ledger = async (workspaceId: string) => (await db.pool.query(`select a.data->>'name' as name, sum(l.base_amount_cents)::int as home from public.transaction_lines l
    join public."chartAccounts" a on a.id = l.account_id where l.workspace_id = $1 group by 1 order by 1`, [workspaceId])).rows as Array<{ name: string; home: number }>;
  const everything = async (workspaceId: string) => Promise.all(TABLES.slice(0, 9).map(table => rowsOf(table, workspaceId)));

  test('the new books start with the same records and the balances at the rate; the old ones stay as they were', async () => {
    const mine = await books(); const neighbour = await books();
    const before = await everything(mine.id);
    const shown = await mine.look();
    assert.ok(shown.ok, JSON.stringify(shown));
    assert.equal(shown.preview.counts?.documents, 2);
    // $1,000 bank + $400 tools + $300 invoice − $65 bill, then the same at 0.9 with the £50 bill at 1.15
    assert.deepEqual([shown.preview.counts?.oldNetCents, shown.preview.counts?.newNetCents], [1635_00, 1472_50]);

    const done = await mine.move();
    assert.ok(done.ok, JSON.stringify(done));
    const next = (done.data as { newWorkspaceId: string }).newWorkspaceId;
    const ws = (await db.doc(`workspaces/${next}`).get()).data() as Row;
    assert.deepEqual([ws.currency, ws.uid, ws.name, ws.timezone, ws.openingBalanceDate], ['EUR', mine.owner, 'Tern Boat Repair (EUR)', 'Europe/Lisbon', DAY]);
    assert.deepEqual([ws.plan, ws.roles, ws.members], [undefined, undefined, undefined], 'plan and people’s access do not cross');

    const accounts = await rowsOf('chartAccounts', next);
    const bank = accounts.find(account => account.name === 'Checking')!;
    assert.deepEqual([accounts.length, bank.currency, bank.balanceCents], [7, 'USD', 0], 'a dollar bank account is still one');
    assert.equal((ws.defaultAccountMappings as Row).cash, bank.id);
    const [customer] = await rowsOf('customers', next);
    assert.deepEqual([customer.name, customer.portalToken, (customer.metadata as Row).creditLimitCents], ['Blue Heron Catering', undefined, 900_00]);
    const [rule] = await rowsOf('autoRules', next);
    assert.deepEqual([(rule.action as Row).contactId === customer.id || (rule.action as Row).contactId === (await rowsOf('vendors', next))[0].id, (rule.condition as Row).minAmountCents], [true, 500]);
    assert.equal((rule.action as Row).targetAccountId, accounts.find(account => account.name === 'Parts')!.id);
    assert.equal((await db.doc(`dimensionNodes/${next}_location_N1`).get()).data()?.description, 'North');

    const [invoice] = await rowsOf('invoices', next);
    assert.deepEqual([invoice.number, invoice.currency, invoice.exchangeRate, invoice.amountCents, invoice.date, invoice.customerId], ['INV-7', 'USD', 0.9, 300_00, '2026-12-01', customer.id]);
    assert.deepEqual((invoice.items as Row[]).map(item => [item.amountCents, (item.dimensions as Row).location]), [[100_00, 'N1'], [200_00, 'S1']]);
    const [bill] = await rowsOf('bills', next);
    assert.deepEqual([bill.number, bill.currency, bill.exchangeRate, bill.amountCents], ['B-3', 'GBP', 1.15, 50_00]);

    assert.deepEqual(await ledger(next), [
      { name: 'Accounts Payable', home: -57_50 }, { name: 'Accounts Receivable', home: 270_00 }, { name: 'Checking', home: 900_00 },
      { name: 'Opening Balance Equity', home: -1472_50 }, { name: 'Tools', home: 360_00 },
    ]);
    assert.deepEqual(await everything(mine.id), before, 'nothing in the old books moved');
    assert.equal((await db.doc(`workspaces/${neighbour.id}`).get()).data()?.movedTo, undefined);
  });

  test('BUG-13: a bill dated only by the day it was issued keeps that day', async () => {
    const mine = await books();
    const { date: _date, ...bill } = (await db.doc(`bills/${mine.id}-1`).get()).data() as Row;
    await db.doc(`bills/${mine.id}-1`).set({ ...bill, issueDate: '2026-12-02' });
    const outcome = await mine.move();
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const [moved] = await rowsOf('bills', (outcome.data as { newWorkspaceId: string }).newWorkspaceId);
    assert.deepEqual([moved.date, moved.dueDate], ['2026-12-02', '2026-12-02']);
  });

  test('the old books are read only, the new ones take work, and the move can be taken back once', async () => {
    const mine = await books();
    const invoice = { invoice: { number: 'INV-8', customerId: `${mine.id}-one`, customerName: 'Blue Heron Catering', currency: 'USD', amountCents: 10_00, date: DAY, status: 'sent', items: [{ id: 'x', description: 'Rope', quantity: 1, rateCents: 10_00, amountCents: 10_00 }] } };
    const early = await mine.run(workspaceReopenMovedCommand, {});
    assert.equal(!early.ok && early.status, 409);
    const both = await Promise.all([mine.move(), mine.move()]);
    assert.equal(both.filter(outcome => outcome.ok).length, 1, 'two pages make one move');
    const done = both.find(outcome => outcome.ok)!;
    const next = done.ok ? (done.data as { newWorkspaceId: string }).newWorkspaceId : '';

    const refused = await mine.run(invoiceCreateCommand, invoice);
    assert.deepEqual(!refused.ok && [refused.status, refused.code], [409, 'BOOKS_MOVED']);
    const again = await mine.run(workspaceReopenMovedCommand, {});
    assert.match(String(!again.ok && again.message), /Delete the new books/);
    await db.doc(`workspaces/${next}`).update({ status: 'pending_deletion' });
    const back = await mine.run(workspaceReopenMovedCommand, {});
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal((await db.doc(`workspaces/${mine.id}`).get()).data()?.movedTo, undefined);
  });

  test('refused with the reason, and nothing is opened', async () => {
    const mine = await books();
    const missing = await mine.move({ rates: { USD: 0.9 } });
    assert.deepEqual(!missing.ok && [missing.status, (missing.details as Row).blockers, (missing.details as Row).missingRates], [409, ['rate'], ['GBP']]);
    const early = await mine.move({ date: '2026-12-01' });
    assert.deepEqual(!early.ok && (early.details as Row).blockers, ['laterEntries']);
    const ahead = await mine.move({ date: addDaysYMD(DAY, 2) });
    assert.deepEqual(!ahead.ok && (ahead.details as Row).blockers, ['future'], 'the old books must not close before the new ones start');
    const helper = await mine.move({}, mine.helper);
    assert.equal(!helper.ok && helper.status, 403);
    for (const bad of [{ to: 'XXX' }, { date: '2027-02-30' }, { rates: { USD: 0 } }]) { const outcome = await mine.move(bad); assert.equal(!outcome.ok && outcome.status, 400, JSON.stringify(bad)); }
    await mine.put('transactions', 'scan', { status: 'posted', date: '2026-12-03', description: 'Paid with a scan', currency: 'USD', exchangeRate: 1, fileUrl: 'scan.pdf', lines: [{ accountId: `${mine.id}-bank`, amountCents: -10_00 }, { accountId: `${mine.id}-ar`, amountCents: 10_00 }] });
    const scan = await mine.look();
    assert.deepEqual(!scan.ok && (scan.details as Row).blockers, ['receivables'], 'an entry with a paper on it counts too');
    await mine.put('invoices', 'later', { status: 'draft', number: 'INV-9', customerId: `${mine.id}-one`, currency: 'USD', amountCents: 5_00, date: '2026-12-04', items: [] });
    await mine.put('transactions', 'scan', { status: 'void', date: '2026-12-03', description: 'Paid with a scan', currency: 'USD', lines: [] });
    const drafts = await mine.look();
    assert.equal(drafts.ok && (drafts.preview.counts as Row).draftDocuments, 1, 'a draft stays behind, and the person is told');
    await mine.put('inventory', 'rope', { name: 'Rope', quantityAtHand: 4 });
    const stock = await mine.look();
    assert.deepEqual(!stock.ok && (stock.details as Row).blockers, ['stock']);
    assert.equal((await db.collection('workspaces').where('uid', '==', mine.owner).get()).docs.length, 1);
  });
});
