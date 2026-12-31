/**
 * A group of companies, played (#1659): a parent, a company it owns 70% of, one abroad with books in another currency, and a
 * friend's company outside the group. They sell, spend, lend to each other, charge each other fees, settle, and undo one side
 * or both, on any day of half a year, with the parent's books in USD, EUR, JPY and KWD. After every step the group report of any
 * period must be what the rules say, worked out here a second time from the entries themselves:
 *   each company is its own books; what two companies of the group did with each other is taken out, in the month it was
 *   recorded and in the month it was undone; what the friend owes stays; the other owners have their 30%; the company abroad is
 *   at the closing, average and first rates; every column adds up, and assets are what is owed and owned.
 * What the companies say they owe each other must match side by side too (consolidation.verify), after either side was corrected.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays that one, LF_PLAY_STEPS sets how long, LF_PLAY_STORY=1 tells it.
 */
import { buildGroupSummaryCsvRows } from '../lib/groupSummaryExport';
import { currencyDigits } from '../lib/currencyMinorUnits';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { startCompanies, type Company, type Row } from './helpers/companyJourney';
import { callApi } from './helpers/liveApiServer';
import { dice } from './helpers/dice';

const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 30;
const DIGITS: Record<string, number> = { USD: 2, EUR: 2, JPY: 0, KWD: 3 };
const WORTH: Record<string, number> = { USD: 1, EUR: 1.0837, JPY: 0.006613, KWD: 3.2519 };
const BOOKS = ['USD', 'EUR', 'JPY', 'KWD'];
const TYPICAL: Record<string, number> = { USD: 40_000, EUR: 40_000, JPY: 60_000, KWD: 130_000 };

