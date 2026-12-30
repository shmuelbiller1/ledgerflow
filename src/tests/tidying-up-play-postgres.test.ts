/**
 * Tidying up played in a random order against the real program: customers, suppliers and accounts entered twice are merged,
 * branches get another name, entries move to another account, between invoices, bills, payments, credits, corrections and
 * statements, in euro, yen and dinar books. Nothing here knows what a figure should be. It knows what tidying up is:
 *   a merge or a new name moves no money: every report says afterwards what it said before, the two copies' figures added up;
 *   an entry moved to another account moves its own amount there and nothing else;
 *   what is merged away is named nowhere any more, in any table, and what was refused has changed nothing;
 *   the reports agree with each other and the nightly check finds nothing serious, and the work goes on.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 repeats that play, LF_PLAY_STORY=1 tells one that passes.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { entriesToAgree } from '../areas/banking/domain/bankAgreement';
import type { Transaction } from '../types';
import { dice, playsOf } from './helpers/dice';
import { reportsAgree } from './helpers/reportsAgree';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const SEEDS = playsOf([1, 2, 3]);
const STEPS = Number(process.env.LF_PLAY_STEPS) || 35;
const [FROM, END] = ['2026-03-01', '2026-11-30'];
const BRANCHES = ['NORTH', 'SOUTH'];
type Side = 'customer' | 'vendor';
const tableOf = (side: Side) => (side === 'customer' ? 'customers' : 'vendors');
/** What was done and said stays as it was; the note of a merge says what was merged. */
const HISTORY = new Set(['auditLogs', 'idempotencyKeys', 'outboxEvents', 'webhookDeliveries', 'notifications', 'backgroundJobs', 'jobRuns']);

type Sums = Record<string, number>;
const kept = (sums: Sums): Sums => Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => (a < b ? -1 : 1)));

