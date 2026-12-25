/**
 * Costs and income spread over months, played in a random order against the real program: bills and invoices in several currencies,
 * with and without tax, for one branch or two; a part or all of one account spread from the same month or a later one; undone,
 * corrected, moved, voided, credited and paid; months closed. What waits on the prepaid and deferred accounts on any day is what the
 * schedules still hold, worked out here, for the whole company and for each branch; the waterfall says the same; a branch gets back
 * what it gave; the reports on a cash basis do not move when something is spread. A failure prints the seed and the steps:
 * LF_PLAY_SEED=7 runs only that one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const BRANCHES = ['Lane', 'Wharf'];
const MONTHS = ['2026-03', '2026-04', '2026-05', '2026-06'];
const plus = (month: string, n: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + n, 1)).toISOString().slice(0, 7);
const last = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
const sum = (list: number[]) => list.reduce((total, x) => total + x, 0);
const SIDE = {
  bills: { word: 'bill', field: 'prepaidSchedule', lines: 'splits', accounts: ['5200', '5300'], sign: 1 },
  invoices: { word: 'invoice', field: 'revenueSchedule', lines: 'items', accounts: ['4100', '4200'], sign: -1 },
} as const;
type Table = keyof typeof SIDE;
/** what the test knows of a schedule: the day it starts to wait, and the share of each month end */
interface Known { table: Table; id: string; date: string; shares: Array<{ date: string; cents: number }>; total: number }

