/**
 * Opening balances and names, played in a random order against the real program: balances brought in, by one person or by two at the
 * same moment, taken back, corrected and brought in again; customers and suppliers renamed; projects deleted and brought back; and
 * sales and costs in between. What every account holds is worked out here from the steps that were accepted.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one, LF_PLAY_STORY=1 prints the steps of one that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { OPENING_BALANCE_TYPE } from '../lib/openingBalances';
import { getDb } from '../server/db/firestore';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';
import { reportsAgree } from './helpers/reportsAgree';

type Sums = Record<string, number>;
const kept = (sums: Sums): Sums => Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => (a < b ? -1 : 1)));

describe('opening balances and names in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('opening-play'); });
  afterEach(async () => { await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = pick(['EUR', 'JPY', 'KWD', 'USD']), steps: string[] = [];
    const story = () => `seed ${seed}, books in ${books}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Juniper & Slate ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: ['Lane'] } } });
    if (!(await c.rows('chartAccounts')).some(a => String(a.code) === '2710')) await c.addAccount('2710', 'Bank loan', 'liability', 'Long-term Liability');
    if (!(await c.rows('chartAccounts')).some(a => /opening balance/i.test(String(a.name)))) await c.addAccount('3950', 'Opening Balance Equity', 'equity', 'Equity');
    const chart = await c.rows('chartAccounts');
    const equity = chart.find(a => /opening balance/i.test(String(a.name)))!.id as string;
    const ids = { bank: c.account('1010'), loan: c.account('2710') };
    const income = chart.find(a => a.type === 'income' || a.type === 'revenue')!, cost = chart.find(a => a.type === 'expense')!;
    const day = () => `2026-${String(1 + upTo(11)).padStart(2, '0')}-${String(1 + upTo(27)).padStart(2, '0')}`;

    /** What each accepted entry did, by its id: the opening one that stands is `opening`. */
    let held: Sums = {}, opening: { id: string; date: string; lines: Sums } | null = null, projects = 0, invoices = 0;
    /** every project by its id: its name, and whether it is there; every customer by its id: its name and what it owes */
    const known = new Map<string, { name: string; there: boolean }>(), people = new Map<string, { name: string; owes: number }>();
    const add = (lines: Sums, sign = 1) => { held = { ...held }; for (const [id, cents] of Object.entries(lines)) held[id] = (held[id] ?? 0) + sign * cents; };
    const heard = (what: string, answer: { status: number; body: Row }) => {
      const ok = answer.status < 300;
      steps.push(`${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 200)}`}`);
      assert.ok(answer.status < 500 && answer.status !== 429 && !/invalid command input/i.test(JSON.stringify(answer.body)), `a step failed\n${story()}`);
      return ok;
    };
    const press = async (what: string, name: string, input: Row) => heard(what, await c.refused(name, input));

    const balances = () => ({ bank: upTo(90_000) - 20_000 || 1, loan: upTo(50_000) });
    const linesOf = ({ bank, loan }: { bank: number; loan: number }): Sums => ({ [ids.bank]: bank, [ids.loan]: -loan, [equity]: loan - bank });
    const bringIn = (date: string, b: { bank: number; loan: number }) => c.refused('workspace.openingbalances', {
      date, balances: [{ accountId: ids.bank, amountCents: b.bank }, { accountId: ids.loan, amountCents: b.loan }],
    });
    const standing = async () => (await c.rows('transactions')).filter(t => t.metadata?.type === OPENING_BALANCE_TYPE && !t.reversalEventId && t.status !== 'void');
    const took = async (date: string, b: { bank: number; loan: number }) => {
      const [entry] = await standing();
      opening = { id: entry.id as string, date, lines: linesOf(b) };
      add(opening.lines);
    };

    const moves: Record<string, () => Promise<void>> = {
      open: async () => {
        const date = day(), b = balances(), was = opening;
        const ok = heard(`brings in ${b.bank} and owes ${b.loan} on ${date}`, await bringIn(date, b));
        assert.equal(ok, !was, `opening balances are brought in once\n${story()}`);
        if (ok) await took(date, b);
      },
      openTwice: async () => {
        if (opening) return;
        const date = day(), two = [balances(), balances()];
        const answers = await Promise.all(two.map(b => bringIn(date, b)));
        const went = answers.map((a, i) => heard(`one of two at once brings in ${two[i].bank} and owes ${two[i].loan} on ${date}`, a));
        assert.equal(went.filter(Boolean).length, 1, `one of the two\n${story()}`);
        await took(date, two[went.indexOf(true)]);
      },
      takeBack: async () => {
        if (!opening) return;
        const was = opening;
        if (await press('takes the opening entry back', 'journal.reverse', { id: was.id, reversalDate: was.date, reason: 'wrong figures' })) { add(was.lines, -1); opening = null; }
      },
      correct: async () => {
        if (!opening) return;
        const was = opening, b = balances(), date = day(), lines = linesOf(b), said = next() < 0.5;
        const ok = await press(`corrects the opening entry to ${b.bank} and ${b.loan} on ${date}${said ? '' : ', without saying what kind of entry it is'}`, 'journal.reverse', {
          id: was.id, reversalDate: was.date, reason: 'wrong figures',
          replacement: { workspaceId: c.id, date, description: 'Opening balances', currency: books, status: 'completed', type: 'actual',
            lines: Object.entries(lines).filter(([, cents]) => cents).map(([accountId, amountCents]) => ({ accountId, amountCents })), ...(said ? { metadata: { type: OPENING_BALANCE_TYPE } } : {}) },
        });
        if (!ok) return;
        add(was.lines, -1);
        assert.equal((await standing()).length, 1, `the corrected entry is still the opening one\n${story()}`);
        await took(date, b);
      },
      trade: async () => {
        const cents = 100 + upTo(9_000), sale = next() < 0.6, date = day();
        const lines: Sums = sale ? { [ids.bank]: cents, [income.id as string]: -cents } : { [cost.id as string]: cents, [ids.bank]: -cents };
        if (await press(`${sale ? 'sells' : 'pays'} ${cents} on ${date}`, 'journal.create', { transaction: { workspaceId: c.id, date, description: sale ? 'Sale' : 'Cost', currency: books, status: 'completed', type: 'actual',
          lines: Object.entries(lines).map(([accountId, amountCents]) => ({ accountId, amountCents })) } })) add(lines);
      },
      project: async () => {
        const name = `Project ${projects += 1}`;
        assert.ok(await press(`opens ${name}`, 'project.create', { name }), story());
        known.set(await c.idOf('projects', name), { name, there: true });
      },
      projectAway: async () => {
        const [id, p] = known.size ? pick([...known]) : ['', null];
        if (!p) return;
        const away = next() < 0.5, ok = await press(`${away ? 'deletes' : 'brings back'} ${p.name}`, away ? 'project.delete' : 'project.restore', { id });
        assert.equal(ok, p.there === away, `a project goes once and comes back once\n${story()}`);
        if (ok) p.there = !away;
      },
      customer: async () => {
        const name = `Customer ${people.size + 1}`;
        assert.ok(await press(`adds ${name}`, 'customer.create', { customer: { name } }), story());
        people.set(await c.idOf('customers', name), { name, owes: 0 });
      },
      rename: async () => {
        const [id, one] = people.size ? pick([...people]) : ['', null];
        if (!one) return;
        const other = pick([...people.values()]).name, name = next() < 0.3 ? other : `${one.name.split(' (')[0]} (${upTo(999)})`;
        const ok = await press(`renames ${one.name} to ${name}`, 'customer.update', { id, data: { name } });
        assert.equal(ok, ![...people].some(([key, p]) => key !== id && p.name === name), `two customers never have one name\n${story()}`);
        if (ok) one.name = name;
      },
      invoice: async () => {
        const one = people.size ? pick([...people.values()]) : null;
        if (!one) return;
        const cents = 100 + upTo(9_000), date = day();
        await c.invoice(`INV-${invoices += 1}`, one.name, date, date, [[String(income.code), cents, { location: 'Lane' }]]);
        steps.push(`invoices ${one.name} for ${cents} on ${date}`);
        one.owes += cents;
        add({ [c.account(c.codeOf('Receivables'))]: cents, [income.id as string]: -cents });
      },
    };
    const often = ['open', 'open', 'openTwice', 'takeBack', 'takeBack', 'correct', 'correct', 'trade', 'project', 'projectAway', 'projectAway', 'customer', 'rename', 'rename', 'invoice', 'invoice'];
    for (let i = 0; i < 36; i += 1) {
      await moves[pick(often)]();
      const tb = await c.report('trial-balance', { asOfDate: '2026-12-31' });
      assert.deepEqual(kept(Object.fromEntries(tb.accounts.map((a: Row) => [a.id, a.debit - a.credit]))), kept(held), `what every account holds\n${story()}`);
      assert.equal((await standing()).length, opening ? 1 : 0, `one opening entry at most\n${story()}`);
      assert.equal((await getDb().collection('workspaces').doc(c.id).get()).data()?.openingBalanceDate, (opening as { date: string } | null)?.date, `the books say they opened on the day of the entry that stands\n${story()}`);
    }
    await reportsAgree({ report: c.report, books, from: '2026-04-01', to: '2026-09-30', story });
    const aged = await c.report('registry/ar-aging-summary', { asOfDate: '2026-12-31' });
    const owed = (aged.rows as Row[]).filter(row => String(row.id).startsWith('party:')).map(row => [String(row.id).slice(6), row.cells.party, row.cells.totalCents]);
    const byId = (list: unknown[][]) => list.sort(([x], [y]) => (String(x) < String(y) ? -1 : 1));
    assert.deepEqual(byId(owed), byId([...people].filter(([, p]) => p.owes).map(([id, p]) => [id, p.name, p.owes])), `each customer once, under the name it has now\n${story()}`);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });

  test('an entry made by hand and called an opening one does not move the day the books opened', async () => {
    const c = await app.company({ name: 'Juniper & Slate by hand', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: { location: { values: ['Lane'] } } });
    if (!(await c.rows('chartAccounts')).some(a => /opening balance/i.test(String(a.name)))) await c.addAccount('3950', 'Opening Balance Equity', 'equity', 'Equity');
    const chart = await c.rows('chartAccounts'), bank = c.account('1010'), equity = chart.find(a => /opening balance/i.test(String(a.name)))!.id as string;
    const opened = async () => (await getDb().collection('workspaces').doc(c.id).get()).data()?.openingBalanceDate;
    const entry = (date: string) => ({ workspaceId: c.id, date, description: 'By hand', currency: 'EUR', status: 'completed', type: 'actual', metadata: { type: OPENING_BALANCE_TYPE },
      lines: [{ accountId: bank, amountCents: 500 }, { accountId: equity, amountCents: -500 }] });
    assert.ok((await c.refused('workspace.openingbalances', { date: '2026-01-01', balances: [{ accountId: bank, amountCents: 9_000 }] })).status < 300);
    assert.ok((await c.refused('journal.create', { transaction: entry('2026-03-03') })).status < 300);
    const [mine] = (await c.rows('transactions')).filter(t => t.description === 'By hand');
    assert.ok((await c.refused('journal.reverse', { id: mine.id, reversalDate: '2026-03-03', reason: 'not needed' })).status < 300);
    assert.equal(await opened(), '2026-01-01');
  });
});