describe('books tidied up in a random order say the same', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('tidying-play'); });
  after(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const currency = ['EUR', 'JPY', 'KWD'][seed % 3], foreign = { currency: 'USD', exchangeRate: ({ EUR: 0.9137, JPY: 151.37, KWD: 0.3074 } as Row)[currency] as number };
    const c: Company = await app.company({ name: `Heron & Slate ${seed}`, kinds: ['multi_brand_ecommerce'], currency, timezone: 'Europe/Dublin', labels: { location: { values: BRANCHES } } });
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    await c.importRows('items', [{ name: 'Tile', sku: 'TIL' }]);
    const item = (await c.rows('inventory'))[0], RECEIVABLE = c.account(c.codeOf('Receivables'));

    const steps: string[] = [], counts: Sums = {};
    const story = () => `seed ${seed} (${currency}):\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const today = () => new Date(Date.UTC(2026, 2, day)).toISOString().slice(0, 10);
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input), ok = answer.status < 300, key = `${what.split(' ')[0]} ${ok ? 'done' : 'refused'}`;
      counts[key] = (counts[key] ?? 0) + 1;
      steps.push(`${today()} ${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return ok ? (answer.body.data ?? answer.body) as Row : null;
    };
    const accountCalled = async (name: string) => (await c.rows('chartAccounts')).find(a => a.name === name)!.id as string;
    const newAccount = async (name: string, type: string, category: string) => {
      const code = String(7000 + ++number);
      await c.addAccount(code, name, type, category);
      return accountCalled(name);
    };
    /** Accounts by what they are for; two of one kind can be merged. */
    const accounts: Record<string, string[]> = {
      cost: [c.account('5200'), await newAccount('Packing', 'expense', 'Expense')],
      income: [c.account('4000'), await newAccount('Workshops', 'revenue', 'Income')],
      bank: [c.account('1010'), await newAccount('Savings bank', 'asset', 'Cash')],
    };
    const people: Record<Side, string[]> = { customer: [], vendor: [] };
    const newPerson = async (side: Side) => {
      const name = `${side === 'customer' ? 'Harbour' : 'Quarry'} ${++number}`;
      await c.importRows(tableOf(side), [{ name }]);
      const id = await c.idOf(tableOf(side), name);
      people[side].push(id);
      return id;
    };
    for (const side of ['customer', 'customer', 'vendor', 'vendor'] as const) await newPerson(side);
    /** The names each branch has had; an entry may be written with any of them. */
    const names: Record<string, string[]> = { NORTH: ['North'], SOUTH: ['South'] };
    for (const id of BRANCHES) await c.run('workspace.dimensionnode', { dimensionId: 'location', nodeId: id, fields: { description: names[id][0] } });
    const at = () => { const id = pick(BRANCHES); return { location: next() < 0.6 ? id : pick(names[id]) }; };
    const nameOf = async (side: Side, id: string) => String((await c.rows(tableOf(side))).find(p => p.id === id)!.name);

    let reads = 0;
    const report = (path: string, params: Record<string, string>) => c.report(path, { ...params, _read: String(++reads) });
    /** Every figure a tidying up could disturb, by what it is about. `as` says under which id a merged one is counted. */
    const figures = async (as: Record<string, string> = {}): Promise<Record<string, unknown>> => {
      const say = (id: string) => as[id] ?? id;
      const add = (rows: Array<[id: string, cents: number]>): Sums => { const sums: Sums = {}; for (const [id, cents] of rows) sums[say(id)] = (sums[say(id)] ?? 0) + cents; return kept(sums); };
      const held = (tb: Row) => add(tb.accounts.map((a: Row) => [a.id, a.debit - a.credit]));
      const middle = today() < END ? today() : END, period = { startDate: FROM, endDate: END };
      const [whole, then, byLabel, cashPl, owed, owedThen, sales, costs, tax, month, ...own] = await Promise.all([
        report('trial-balance', { asOfDate: END }), report('trial-balance', { asOfDate: middle }), report('by-label', { ...period, dimensionId: 'location' }),
        report('profit-and-loss', { ...period, basis: 'cash' }), report('party-balances', { asOfDate: END }), report('party-balances', { asOfDate: middle }),
        report('registry/sales-by-customer', period), report('registry/expenses-by-vendor', period), report('registry/tax-summary', period),
        report('budget-vs-actual', { month: middle.slice(0, 7) }),
        ...BRANCHES.map(value => report('trial-balance', { asOfDate: END, labelDimension: 'location', labelValue: value })),
      ]);
      const people = (r: Row) => [add(r.customerRows.map((p: Row) => [p.customerId, p.balanceCents])), add(r.vendorRows.map((p: Row) => [p.vendorId, p.balanceCents]))];
      const aging = await Promise.all((['customer', 'vendor'] as const).map(async side => {
        const a = await report('party-aging', { side, asOfDate: END, detail: 'documents' });
        return [add(a.rows.map((p: Row) => [p.partyId, p.total])), a.documents.map((d: Row) => [d.id, say(d.partyId), d.openBaseCents]).sort()];
      }));
      const { customerCount: _c, ...salesTotals } = sales.metadata, { vendorCount: _v, ...costTotals } = costs.metadata;
      return {
        'the trial balance': held(whole), 'the trial balance of today': held(then), 'the trial balance of each branch': own.map(held),
        'the profit by branch': byLabel.columns.map((x: Row) => [x.value, x.netIncome, add(Object.entries(x.accounts))]).sort(),
        'the profit on a cash basis': [cashPl.netIncome, cashPl.income.total, cashPl.expense.total + cashPl.cogs.total],
        'who owes what': people(owed), 'who owed what today': people(owedThen), 'the aging': aging,
        'sales by customer': salesTotals, 'costs by supplier': costTotals, 'the tax': tax.metadata,
        'the budgets': add((month as unknown as Row[]).map((b: Row) => [b.accountId, b.budget])),
      };
    };
    const same = (now: Record<string, unknown>, was: Record<string, unknown>, what: string) => { for (const key of Object.keys(was)) assert.deepEqual(now[key], was[key], `${key} after ${what}\n${story()}`); };
    /** Every row of these books that still names the id, but for the history of what was done. */
    const naming = async (id: string) => {
      const { rows: tables } = await app.db.pool.query(`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'data' order by 1`);
      const found: string[] = [];
      for (const { name } of tables as Array<{ name: string }>) {
        if (HISTORY.has(name)) continue;
        const { rows } = await app.db.pool.query(`select id from public."${name}" where data::text like $1 and not (data ? 'noteLog' and (data - 'noteLog')::text not like $1)`, [`%${id}%`]);
        for (const row of rows as Array<{ id: string }>) found.push(`${name}/${row.id}`);
      }
      return found;
    };
    /** A tidying up that moves no money. */
    const tidy = async (what: string, name: string, input: Row, as: Record<string, string> = {}): Promise<boolean> => {
      const was = await figures(as), before = await figures(), done = await step(what, name, input);
      same(await figures(), done ? was : before, what);
      if (done) for (const id of Object.keys(as)) assert.deepEqual(await naming(id), [], `nothing names what ${what} merged away\n${story()}`);
      return Boolean(done);
    };

    const document = async (side: Side, more: Row = {}) => {
      const who = pick(people[side]), selling = side === 'customer', net = upTo(90_000), tax = next() < 0.4 ? Math.round(net / 5) : 0, no = `${selling ? 'I' : 'B'}-${++number}`;
      const line = { accountId: pick(accounts[selling ? 'income' : 'cost']), description: 'Work', amountCents: net, dimensions: at() };
      await step(`${selling ? 'invoice' : 'bill'} ${no} ${net + tax}`, 'document.post', { action: 'create', collection: selling ? 'invoices' : 'bills', docId: `${c.id}_${no}`, data: {
        number: no, date: today(), dueDate: '2026-10-31', currency, ...(next() < 0.25 ? foreign : {}), amountCents: net + tax, ...(tax ? { taxAmountCents: tax, taxRate: 20 } : {}),
        ...(selling ? { customerId: who, customerName: await nameOf(side, who), status: 'sent', items: [{ id: 'l1', quantity: 1, rateCents: net, ...line }] } : { vendorId: who, vendorName: await nameOf(side, who), status: 'approved', splits: [line] }), ...more } });
    };
    const anyDocument = async (which: (d: Row) => boolean): Promise<Row | undefined> => pick([...(await c.rows('invoices')).map(d => ({ ...d, selling: true })), ...(await c.rows('bills')).map(d => ({ ...d, selling: false }))].filter(which) as Row[]);
    const save = ({ selling, id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data }: Row, what: string, change: Row) => step(`${what} ${data.number}`, 'document.post', { action: 'update', collection: selling ? 'invoices' : 'bills', docId: id, data: { ...data, ...change } });
    const due = (d: Row) => (d.status === 'void' ? 0 : d.amountCents - (d.amountPaidCents || 0));
    const mergeTwo = async (list: string[], what: string, name: string, input: (from: string, into: string) => Row, fresh: () => Promise<unknown>) => {
      if (list.length < 2) { await fresh(); return; }
      const from = pick(list), into = pick(list.filter(id => id !== from));
      if (await tidy(what, name, input(from, into), { [from]: into })) list.splice(list.indexOf(from), 1);
    };
    const handEntry = async (): Promise<Row | undefined> => pick((await c.rows('transactions')).filter(t => t.description === 'By hand' && t.status === 'completed'));

    const moves: Record<string, () => Promise<unknown>> = {
      sell: () => document('customer'),
      buy: () => document('vendor'),
      entry: () => { const cents = upTo(9_000), dimensions = at(); return step(`entry ${cents} ${dimensions.location}`, 'journal.create', { transaction: { workspaceId: c.id, date: today(), description: 'By hand', currency, status: 'completed', type: 'actual', lines: [{ accountId: pick(accounts.cost), amountCents: cents, dimensions }, { accountId: pick(accounts.bank), amountCents: -cents, dimensions }] } }); },
      pay: async () => {
        const d = await anyDocument(x => due(x) > 0);
        if (!d) return;
        const amountCents = next() < 0.5 ? due(d) : upTo(due(d));
        await step(`pay ${d.number} ${amountCents}`, 'payment.receive', { ...(d.selling ? { customerId: d.customerId } : { vendorId: d.vendorId }), amountCents, paymentDate: today(), paymentMethod: 'bank_transfer', cashAccountId: pick(accounts.bank), allocations: [{ documentId: d.id, documentType: d.selling ? 'invoice' : 'bill', amountCents }] });
      },
      voidPayment: async () => { const p = pick((await c.rows('payments')).filter(x => x.status !== 'void')); if (p) await step('void-payment', 'payment.void', { paymentId: p.id, date: today() }); },
      voidDocument: async () => { const d = await anyDocument(x => x.status !== 'void'); if (d) await save(d, 'void', { status: 'void' }); },
      correct: async () => {
        const d = await anyDocument(x => x.status !== 'void' && !x.taxAmountCents);
        if (!d) return;
        const key = d.selling ? 'items' : 'splits', cents = upTo(90_000);
        await save(d, 'correct', { amountCents: cents, [key]: [{ ...d[key][0], amountCents: cents, ...(d.selling ? { rateCents: cents } : {}), dimensions: at(), accountId: pick(accounts[d.selling ? 'income' : 'cost']) }] });
      },
      credit: async () => {
        const d = await anyDocument(x => x.status !== 'void' && !x.taxAmountCents);
        if (!d) return;
        const no = `C-${++number}`, cents = upTo(d.amountCents);
        await step(`credit ${no} of ${d.number} ${cents}`, 'document.post', { action: 'create', collection: d.selling ? 'creditNotes' : 'vendorCredits', docId: `${c.id}_${no}`, data: { number: no, date: today(), status: 'open', currency: d.currency, ...(d.exchangeRate ? { exchangeRate: d.exchangeRate } : {}), amountCents: cents, remainingCents: cents, ...(d.selling ? { customerId: d.customerId, customerName: d.customerName, invoiceId: d.id } : { vendorId: d.vendorId, vendorName: d.vendorName, billId: d.id }) } });
      },
      useCredits: () => step('use-credits', 'payment.creditsautoapply', { kind: pick(['customer', 'vendor']) }),
      budget: () => step('budget', 'budget.save', { targetId: pick(accounts.cost), amountCents: upTo(50_000), period: 'monthly', startDate: FROM }),
      rule: () => step('rule', 'autorule.create', { rule: { name: `Rule ${++number}`, condition: { descriptionContains: 'tile' }, action: { targetAccountId: pick(accounts.cost), contactId: pick(people.vendor) } } }),
      quote: async () => {
        const { metadata } = (await c.rows('inventory'))[0], [vendorId, customerId] = [pick(people.vendor), pick(people.customer)];
        await step('quote for the tile', 'record.save', { collection: 'inventory', id: item.id, data: { metadata: { ...metadata,
          vendorQuotes: [...(metadata?.vendorQuotes ?? []), { id: `q${++number}`, vendorId, vendorName: await nameOf('vendor', vendorId), unitPriceCents: upTo(900), currency, minOrderQty: 1 }],
          customerItemCodes: [...(metadata?.customerItemCodes ?? []).filter((x: Row) => x.customerId !== customerId), { customerId, customerName: await nameOf('customer', customerId), customerCode: `HC${number}`, customerDescription: 'Grey tile' }] } } });
      },
      statement: async () => {
        const accountId = pick(accounts.bank), tb = await report('trial-balance', { asOfDate: today() }), a = tb.accounts.find((x: Row) => x.id === accountId);
        // what the screen offers to tick
        const open = entriesToAgree(await c.rows('transactions') as unknown as Transaction[], { id: accountId }, today(), await c.rows('reconciliations'), [], currency);
        // with every entry agreed the bank says what the books say, however many accounts this one was
        if (a && open.length) assert.ok(await step('statement', 'reconciliations.complete', { accountId, statementDate: today(), statementBalanceCents: a.debit - a.credit, reconciledTransactionIds: open.map(o => o.entry.id) }), `a statement is agreed\n${story()}`);
      },
      transfer: () => { const [from, to] = accounts.bank, cents = upTo(9_000), dimensions = at(); return to ? step(`transfer ${cents}`, 'journal.create', { transaction: { workspaceId: c.id, date: today(), description: 'Between banks', currency, status: 'completed', type: 'actual', lines: [{ accountId: to, amountCents: cents, dimensions }, { accountId: from, amountCents: -cents, dimensions }] } }) : Promise.resolve(); },
      close: async () => { if (day > 60 && next() < 0.3) await step('close March', 'period.close', { mode: 'hard', month: '2026-03' }); },

      mergeCustomers: () => mergeTwo(people.customer, 'merge-customers', 'contact.merge', (mergeId, keepId) => ({ side: 'customer', keepId, mergeId }), () => newPerson('customer')),
      mergeSuppliers: () => mergeTwo(people.vendor, 'merge-suppliers', 'contact.merge', (mergeId, keepId) => ({ side: 'vendor', keepId, mergeId }), () => newPerson('vendor')),
      mergeAccounts: async () => {
        const kind = pick(['cost', 'income', 'bank'] as const);
        await mergeTwo(accounts[kind], `merge-accounts (${kind})`, 'account.merge', (fromId, intoId) => ({ fromId, intoId }), async () => {
          const [type, category] = ({ cost: ['expense', 'Expense'], income: ['revenue', 'Income'], bank: ['asset', 'Cash'] } as const)[kind];
          accounts[kind].push(await newAccount(`Extra ${++number}`, type, category));
        });
      },
      rename: async () => {
        const id = pick(BRANCHES), name = `${id === 'NORTH' ? 'Upper' : 'Lower'} yard ${++number}`, before = names[id];
        if (await tidy(`rename ${id} to ${name}`, 'workspace.dimensionnode', { dimensionId: 'location', nodeId: id, fields: { description: name, ...(next() < 0.5 ? { aliases: before } : {}) } })) names[id] = [...before, name];
      },
      move: async () => {
        const t = await handEntry(), to = pick(accounts.cost);
        if (!t) return;
        const bank = t.lines.find((l: Row) => accounts.bank.includes(l.accountId)), cost = t.lines.find((l: Row) => l !== bank);
        const before = await figures(), done = await step(`move ${cost.amountCents} to another account`, 'journal.recategorize', { changes: [{ id: t.id, bankAccountId: bank.accountId, toAccountId: to }] });
        const was = before['the trial balance'] as Sums, by = done ? cost.amountCents : 0, now: Sums = { ...was, [cost.accountId]: (was[cost.accountId] ?? 0) - by };
        now[to] = (now[to] ?? 0) + by;
        assert.deepEqual((await figures())['the trial balance'], kept(now), `an entry moved to another account\n${story()}`);
      },
      tag: async () => { const t = await handEntry(); if (t && await step('tag an entry', 'journal.batchupdate', { updates: [{ id: t.id, data: { tags: [pick(['Yard', 'yard ', 'Tools'])] } }] })) await tidy('retag', 'tag.change', { from: 'yard', to: 'Tools' }); },
    };
    const often = ['sell', 'sell', 'sell', 'buy', 'buy', 'buy', 'entry', 'entry', 'pay', 'pay', 'pay', 'voidPayment', 'voidDocument', 'correct', 'correct', 'credit', 'useCredits', 'budget', 'rule', 'quote', 'statement', 'statement', 'statement', 'transfer', 'transfer', 'close',
      'mergeCustomers', 'mergeCustomers', 'mergeSuppliers', 'mergeSuppliers', 'mergeAccounts', 'mergeAccounts', 'mergeAccounts', 'rename', 'rename', 'move', 'move', 'tag'];
    const agree = async () => {
      await reportsAgree({ report, books: currency, from: FROM, to: END, dimension: 'location', story });
      const [tb, owed] = [await report('trial-balance', { asOfDate: END }), await report('party-balances', { asOfDate: END })];
      const control = tb.accounts.find((a: Row) => a.id === RECEIVABLE);
      assert.equal((owed.customerRows as Row[]).reduce((sum, r) => sum + r.balanceCents, 0), control ? control.debit - control.credit : 0, `what customers owe is the account in the books\n${story()}`);
      assert.deepEqual((await c.healthProblems(END)).flatMap(found => found.highIds), [], `the nightly check\n${story()}`);
    };

    for (let i = 0; i < 6; i += 1) await moves[pick(['sell', 'buy', 'entry'])]();
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      day += upTo(5);
      if (i % 8 === 7) await agree();
    }
    await agree();
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify(counts));
  });
});