describe('costs and income spread over months in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('spread-play'); });
  afterEach(async () => { await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = pick(['EUR', 'JPY', 'KWD', 'USD']), steps: string[] = [];
    const story = () => `seed ${seed}, books in ${books}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Teasel & Rook ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]); await c.importRows('vendors', [{ name: 'Claywork' }]);
    const have = new Set((await c.rows('chartAccounts')).map(a => String(a.code)));
    for (const [code, name, type, category] of [['1490', 'Prepaid Expenses', 'asset', 'Current Asset'], ['2490', 'Deferred Revenue', 'liability', 'Current Liability'], ['5300', 'Insurance', 'expense', 'Expense'], ['4200', 'Support plans', 'revenue', 'Revenue']]) if (!have.has(code)) await c.addAccount(code, name, type, category);
    const holds = { bills: c.account('1490'), invoices: c.account('2490') };
    const [customer, vendor] = [(await c.rows('customers'))[0], (await c.rows('vendors'))[0]], cash = c.account('1010');
    let day = 1, number = 0;
    const closed = new Set<string>(), known = new Map<string, Known>();
    const date = () => `${MONTHS[Math.min(3, Math.floor((day - 1) / 28))]}-${String(1 + (day - 1) % 28).padStart(2, '0')}`;

    const step = async (what: string, name: string, input: Row) => {
      const answer = await c.refused(name, input);
      steps.push(`${date()} ${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 160)}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return answer.status < 300;
    };
    const money = () => {
      if (next() < 0.6) return { currency: books };
      const currency = pick(['USD', 'EUR', 'JPY', 'KWD', 'GBP'].filter(x => x !== books));
      return { currency, exchangeRate: ({ USD: 0.91, EUR: 1.07, GBP: 1.19, JPY: 0.0061, KWD: 2.97 }[currency] ?? 1) * (books === 'JPY' ? 163.7 : 1) * (0.95 + next() / 10) };
    };
    const write = async (table: Table) => {
      const id = `${c.id}_S${++number}`, side = SIDE[table], selling = table === 'invoices', rate = pick([0, 0, 20, 7]), on = money();
      const lines = Array.from({ length: upTo(4) }, (_, i) => {
        const amountCents = upTo(90_000);
        return { id: `l${i + 1}`, description: `Line ${i + 1}`, accountId: c.account(pick(side.accounts)), amountCents, quantity: 1, rateCents: amountCents, dimensions: { location: pick(BRANCHES) } };
      });
      const net = sum(lines.map(l => l.amountCents)), tax = Math.round(net * rate / 100);
      await step(`${side.word} S${number}: ${net} + ${tax} ${JSON.stringify(on)}`, 'document.post', { action: 'create', collection: table, docId: id, data: {
        number: `S${number}`, date: date(), dueDate: '2026-12-31', ...on, taxVersion: 2, taxRate: rate, taxAmountCents: tax, amountCents: net + tax, status: next() < 0.1 ? 'draft' : selling ? 'sent' : 'approved',
        ...(selling ? { customerId: customer.id, customerName: customer.name } : { vendorId: vendor.id, vendorName: vendor.name }), [side.lines]: lines } });
    };
    const documents = async () => (await Promise.all((['bills', 'invoices'] as Table[]).map(async table => (await c.rows(table)).map(d => ({ ...d, table }))))).flat() as Row[];
    const some = async (which: (d: Row) => boolean) => pick((await documents()).filter(which)) as Row | undefined;
    const save = (d: Row, what: string, change: Row) => {
      const { table, id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = d;
      return step(`${what} ${d.number}`, 'document.post', { action: 'update', collection: table, docId: id, data: { ...data, ...change } });
    };
    const live = async () => (await c.rows('transactions')).filter(t => t.status !== 'void');
    const due = (d: Row) => (['void', 'draft'].includes(d.status) ? 0 : d.amountCents - (d.amountPaidCents || 0));
    const isOpen = (day0: string) => !closed.has(day0.slice(0, 7));

    const moves: Record<string, () => Promise<unknown>> = {
      bill: () => write('bills'), invoice: () => write('invoices'),
      spread: async () => {
        const d = await some(x => !['void', 'draft'].includes(x.status) && (next() < 0.1 || !known.has(x.id)));
        if (!d) return;
        const table = d.table as Table, side = SIDE[table], accountId = c.account(pick(side.accounts)), months = 1 + upTo(14), startMonth = plus(d.date.slice(0, 7), pick([0, 0, 0, 1, 3]));
        // what the document itself put on that account
        const posted = (await live()).filter(t => t.metadata?.[`${side.word}Id`] === d.id).flatMap(t => t.lines as Row[]).filter(l => l.accountId === accountId);
        const eligible = side.sign * sum(posted.map(l => l.baseAmountCents ?? l.amountCents));
        const amountCents = next() < 0.5 ? Math.max(1, eligible) : upTo(Math.max(1, Math.round(eligible * 1.1)));
        const done = await step(`spread ${amountCents} of ${eligible} of ${d.number} (${d.date}) over ${months} from ${startMonth}`, `${side.word}.spread`, { [`${side.word}Id`]: d.id, [table === 'bills' ? 'expenseAccountId' : 'revenueAccountId']: accountId, amountCents, months, startMonth });
        assert.equal(done, amountCents <= eligible && !known.has(d.id) && isOpen(d.date) && isOpen(last(startMonth)), `what may be spread is\n${story()}`);
        if (!done) return;
        const share = Math.floor(amountCents / months);
        known.set(d.id, { table, id: d.id, date: d.date, total: amountCents, shares: Array.from({ length: months }, (_, i) => ({ date: last(plus(startMonth, i)), cents: i < months - 1 ? share : amountCents - share * (months - 1) })) });
      },
      unspread: async () => {
        const s = pick([...known.values()]);
        if (!s) return;
        const { word } = SIDE[s.table], done = await step(`undo the spread of ${s.id.split('_').pop()}`, `${word}.spreadundo`, { [`${word}Id`]: s.id });
        assert.equal(done, isOpen(s.date) && s.shares.every(x => isOpen(x.date)), `a spread is undone while its months are open\n${story()}`);
        if (done) known.delete(s.id);
      },
      correct: async () => {
        const d = await some(x => x.status !== 'void');
        if (!d) return;
        const key = SIDE[d.table as Table].lines, lines = (d[key] as Row[]).map(l => { const amountCents = upTo(90_000); return { ...l, amountCents, ...(l.rateCents === undefined ? {} : { rateCents: amountCents }) }; });
        const net = sum(lines.map(l => l.amountCents)), tax = Math.round(net * (d.taxRate || 0) / 100);
        const done = await save(d, 'correct', { [key]: lines, taxAmountCents: tax, amountCents: net + tax });
        assert.ok(!(done && known.has(d.id)), `a spread document is not changed\n${story()}`);
      },
      relabel: async () => {
        const d = await some(x => x.status !== 'void');
        if (!d) return;
        const key = SIDE[d.table as Table].lines, to = pick(BRANCHES), same = (d[key] as Row[]).every(l => l.dimensions?.location === to);
        const done = await save(d, `all to ${to}`, { [key]: (d[key] as Row[]).map(l => ({ ...l, dimensions: { location: to } })) });
        assert.ok(same || !(done && known.has(d.id)), `the branch of a spread document is not changed\n${story()}`);
      },
      note: async () => { const d = await some(x => x.status !== 'void'); if (d) await save(d, 'a new due date for', { dueDate: '2027-01-31' }); },
      redate: async () => { const d = await some(x => x.status !== 'void'); if (d) { const to = `${pick(MONTHS)}-${String(upTo(28)).padStart(2, '0')}`; const done = await save(d, `move from ${d.date} to ${to}`, { date: to }); assert.ok(!(done && known.has(d.id) && to !== d.date), story()); } },
      issue: async () => { const d = await some(x => x.status === 'draft'); if (d) await save(d, 'issue', { status: d.table === 'invoices' ? 'sent' : 'approved' }); },
      void: async () => { const d = await some(x => x.status !== 'void'); if (d) { const done = await save(d, 'void', { status: 'void' }); assert.ok(!(done && known.has(d.id)), story()); } },
      remove: async () => { const d = await some(() => true); if (d) { const done = await step(`delete ${d.number}`, 'document.post', { action: 'delete', collection: d.table, docId: d.id, data: {} }); assert.ok(!(done && known.has(d.id)), story()); } },
      pay: async () => {
        const d = await some(x => due(x) > 0);
        if (!d) return;
        const selling = d.table === 'invoices', amountCents = next() < 0.5 ? due(d) : upTo(due(d));
        await step(`pay ${d.number} ${amountCents}`, 'payment.receive', { ...(selling ? { customerId: customer.id } : { vendorId: vendor.id }), amountCents, paymentDate: date(), paymentMethod: 'bank_transfer', cashAccountId: cash, allocations: [{ documentId: d.id, documentType: selling ? 'invoice' : 'bill', amountCents }] });
      },
      byHand: async () => { const t = pick((await live()).filter(x => x.metadata?.prepaidScheduleId)); if (t) assert.equal(await step('reverse one month by hand', 'journal.reverse', { id: t.id, reversalDate: date() }), false, story()); },
      close: async () => { const month = MONTHS.find(m => !closed.has(m)); if (month && last(month) < date() && await step(`close ${month}`, 'period.close', { mode: 'hard', month })) closed.add(month); },
    };

    /** what the schedules of a side still hold at the end of a day */
    const waits = (table: Table, on: string) => sum([...known.values()].filter(s => s.table === table && s.date <= on).map(s => s.total - sum(s.shares.filter(x => x.date <= on).map(x => x.cents))));
    const agree = async () => {
      const entries = await live();
      const lines = entries.flatMap(t => (t.lines as Row[]).map(l => ({ date: t.date as string, accountId: l.accountId as string, branch: l.dimensions?.location as string, cents: (l.baseAmountCents ?? l.amountCents) as number })));
      const days = [date(), last('2026-04'), last('2026-09'), '2030-12-31'];
      for (const table of ['bills', 'invoices'] as Table[]) {
        const side = SIDE[table], held = lines.filter(l => l.accountId === holds[table]);
        for (const on of days) {
          assert.equal(0 + side.sign * sum(held.filter(l => l.date <= on).map(l => l.cents)), waits(table, on), `what waits on ${on} is what the schedules hold (${table})\n${story()}`);
          for (const branch of BRANCHES) assert.ok(0 + side.sign * sum(held.filter(l => l.date <= on && l.branch === branch).map(l => l.cents)) >= 0, `${branch} never gets back more than it gave (${table}, ${on})\n${story()}`);
        }
        for (const branch of BRANCHES) assert.equal(sum(held.filter(l => l.branch === branch).map(l => l.cents)), 0, `${branch} gets it all back in the end (${table})\n${story()}`);
        const { waterfall } = await c.get('/api/v1/balances/spread-waterfall', { side: side.word, from: '2026-03-01', to: '2026-06-30' });
        const mine = [...known.values()].filter(s => s.table === table);
        assert.deepEqual((waterfall.rows as Row[]).map(r => [r.id, r.earnedCents, r.deferredCents]).sort(([a], [b]) => (a < b ? -1 : 1)),
          mine.map(s => { const earned = sum(s.shares.filter(x => x.date <= '2026-06-30').map(x => x.cents)); return [s.id, earned, s.total - earned]; }).sort(([a], [b]) => (a < b ? -1 : 1)), `the waterfall is the schedules (${table})\n${story()}`);
        assert.deepEqual(MONTHS.map(m => waterfall.totals.byMonth[m] ?? 0), MONTHS.map(m => sum(mine.flatMap(s => s.shares).filter(x => x.date.startsWith(m)).map(x => x.cents))), story());
      }
      // spreading moves a cost or an income to other months, never its total, its account or its branch
      for (const code of ['5200', '5300', '4100', '4200']) for (const branch of BRANCHES) {
        const of = (list: Row[]) => sum(list.flatMap(t => t.lines as Row[]).filter(l => l.accountId === c.account(code) && l.dimensions?.location === branch).map(l => l.baseAmountCents ?? l.amountCents));
        assert.equal(of(entries), of(entries.filter(t => !t.metadata?.prepaidScheduleId)), `${code} of ${branch} in all time\n${story()}`);
      }
    };
    const often = ['bill', 'bill', 'invoice', 'invoice', 'spread', 'spread', 'spread', 'spread', 'unspread', 'correct', 'relabel', 'note', 'redate', 'issue', 'void', 'remove', 'pay', 'byHand', 'close'];
    for (let i = 0; i < 45; i++) { await moves[pick(often)](); day += upTo(4); await agree(); }

    await c.booksAgree('2026-01-01', '2026-12-31', 'location', BRANCHES, { ownBalance: true });
    // a cash-basis report counts a document when it is paid: spreading or undoing changes nothing in it
    const onCash = () => c.report('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-06-30', basis: 'cash' });
    const before = await onCash();
    for (let i = 0; i < 4; i++) await moves[pick(['spread', 'unspread'])]();
    assert.deepEqual((await onCash()).netIncome, before.netIncome, `cash basis\n${story()}`);
    await agree();
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
