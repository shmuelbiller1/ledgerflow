/**
 * #1659: quotes, the deposits taken on them, invoices made from them, money that waits in a drawer (Undeposited Funds) until it is
 * taken to the bank, and the undoing of all of it, played in a random order against the real program, in euro, yen and dinar books,
 * for two branches with a balance sheet each. The play keeps its own list of whose money lies where, worked out from what was asked:
 *   after every step  the drawer, the bank and the deposits held are what that list says, and customers owe what is unpaid; on no
 *                     day in the past does the drawer hold less than nothing, or is less than nothing held for customers
 *   at the end        "Open deposits" is the account, every report agrees, and the money of every quote was used once
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one; LF_PLAY_STORY=1 prints a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openAdvances } from '../lib/advancePayments';
import { minorUnitRate } from '../lib/currencyMinorUnits';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import { lineAmount } from '../lib/txFilters';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;
const BRANCHES = ['North', 'South'];
const BOOKS = [{ books: 'EUR', other: 'USD', rate: 0.9137 }, { books: 'JPY', other: 'USD', rate: 151.37 }, { books: 'KWD', other: 'EUR', rate: 0.3371 }];
interface Paid { back?: string; id: string; quote?: string; base: number; inDrawer: boolean; banked?: string; gone?: boolean; left: number; leftBase: number; day: string; currency: string; on: Array<{ invoice: string; cents: number }> }
interface Quote { id: string; cents: number; currency: string; customer: string; invoice?: string; closed?: boolean }
interface Sold { id: string; cents: number; due: number; currency: string; customer: string; quote?: string; issued: boolean }

describe('deposits and the drawer in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('deposits-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, other, rate } = BOOKS[(seed - 1) % BOOKS.length];
    const c = await app.company({ name: `Lark & Rill ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'Europe/Dublin', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }, { name: 'Borel' }]);
    const people = await Promise.all(['Acme', 'Borel'].map(async name => ({ name, id: await c.idOf('customers', name) })));
    await c.addAccount('1015', 'Undeposited Funds', 'asset', 'Cash');
    await c.addAccount('1390', 'Between branches', 'asset', 'Other');
    await c.addAccount('2390', 'Customer Deposits', 'liability', 'Other');
    await c.run('workspace.settings', { defaultAccountMappings: { 'between labels': c.account('1390'), 'customer deposits': c.account('2390') } });
    const drawer = c.account('1015'), bank = c.account('1010'), held = c.account('2390'), owed = c.account(c.codeOf('Receivables'));
    const worth = (cents: number, currency: string) => (currency === books ? cents : Math.round(cents * minorUnitRate(rate, currency, books)));

    const steps: string[] = [];
    const story = () => `seed ${seed}, ${books}:\n  ${steps.join('\n  ')}`;
    let number = 0, passed = 1;
    const dated = (n: number) => new Date(Date.UTC(2026, 1, n)).toISOString().slice(0, 10);
    const today = () => dated(passed);
    const short = (id: string) => id.replace(`${c.id}_`, '').slice(-8);
    /** One step: it may be refused with a reason, never fail. */
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input), good = answer.status < 300;
      steps.push(`${today()} ${what}: ${good ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return good ? (answer.body.data ?? answer.body) as Row : null;
    };
    const must = async (what: string, name: string, input: Row): Promise<Row> => { const done = await step(what, name, input); assert.ok(done, `this had to be possible\n${story()}`); return done; };
    const mustNot = async (what: string, name: string, input: Row) => assert.equal(await step(`${what} (should be refused)`, name, input), null, `this had to be refused\n${story()}`);

    const quotes: Quote[] = [], sold: Sold[] = [], paid: Paid[] = [];
    let direct = 0, tiedUp = 0;
    const live = () => paid.filter(p => !p.gone);
    const waiting = () => live().filter(p => p.inDrawer && !p.banked);
    const part = (most: number) => (next() < 0.4 ? most : upTo(most));

    const receive = async (what: string, who: string, currency: string, amountCents: number, allocations: Array<{ documentId: string; amountCents: number }>, more: Row = {}) => {
      const inDrawer = next() < 0.6;
      const done = await must(`${what} ${currency} ${amountCents} into the ${inDrawer ? 'drawer' : 'bank'}`, 'payment.receive', { customerId: who, amountCents, paymentDate: today(), paymentMethod: 'check', cashAccountId: inDrawer ? drawer : bank, allocations: allocations.map(a => ({ ...a, documentType: 'invoice' })), ...more });
      const used = allocations.reduce((sum, a) => sum + a.amountCents, 0), left = amountCents - used;
      paid.push({ id: String(done.paymentId), base: worth(amountCents, currency), inDrawer, left, leftBase: worth(left, currency), day: today(), currency, on: allocations.map(a => ({ invoice: a.documentId, cents: a.amountCents })), ...(more.estimateId ? { quote: more.estimateId } : {}) });
      for (const a of allocations) sold.find(s => s.id === a.documentId)!.due -= a.amountCents;
    };

    const moves: Record<string, () => Promise<unknown>> = {
      quote: async () => {
        const who = pick(people), cents = 1_000 + upTo(60_000), currency = next() < 0.25 ? other : books, no = `Q-${++number}`;
        const first = next() < 0.6 ? upTo(cents - 1) : cents, lines = [first, cents - first].filter(Boolean).map((amount, i) => ({ description: `Work ${i + 1}`, quantity: 1, unitPriceCents: amount, amountCents: amount }));
        const done = await must(`quote ${no} ${currency} ${cents} for ${who.name}`, 'estimate.save', { number: no, customerId: who.id, customerName: who.name, date: today(), expiryDate: '2027-12-31', amountCents: cents, currency, lines });
        quotes.push({ id: String(done.id), cents, currency, customer: who.id });
      },
      deposit: async () => {
        const quote = pick(quotes.filter(q => !q.invoice && !q.closed));
        if (!quote) return;
        const amount = part(quote.cents), foreign = quote.currency !== books;
        if (foreign && next() < 0.3) return mustNot(`a deposit of ${quote.currency} ${amount} without its rate`, 'payment.receive', { customerId: quote.customer, estimateId: quote.id, amountCents: amount, paymentDate: today(), cashAccountId: bank, allocations: [] });
        await receive(`deposit on ${short(quote.id)}`, quote.customer, quote.currency, amount, [], { estimateId: quote.id, ...(foreign ? { paymentExchangeRate: rate } : {}) });
      },
      convert: async () => {
        const quote = pick(quotes.filter(q => !q.invoice && !q.closed));
        if (!quote) return;
        const no = `INV-${++number}`, row = (await c.rows('estimates')).find(q => q.id === quote.id)!;
        const { id: _id, uid: _uid, workspaceId: _ws, ...draft } = convertEstimateToInvoice(row as never);
        const invoice = { ...draft, id: `${c.id}_${no}`, number: no, date: today(), dueDate: '2027-12-31', currency: quote.currency, metadata: { convertedFromEstimateId: quote.id, convertedFromEstimateNumber: row.number } };
        const done = await must(`make ${no} from ${short(quote.id)}`, 'estimate.convert', { id: quote.id, invoice, postingDay: today() });
        quote.invoice = String(done.invoiceId);
        sold.push({ id: quote.invoice, cents: quote.cents, due: quote.cents, currency: quote.currency, customer: quote.customer, quote: quote.id, issued: false });
      },
      issue: async () => {
        const invoice = pick(sold.filter(s => !s.issued));
        if (!invoice) return;
        const row = (await c.rows('invoices')).find(i => i.id === invoice.id)!;
        const { id, workspaceId: _w, uid: _u, createdAt: _c, updatedAt: _m, ...data } = row;
        await must(`issue ${row.number}`, 'document.post', { action: 'update', collection: 'invoices', docId: id, data: { ...data, items: (data.items as Row[]).map(i => ({ ...i, dimensions: { location: pick(BRANCHES) } })), status: 'sent', ...(invoice.currency !== books ? { exchangeRate: rate } : {}) } });
        invoice.issued = true;
      },
      invoice: async () => {
        const who = pick(people), cents = 1_000 + upTo(40_000), currency = next() < 0.25 ? other : books, no = `INV-${++number}`;
        const north = upTo(cents - 1);
        const id = await c.invoice(no, who.name, today(), '2027-12-31', [['4000', north, { location: 'North' }], ['4000', cents - north, { location: 'South' }]], { currency, ...(currency !== books ? { exchangeRate: rate } : {}) });
        steps.push(`${today()} ${no} ${currency} ${cents} for ${who.name}`);
        sold.push({ id, cents, due: cents, currency, customer: who.id, issued: true });
      },
      // money that came in on the bank account and was written to the deposits by hand, then taken off an invoice in its own field
      typed: async () => {
        const who = pick(people), cents = 1_000 + upTo(40_000), taken = upTo(cents), no = `INV-${++number}`;
        await c.entry(today(), 'Deposit by transfer', [['1010', taken, { location: 'North' }], ['2390', -taken, { location: 'North' }]]);
        const id = await c.invoice(no, who.name, today(), '2027-12-31', [['4000', cents, { location: 'North' }]], { depositCents: taken });
        steps.push(`${today()} ${no} ${cents} for ${who.name}, ${taken} of it paid before`);
        direct += taken; tiedUp += taken;
        sold.push({ id, cents, due: cents - taken, currency: books, customer: who.id, issued: true });
      },
      pay: async () => {
        const invoice = pick(sold.filter(s => s.issued && s.due > 0));
        if (!invoice) return;
        const amountCents = part(invoice.due), more = next() < 0.25 ? upTo(9_000) : 0;
        await receive(`pay ${amountCents}${more ? ` and ${more} in advance` : ''} of ${short(invoice.id)}`, invoice.customer, invoice.currency, amountCents + more, [{ documentId: invoice.id, amountCents }]);
      },
      use: async () => {
        const payment = pick(live().filter(p => p.left > 0));
        const customer = payment && (await c.rows('payments')).find(p => p.id === payment.id)!.customerId;
        const invoice = payment && pick(sold.filter(s => s.issued && s.due > 0 && s.customer === customer && s.currency === payment.currency));
        if (!invoice) return;
        const cents = part(Math.min(payment.left, invoice.due));
        await must(`use ${cents} of ${short(payment.id)} on ${short(invoice.id)}`, 'payment.apply', { paymentId: payment.id, date: today(), allocations: [{ documentId: invoice.id, documentType: 'invoice', amountCents: cents }] });
        const before = payment.leftBase;
        payment.left -= cents;
        payment.leftBase = payment.left === 0 ? 0 : before - worth(cents, payment.currency);
        payment.on.push({ invoice: invoice.id, cents });
        invoice.due -= cents;
      },
      bank: async () => {
        const some = waiting().filter(() => next() < 0.6);
        if (!some.length) return;
        const since = (p: Paid) => (p.back ?? p.day), latest = some.reduce((day, p) => (since(p) > day ? since(p) : day), ''), cameIn = some.reduce((day, p) => (p.day > day ? p.day : day), '');
        if (next() < 0.2) return mustNot(`take ${some.length} to the bank the day before the last came in`, 'payment.deposit', { bankAccountId: bank, date: new Date(Date.parse(cameIn) - 86_400_000).toISOString().slice(0, 10), paymentIds: some.map(p => p.id) });
        const date = next() < 0.4 ? latest : today();
        const done = await must(`take ${some.map(p => short(p.id)).join(', ')} to the bank on ${date}`, 'payment.deposit', { bankAccountId: bank, date, paymentIds: some.map(p => p.id) });
        assert.equal(done.totalCents, some.reduce((sum, p) => sum + p.base, 0), `what went to the bank\n${story()}`);
        for (const p of some) p.banked = String(done.transactionId);
      },
      unbank: async () => {
        const trip = pick([...new Set(live().map(p => p.banked).filter(Boolean))]);
        if (!trip) return;
        await must(`undo the trip to the bank ${short(trip)}`, 'journal.reverse', { id: trip, reversalDate: today() });
        for (const p of paid) if (p.banked === trip) { delete p.banked; p.back = today(); }
      },
      void: async () => {
        const payment = pick(live());
        if (!payment) return;
        const ask = { paymentId: payment.id, ...(next() < 0.5 ? { date: today() } : {}) };
        if (payment.banked) return mustNot(`void ${short(payment.id)}, which is in the bank`, 'payment.void', ask);
        await must(`void ${short(payment.id)}${ask.date ? ' today' : ''}`, 'payment.void', ask);
        payment.gone = true;
        for (const use of payment.on) sold.find(s => s.id === use.invoice)!.due += use.cents;
      },
      again: async () => {
        const payment = pick(live().filter(p => p.banked));
        if (payment) await mustNot(`take ${short(payment.id)} to the bank again`, 'payment.deposit', { bankAccountId: bank, date: today(), paymentIds: [payment.id] });
      },
    };
    const often = ['quote', 'quote', 'deposit', 'deposit', 'deposit', 'convert', 'issue', 'issue', 'invoice', 'typed', 'pay', 'pay', 'use', 'use', 'use', 'bank', 'bank', 'bank', 'unbank', 'void', 'again'];

    const check = async () => {
      const entries = (await c.rows('transactions')).filter(t => t.status !== 'void');
      const on = (account: string, branch?: string) => entries.flatMap(t => (t.lines as Row[]).filter(l => l.accountId === account && (!branch || l.dimensions?.location === branch)).map(l => ({ day: String(t.date).slice(0, 10), cents: lineAmount(l as never, t as never, books) })));
      const all = (list: Array<{ cents: number }>) => list.reduce((sum, l) => sum + l.cents, 0);
      const base = (list: Paid[]) => list.reduce((sum, p) => sum + p.base, 0);
      const open = live().reduce((sum, p) => sum + p.leftBase, 0);
      assert.equal(all(on(drawer)), base(waiting()), `what waits in the drawer\n${story()}`);
      assert.equal(all(on(bank)), base(live().filter(p => !p.inDrawer || p.banked)) + direct, `what is in the bank\n${story()}`);
      // the rest of a foreign deposit is worth what its uses left of it, to a cent for each use
      const own = (await c.rows('payments')).filter(p => p.status !== 'void').reduce((sum, p) => sum + (p.unappliedBaseCents || 0), 0);
      const roundings = live().filter(p => p.currency !== books && p.left > 0).reduce((sum, p) => sum + p.on.length, 0);
      assert.equal(all(on(held)), tiedUp - direct - own, `what is held for customers is what their payments say\n${story()}`);
      assert.ok(Math.abs(own - open) <= roundings, `${own} is held for customers, not ${open}\n${story()}`);
      for (const [name, account, sign] of [['the drawer', drawer, 1], ['the money held for customers', held, -1]] as const) {
        const list = on(account), days = [...new Set(list.map(l => l.day))].sort((a, b) => a.localeCompare(b));
        for (const day of days) assert.ok(sign * all(list.filter(l => l.day <= day)) >= 0, `${name} is ${sign * all(list.filter(l => l.day <= day))} on ${day}\n${story()}`);
      }
      const invoices = new Map((await c.rows('invoices')).map(i => [i.id, i]));
      for (const s of sold) assert.equal(s.cents - (invoices.get(s.id)!.depositCents || 0) - (invoices.get(s.id)!.amountPaidCents || 0), s.due, `${invoices.get(s.id)!.number} has this left\n${story()}`);
      const due = sold.filter(s => s.issued).reduce((sum, s) => sum + worth(s.due, s.currency), 0);
      assert.ok(Math.abs(all(on(owed)) - due) <= sold.filter(s => s.currency !== books).length * 2, `customers owe ${all(on(owed))}, not ${due}\n${story()}`);
      for (const t of entries) for (const branch of BRANCHES) assert.equal((t.lines as Row[]).filter(l => l.dimensions?.location === branch).reduce((sum, l) => sum + lineAmount(l as never, t as never, books), 0), 0, `"${t.description}" balances for ${branch}\n${story()}`);
    };
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      await check();
      passed += upTo(3);
    }
    // the overview shows the bank accounts, the cash flow also what waits in the drawer: with an empty drawer they are the same
    const rest = waiting();
    if (rest.length) { await must('take the rest to the bank', 'payment.deposit', { bankAccountId: bank, date: today(), paymentIds: rest.map(p => p.id) }); for (const p of rest) p.banked = 'the last trip'; await check(); }
    if (process.env.LF_PLAY_STORY) console.log(story());
    const payments = await c.rows('payments');
    const listed = openAdvances(payments as never, 'received', today());
    assert.deepEqual(listed.totals, live().filter(p => p.left > 0).reduce<Record<string, number>>((sums, p) => ({ ...sums, [p.currency]: (sums[p.currency] ?? 0) + p.left }), {}), `the open deposits\n${story()}`);
    const alarms = runDataChecks({ transactions: await c.rows('transactions'), payments, baseCurrency: books } as never, DATA_CHECKS.filter(d => d.id === 'payment-ledger'));
    assert.deepEqual(alarms.map(a => a.title), [], `Data Health finds each payment's entry right\n${story()}`);
    await c.booksAgree('2026-01-01', today(), 'location', BRANCHES, { ownBalance: true });
  });
});