/** An amount in smallest units at a rate with at most six decimals, to the nearest smallest unit of the other currency, halves upwards. */
function worth(cents: number, rate: number, from: string, to: string): number {
  const top = BigInt(Math.abs(cents)) * BigInt(Math.round(rate * 1e6)) * 10n ** BigInt(DIGITS[to]), below = 1_000_000n * 10n ** BigInt(DIGITS[from]);
  const [whole, rest] = [top / below, 2n * (top % below)];
  const up = cents < 0 ? rest > below : rest >= below;
  return (cents < 0 ? -1 : 1) * Number(up ? whole + 1n : whole);
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Kind = 'income' | 'cogs' | 'expense' | 'cash' | 'lent' | 'owed' | 'shares' | 'capital';
const KINDS: Kind[] = ['income', 'cogs', 'expense', 'cash', 'lent', 'owed', 'shares', 'capital'];
interface Member { c: Company; name: string; currency: string }
/** Amounts: a debit is above zero. `with`: the company of the other side; for `lent` and `owed` whose balance it is. */
interface Entry { of: Member; date: string; amounts: Partial<Record<Kind, number>>; with?: Member }
interface Deal { said: string; date: string; sides: Array<{ id: string; at: Entry; undone?: string }> }

/** A cell of the file as minor units of its currency. */
const readBack = (cell: string, currency: string) => (cell ? Math.round(Number(cell) * 10 ** currencyDigits(currency)) : 0);

describe('a group of companies, played', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, async t => {
    const app = await startCompanies(`group-play-${seed}`); // an owner of their own: a plan has room for ten companies
    t.after(() => app.stop());
    const { next, upTo, pick } = dice(seed);
    const books = BOOKS[(seed - 1) % BOOKS.length], other = pick(BOOKS.filter(x => x !== books));
    const today = new Date().toISOString().slice(0, 10), first = addDays(today, -170);
    const open = async (name: string, currency: string): Promise<Member> => {
      const c = await app.company({ name: `${name} ${seed}`, currency, timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
      await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
      await c.addAccount('6990', 'Office costs', 'expense', 'Operating');
      await c.addAccount('3990', 'Share capital', 'equity', 'Equity');
      await c.addAccount('1790', 'Shares in other companies', 'asset', 'Other Assets');
      return { c, name, currency };
    };
    const parent = await open('Alder Holding', books), daughter = await open('Birch Works', books), abroad = await open('Cedar Overseas', other), friend = await open('Dogwood Friends', books);
    const CODE: Partial<Record<Kind, string>> = { income: '4000', cogs: '5000', expense: '6990', cash: '1010', shares: '1790', capital: '3990' };

    const steps: string[] = [], entries: Entry[] = [], deals: Deal[] = [];
    const story = () => `seed ${seed} (${books}, ${other}):\n  ${steps.join('\n  ')}`;
    let pressed = 0;
    const from = () => ({ 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` });
    const press = async (said: string, of: Member, name: string, input: Row): Promise<Row> => {
      const { status, json } = await callApi(app.base, 'POST', `/api/v1/commands/${name}`, { token: app.token, body: { workspaceId: of.c.id, input }, headers: { 'Idempotency-Key': randomUUID(), ...from() } });
      const answer = json as Row;
      steps.push(`${said}: ${status < 300 ? 'done' : `${status} ${answer?.message ?? answer?.error}`}`);
      assert.ok(status < 300, `${said} should be accepted\n${story()}`);
      return (answer.data ?? answer) as Row;
    };
    const someDay = (after = first) => addDays(after, upTo(Math.round((Date.parse(today) - Date.parse(after)) / 86_400_000) + 1) - 1);
    const write = async (of: Member, date: string, said: string, amounts: Partial<Record<Kind, number>>, accounts: Partial<Record<Kind, string>> = {}, partner?: Member) => {
      await press(`${of.name} ${said} on ${date}`, of, 'journal.create', { transaction: { workspaceId: of.c.id, date, description: said, currency: of.currency, status: 'completed', type: 'actual',
        lines: KINDS.filter(k => amounts[k]).map(k => ({ accountId: accounts[k] ?? of.c.account(CODE[k]!), amountCents: amounts[k] })) } });
      entries.push({ of, date, amounts, ...(partner ? { with: partner } : {}) });
    };
    const amount = (of: Member) => upTo(TYPICAL[of.currency]);

    const scenes: Record<string, () => Promise<void>> = {
      sell: async () => { const of = pick([parent, daughter, abroad]), a = amount(of); await write(of, someDay(), `sells for ${a}`, { income: -a, cash: a }); },
      spend: async () => { const of = pick([parent, daughter, abroad]), a = amount(of), kind = pick(['cogs', 'expense'] as const); await write(of, someDay(), `spends ${a} on ${kind}`, { [kind]: a, cash: -a }); },
      deal: async () => {
        const [source, target] = pick([[parent, daughter], [daughter, parent], [parent, abroad], [abroad, parent], [daughter, abroad], [parent, friend], [friend, daughter]]);
        const fee = next() < 0.5, date = someDay(), sent = amount(source), arrives = source.currency === target.currency ? sent : worth(sent, Number((WORTH[source.currency] / WORTH[target.currency]).toFixed(6)), source.currency, target.currency) || 1;
        const [gives, gets] = fee ? (['income', pick(['cogs', 'expense'] as const)] as const) : (['cash', 'cash'] as const);
        const said = `${source.name} ${fee ? 'charges' : 'lends'} ${target.name} ${sent}${arrives === sent ? '' : ` (${arrives})`} on ${date}`;
        const made = await press(said, source, 'journal.intercompany', { sourceWorkspaceId: source.c.id, targetWorkspaceId: target.c.id, amountCents: sent, ...(source.currency === target.currency ? {} : { targetAmountCents: arrives }), date, sourceAccountId: source.c.account(CODE[gives]!), targetAccountId: target.c.account(CODE[gets]!) });
        const sides = [{ id: String(made.sourceTxId), at: { of: source, with: target, date, amounts: { lent: sent, [gives]: -sent } } }, { id: String(made.targetTxId), at: { of: target, with: source, date, amounts: { owed: -arrives, [gets]: arrives } } }];
        for (const side of sides) entries.push(side.at);
        deals.push({ said, date, sides });
      },
      undo: async () => {
        const deal = pick(deals.filter(d => d.sides.some(s => !s.undone)));
        if (!deal) return;
        const day = someDay(deal.date), left = deal.sides.filter(s => !s.undone);
        for (const side of next() < 0.6 ? left : [pick(left)]) {
          await press(`${side.at.of.name} undoes on ${day}: ${deal.said}`, side.at.of, 'journal.reverse', { id: side.id, reversalDate: day });
          side.undone = day;
          entries.push({ ...side.at, date: day, amounts: Object.fromEntries(Object.entries(side.at.amounts).map(([k, v]) => [k, -v])) });
        }
      },
      // one side was written with a wrong amount: its correction stands in its place, and the other side still belongs to it
      correct: async () => {
        const deal = pick(deals.filter(d => d.sides.some(s => !s.undone)));
        if (!deal) return;
        const side = pick(deal.sides.filter(s => !s.undone)), { of } = side.at, day = side.at.date, a = next() < 0.4 ? amount(of) : Math.abs(side.at.amounts.lent ?? side.at.amounts.owed ?? 0);
        const stored = (await app.db.collection('transactions').doc(side.id).get()).data() as Row;
        const names = new Map((await of.c.rows('chartAccounts')).map(x => [x.id, x.name]));
        const lines = stored.lines.map((l: Row) => ({ accountId: l.accountId, accountName: names.get(l.accountId), amountCents: Math.sign(l.amountCents) * a }));
        const made = await press(`${of.name} corrects to ${a}: ${deal.said}`, of, 'journal.reverse', { id: side.id, reversalDate: day, replacement: { date: day, description: stored.description, currency: of.currency, lines } });
        const amounts = Object.fromEntries(Object.entries(side.at.amounts).map(([k, v]) => [k, Math.sign(v) * a]));
        entries.push({ ...side.at, amounts: Object.fromEntries(Object.entries(side.at.amounts).map(([k, v]) => [k, -v])) });
        side.id = String(made.replacement.id);
        side.at = { ...side.at, amounts };
        entries.push(side.at);
      },
      settle: async () => {
        const [lender, borrower] = pick([[parent, daughter], [daughter, parent], [parent, abroad], [parent, friend]]);
        const clearing = async (of: Member, partner: Member, type: string) => (await of.c.rows('chartAccounts')).find(a => a.role === 'intercompany' && a.type === type && a.intercompanyPartnerId === partner.c.id)?.id as string | undefined;
        const [lent, owed] = [await clearing(lender, borrower, 'asset'), await clearing(borrower, lender, 'liability')], date = someDay(), a = amount(lender);
        if (!lent || !owed) return;
        await write(lender, date, `is paid ${a} by ${borrower.name}`, { cash: a, lent: -a }, { lent }, borrower);
        const b = lender.currency === borrower.currency ? a : amount(borrower);
        await write(borrower, date, `pays ${b} to ${lender.name}`, { owed: b, cash: -b }, { owed }, lender);
      },
    };
    const often = ['sell', 'sell', 'spend', 'spend', 'deal', 'deal', 'deal', 'undo', 'undo', 'correct', 'correct', 'settle'];

    // the parent pays for its shares on the first days; what the daughter was worth on the day it was bought is known
    const bought = pick([addDays(first, 1), addDays(first, 60)]);
    for (const of of [parent, daughter, abroad, friend]) { const a = 5 * TYPICAL[of.currency]; await write(of, first, `starts with ${a}`, { cash: a, capital: -a }); }
    const paid = 3 * TYPICAL[books] + upTo(TYPICAL[books]);
    await write(parent, bought, `buys 70% of ${daughter.name} for ${paid}`, { shares: paid, cash: -paid });
    const group = async (name: string, members: Member[]) => {
      const { status, json } = await callApi(app.base, 'POST', '/api/v1/account/groups', { token: app.token, headers: from(), body: { name, workspaceIds: members.map(m => m.c.id), parentId: parent.c.id, ownership: { [daughter.c.id]: 70 }, investments: { [daughter.c.id]: parent.c.account('1790') }, acquired: { [daughter.c.id]: bought } } });
      assert.equal(status, 201, JSON.stringify(json));
      return { id: String((json as Row).group.id), members };
    };
    const groups = [await group('At home', [parent, daughter]), await group('Everybody', [parent, daughter, abroad])];

    const sumOf = (of: Member, kinds: Kind[], start: string, end: string, which: (e: Entry) => boolean = () => true) => entries.filter(e => e.of === of && e.date >= start && e.date <= end && which(e)).reduce((s, e) => s + kinds.reduce((x, k) => x + (e.amounts[k] ?? 0), 0), 0) || 0;
    const holds = async () => {
      const { id, members } = pick(groups), [a, b] = [someDay(), someDay()].sort((x, y) => (x < y ? -1 : 1));
      const month = pick([0, 1, 2, 3, 4]), monthStart = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - month, 1)).toISOString().slice(0, 10);
      const [start, end] = next() < 0.5 ? [a, b] : [monthStart, addDays(new Date(Date.UTC(Number(monthStart.slice(0, 4)), Number(monthStart.slice(5, 7)), 1)).toISOString().slice(0, 10), -1)];
      const usual = WORTH[other] / WORTH[books], some = () => Number((usual * (0.9 + next() * 0.2)).toFixed(usual < 0.1 ? 6 : 4));
      const rates = { closing: some(), average: some(), historical: some() };
      const said = `the group ${members.map(m => m.name).join(', ')} from ${start} to ${end}${members.includes(abroad) ? ` at ${JSON.stringify(rates)}` : ''}`;
      const { status, json } = await callApi(app.base, 'GET', `/api/v1/reports/group-summary?${new URLSearchParams({ groupId: id, startDate: start, endDate: end, detail: 'accounts', ...(members.includes(abroad) ? { reportCurrency: books, rates: JSON.stringify({ [other]: rates }) } : {}) })}`, { token: app.token, headers: from() });
      assert.equal(status, 200, `${said} ${JSON.stringify(json).slice(0, 300)}\n${story()}`);
      const report = json as Row, total = report.total as Row;
      const joined = (m: Member, day: string) => m !== daughter || day > bought;
      const inGroup = (m: Member) => members.includes(m) && (m !== daughter || end >= bought);
      const expected: Row = { income: 0, cogs: 0, expense: 0, netIncome: 0, totalAssets: 0, totalLiabilities: 0, totalEquity: 0, otherOwners: { equity: 0, netIncome: 0 } };
      let worthThen = 0;
      members.forEach((m, i) => {
        const at = (rate: keyof typeof rates, cents: number) => (m.currency === books ? cents : worth(cents, rates[rate], m.currency, books));
        const [here, since] = [inGroup(m), m === daughter && bought >= start ? addDays(bought, 1) : start];
        const pl = (kind: Kind, sign: number) => (here ? sign * sumOf(m, [kind], since, end) : 0) || 0;
        const own = { income: pl('income', -1), cogs: pl('cogs', 1), expense: pl('expense', 1) };
        const assets = here ? sumOf(m, ['cash', 'lent', 'shares'], first, end) : 0, liabilities = here ? -sumOf(m, ['owed'], first, end) || 0 : 0;
        const its = report.members[i] as Row;
        assert.deepEqual([its.income, its.cogs, its.expense, its.netIncome, its.totalAssets, its.totalLiabilities, its.totalEquity], [own.income, own.cogs, own.expense, own.income - own.cogs - own.expense, assets, liabilities, assets - liabilities], `${m.name} in ${said}\n${story()}`);
        // taken out: what it did with a company of the group while both were in it, and what they owe each other on the last day
        const inside = (kind: Kind, sign: number) => sign * sumOf(m, [kind], since, end, e => Boolean(e.with && members.includes(e.with) && here && joined(e.with, e.date) && joined(m, e.date))) || 0;
        const out = (kind: Kind, sign: number) => (here ? sign * sumOf(m, [kind], first, end, e => Boolean(e.with && inGroup(e.with))) : 0) || 0;
        const [income, cogs, expense] = [at('average', own.income), at('average', own.cogs), at('average', own.expense)], profit = income - cogs - expense;
        expected.income += income - at('average', inside('income', -1));
        expected.cogs += cogs - at('average', inside('cogs', 1));
        expected.expense += expense - at('average', inside('expense', 1));
        expected.netIncome += profit;
        expected.totalAssets += at('closing', assets) - at('closing', out('lent', 1));
        expected.totalLiabilities += at('closing', liabilities) - at('closing', out('owed', -1));
        if (m === daughter && here) {
          expected.otherOwners = { equity: worth((assets - liabilities) * 30, 0.01, books, books), netIncome: worth(profit * 30, 0.01, books, books) };
          worthThen = worth(-sumOf(m, ['income', 'cogs', 'expense', 'capital'], first, bought) * 70, 0.01, books, books);
        }
      });
      // the shares give way to what was paid above the daughter's worth on the day it was bought
      if (end >= bought) expected.totalAssets += Math.max(0, paid - worthThen) - paid;
      expected.totalEquity = expected.totalAssets - expected.totalLiabilities;
      expected.netIncome -= Number(total.eliminated?.profitDifference ?? 0);
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k => [k, total[k]])), expected, `the total of ${said}\n${story()}`);
      for (const row of [...report.members.map((m: Row) => m.translated ?? m), total]) {
        assert.equal(row.grossProfit, row.income - row.cogs, `gross profit in ${said}\n${story()}`);
        assert.equal(row.netIncome, row.grossProfit - row.expense, `the column adds up in ${said}\n${story()}`);
        assert.equal(row.totalAssets, row.totalLiabilities + row.totalEquity, `assets are what is owed and owned in ${said}\n${story()}`);
      }
      // the list of what the two companies recorded with each other: a half stands with its other half, or is named with why not
      const sides = { matched: 0, unmatched: 0 };
      for (const deal of deals.filter(d => d.date >= start && d.date <= end)) for (const side of deal.sides) {
        const stands = (x: typeof side) => !(x.undone && x.undone <= end), cents = (x: typeof side) => Math.abs(x.at.amounts.lent ?? x.at.amounts.owed ?? 0);
        if (!members.includes(side.at.of) || !stands(side)) continue;
        const across = deal.sides.find(x => x !== side)!, met = members.includes(across.at.of) && stands(across), lender = side.at.amounts.lent !== undefined;
        const agree = met && (side.at.of.currency !== across.at.of.currency || cents(side) === cents(across));
        if (agree ? lender : !met || lender) sides[agree ? 'matched' : 'unmatched'] += 1;
      }
      assert.deepEqual({ matched: report.intercompany.matched, unmatched: report.intercompany.unmatched.length }, sides, `the halves in ${said}\n${story()}`);
      // the file: every column of figures reads back as the report's own, and what is taken out explains the total
      const { rows: file } = buildGroupSummaryCsvRows(report as never);
      const cell = (label: string, column: number) => { const row = file.find(r => r[0] === label); return row ? readBack(row[column], file[0][column]) : 0; };
      const last = members.length + 1, sumOfMembers = (label: string) => members.reduce((sum, _m, i) => sum + cell(label, i + 1), 0);
      const ofTotal = (label: string) => cell(label, last);
      const inFile = `the file of ${said}\n${story()}`;
      assert.deepEqual([ofTotal('Net income'), ofTotal('Total assets'), ofTotal('of which net income of other owners')], [total.netIncome, total.totalAssets, total.otherOwners.netIncome], inFile);
      assert.equal(sumOfMembers('Income') - ofTotal('Taken out: income from each other'), total.income, inFile);
      assert.equal(sumOfMembers('Total assets') - ofTotal('Taken out: what the companies are owed by each other') - ofTotal("Taken out: the parent's investment in the companies") + ofTotal('Goodwill kept in the total (a book-value estimate)'), total.totalAssets, inFile);
      assert.equal(sumOfMembers('Total liabilities') - ofTotal('Taken out: what the companies owe each other'), total.totalLiabilities, inFile);
      const { groupExplanation } = await import('../server/reports/groupReport');
      const explained = await groupExplanation(app.db, { uid: app.owner, groupId: id, startDate: start, endDate: end, ...(members.includes(abroad) ? { reportCurrency: books, rates: { [other]: rates } } : {}) });
      assert.equal(explained.conclusionWithheld, false, `the explanation of ${said}: ${explained.note} ${JSON.stringify(explained.reconciliation.checks)}\n${story()}`);
    };

    /** What two companies recorded with each other, side by side, on some day. */
    const sidesMeet = async () => {
      const { members } = pick(groups), asOfDate = someDay(), rate = Number((WORTH[other] / WORTH[books]).toFixed(6));
      const report = (await press(`the sides are compared as of ${asOfDate} for ${members.map(m => m.name).join(', ')}`, parent, 'consolidation.verify', { entityWorkspaceIds: members.map(m => m.c.id), asOfDate, reportingCurrency: books, exchangeRates: { [other]: rate }, fetchRates: false })).report as Row;
      const expected = { matchedCount: 0, discrepancyCount: 0, totalEliminatedCents: 0, totalDiscrepancyCents: 0 };
      for (const { date, sides } of deals) {
        if (date > asOfDate) continue;
        const live = sides.filter(s => members.includes(s.at.of) && !(s.undone && s.undone <= asOfDate));
        if (!live.length) continue;
        const [lent, owed] = [live.find(s => s.at.amounts.lent !== undefined), live.find(s => s.at.amounts.owed !== undefined)].map(s => (s ? { of: s.at.of, cents: Math.abs(s.at.amounts.lent ?? s.at.amounts.owed ?? 0) } : undefined));
        const inBooks = (side: typeof lent) => (!side ? 0 : side.of.currency === books ? side.cents : worth(side.cents, rate, side.of.currency, books));
        const apart = Math.abs(inBooks(lent) - inBooks(owed));
        if (lent && owed && apart === 0) { expected.matchedCount += 1; expected.totalEliminatedCents += inBooks(lent); }
        else { expected.discrepancyCount += 1; expected.totalDiscrepancyCents += apart; }
      }
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k => [k, report[k]])), expected, `the two sides as of ${asOfDate}\n${story()}`);
    };

    for (let i = 0; i < 4; i += 1) await scenes.sell();
    await holds();
    for (let i = 0; i < STEPS; i += 1) { await scenes[pick(often)](); await holds(); await sidesMeet(); }
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
