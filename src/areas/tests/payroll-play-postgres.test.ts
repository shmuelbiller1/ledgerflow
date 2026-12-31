/**
 * Payroll played in a random order against the real program (#1659 has no part for it): people on every pay schedule, paid a
 * salary or by the hour, contractors, deductions and garnishments, in three branches; runs of one schedule or of everyone,
 * prepared by an accountant and approved, sent back or withdrawn, a second run on one day, runs undone, a year that ends;
 * raises, moves and leavers in between; the pay on the bank's list matched and agreed with a statement; the taxes paid over.
 * The play works out each person's pay itself, from the rules, and never asks the program for it. Only the federal income
 * tax is taken from the run (its tables have their own test, us-federal-payroll-golden): here the same pay must give the
 * same tax. After every step: the books hold what was paid, by branch; a run is refused exactly when the rules say so; time
 * is paid once; no bank line is matched to an entry that no longer counts.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { contractorsToReport, yearToDate } from '../areas/payroll/domain/payRunPosting';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';
import { reportsAgree } from './helpers/reportsAgree';

const BRANCHES = ['Harbour', 'Hill', 'Station'];
const PERIODS = { Weekly: 52, 'Bi-Weekly': 26, 'Semi-Monthly': 24, Monthly: 12 } as const;
type Schedule = keyof typeof PERIODS;
const SCHEDULES = Object.keys(PERIODS) as Schedule[];
/** parts of 100,000 of the pay; the wage base in cents (docs of each state's estimate are in payroll-engine.ts) */
const STATES: Record<string, { tax: number; suta: number; base: number; city?: [string, number] }> = {
  NY: { tax: 6500, suta: 2700, base: 1_280_000, city: ['NYC', 3876] }, CA: { tax: 8000, suta: 3400, base: 700_000 }, TX: { tax: 0, suta: 2700, base: 900_000 }, IL: { tax: 4950, suta: 3100, base: 1_359_000 },
};
/** the Social Security wage base of the year (SSA) */
const SS_BASE: Record<string, number> = { 2025: 17_610_000, 2026: 18_450_000 };
/** Part of an amount, in 100,000ths, to the nearest cent, a half cent up: whole numbers only. */
const part = (cents: number, of100000: number) => Number((BigInt(cents) * BigInt(of100000) * 2n + 100_000n) / 200_000n);
const share = (cents: number, by: number) => Number((BigInt(cents) * 2n + BigInt(by)) / (2n * BigInt(by)));

interface Person { id: string; name: string; salary: number; schedule: Schedule; contractor: boolean; hourly: boolean; rate: number; time?: string; branch: string; state: string; city: boolean; left: boolean; filing: string; deductions: Row[] }
interface Pay { id: string; gross: number; wages: number; deducted: number; withheld: number; employer: number; net: number; contractor: boolean; branch: string; minutes?: number; time?: string[] }
interface Run { id: string; date: string; status: string; again: boolean; pays: Pay[]; basis: Map<string, number>; order: number; entry?: string; line?: string; agreed?: boolean }
interface Time { id: string; person: string; date: string; minutes: number; paid?: string }

describe('payroll in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('payroll-play'); });
  afterEach(async () => { await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const steps: string[] = [];
    const story = () => `seed ${seed}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: 'Bramble & Quill', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    for (const [code, name, type, category] of [['1015', 'Pay account', 'asset', 'Cash'], ['6710', 'Pay of the staff', 'expense', 'Operating Expense'], ['6720', 'Taxes on pay', 'expense', 'Operating Expense'], ['2710', 'Owed on pay', 'liability', 'Current Liability']]) await c.addAccount(code, name, type, category);
    const accounts = { bankAccountId: c.account('1015'), wagesAccountId: c.account('6710'), taxExpenseAccountId: c.account('6720'), liabilitiesAccountId: c.account('2710') };
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for one person
    const desk = await c.colleague('desk'), cook = await c.colleague('cook'), waiter = await c.colleague('waiter');
    await c.run('workspace.updaterole', { targetUid: desk.uid, role: 'accountant' });
    await c.run('payroll.posting', { enabled: true });
    let approval = next() < 0.6;
    await c.run('payroll.approval', { required: approval });

    const people: Person[] = [], runs: Run[] = [], times: Time[] = [];
    const paidOver: Record<string, number> = {}, agreedNet = { cents: 0 };
    let made = 0, order = 0;
    const DAYS = ['01', '08', '15', '22', '28'];
    const calendar = ['2025', '2026'].flatMap(y => Array.from({ length: 12 }, (_, m) => DAYS.map(d => `${y}-${String(m + 1).padStart(2, '0')}-${d}`)).flat()).filter(d => d <= '2026-12-28');
    let at = calendar.indexOf('2025-08-01') + upTo(20);

    const hire = async (hourly?: { uid: string }) => {
      // a few hours at a fixed deduction can leave less than the taxes; payroll-deductions.test.tsx has that
      const fixed = () => !hourly && next() < 0.5;
      const id = `${c.id}_e${++made}`, contractor = !hourly && next() < 0.2;
      const person: Person = {
        id, name: `Person ${String(made).padStart(2, '0')}`, salary: pick([3_100_000, 5_250_007, 9_600_000, 24_000_001, 61_000_000]) + upTo(9_999), schedule: pick(SCHEDULES), contractor, hourly: Boolean(hourly), rate: 1_550 + upTo(4_000),
        time: hourly?.uid, branch: pick([...BRANCHES, BRANCHES[0]]), state: pick(Object.keys(STATES)), city: next() < 0.5, left: false, filing: pick(['Single', 'Married', 'Head of Household']),
        deductions: contractor ? [] : [
          ...(next() < 0.4 ? [{ id: 'k', name: 'Pension', kind: 'pre_tax', ...(fixed() ? { amountCents: 1_000 + upTo(5_000) } : { percent: pick([3, 4.5, 7.25]) }) }] : []),
          ...(next() < 0.3 ? [{ id: 'h', name: 'Health', kind: 'pre_tax', ...(fixed() ? { amountCents: 500 + upTo(4_000) } : { percent: pick([2, 5.5]) }), ficaExempt: true }] : []),
          ...(next() < 0.3 ? [{ id: 'g', name: 'Court order', kind: 'garnishment', ...(fixed() ? { amountCents: 2_000 + upTo(9_000) } : { percent: pick([10, 40]) }), ...(next() < 0.5 ? { maxPercent: 15 } : {}) }] : []),
          ...(next() < 0.3 ? [{ id: 'u', name: 'Union', kind: 'post_tax', percent: 1.5 }] : []),
        ],
      };
      await c.run('employee.create', { id, name: person.name, salaryCents: person.salary, payFrequency: person.schedule, filingStatus: person.filing, workerType: contractor ? 'contractor' : 'employee', state: person.state, ...(person.city && STATES[person.state].city ? { localTaxCode: STATES[person.state].city![0] } : {}) });
      await c.run('employee.update', { id, dimensions: { location: person.branch }, deductions: person.deductions, ...(hourly ? { payType: 'hourly', hourlyRateCents: person.rate, timeUid: hourly.uid } : {}) });
      people.push(person);
      steps.push(`${person.name}: ${contractor ? 'contractor' : hourly ? `${person.rate} an hour` : 'salary'} ${person.salary}, ${person.schedule}, ${person.state}${person.city ? ' (city)' : ''}, ${person.branch}, ${JSON.stringify(person.deductions.map(d => [d.id, d.percent ?? d.amountCents]))}`);
    };

    // ------------------------------------------------------------------ the second calculation
    const standing = () => runs.filter(r => r.status === 'processed');
    /** What a person earned this year that counts for the taxes with a ceiling. */
    const earned = (id: string, date: string) => standing().filter(r => r.date.slice(0, 4) === date.slice(0, 4) && r.date <= date).flatMap(r => r.pays).filter(p => p.id === id && !p.contractor).reduce((sum, p) => sum + p.wages, 0);
    const freeTime = (p: Person, date: string) => times.filter(t => t.person === p.time && !t.paid && t.date <= date);
    const federal = new Map<string, number>();
    const payOf = (p: Person, date: string, line: Row): Pay => {
      const time = p.hourly ? freeTime(p, date) : [], minutes = time.reduce((sum, t) => sum + t.minutes, 0);
      const gross = p.hourly ? share(minutes * p.rate, 60) : share(p.salary, PERIODS[p.schedule]);
      const base = { id: p.id, gross, contractor: p.contractor, branch: p.branch, ...(p.hourly ? { minutes, time: time.map(t => t.id) } : {}) };
      if (p.contractor) return { ...base, wages: 0, deducted: 0, withheld: 0, employer: 0, net: gross };
      const of = (d: Row, from: number): number => (d.percent === undefined ? d.amountCents : part(from, Math.round(d.percent * 1000)));
      const before = p.deductions.filter(d => d.kind === 'pre_tax').map(d => ({ d, cents: of(d, gross) }));
      const pre = before.reduce((sum, x) => sum + x.cents, 0), wages = gross - before.filter(x => x.d.ficaExempt).reduce((sum, x) => sum + x.cents, 0), taxed = gross - pre;
      const had = earned(p.id, date), year = date.slice(0, 4), state = STATES[p.state];
      const upToBase = (ceiling: number) => Math.max(0, Math.min(wages, ceiling - had));
      const social = part(upToBase(SS_BASE[year]), 6200), medicare = part(wages, 1450), more = part(Math.max(0, had + wages - Math.max(had, 20_000_000)), 900);
      const income = Number(line.taxes.federalCents), key = [taxed, p.schedule, p.filing, year].join('|');
      assert.ok(Number.isSafeInteger(income) && income >= 0 && income < Math.max(1, taxed), `the income tax of ${p.name} is ${income} on ${taxed}\n${story()}`);
      assert.equal(federal.get(key) ?? income, income, `the same pay, the same income tax\n${story()}`);
      federal.set(key, income);
      const withheld = social + medicare + more + income + part(taxed, state.tax) + (p.city && state.city ? part(taxed, state.city[1]) : 0);
      const employer = social + medicare + part(upToBase(700_000), 600) + part(upToBase(state.base), state.suta);
      let left = gross - pre - withheld, after = 0;
      for (const kind of ['garnishment', 'post_tax']) for (const d of p.deductions.filter(x => x.kind === kind)) {
        const could = gross - withheld;
        const cents = Math.min(left, kind === 'garnishment' ? Math.min(of(d, could), Math.floor(could * (d.maxPercent ?? 25) / 100)) : of(d, gross));
        left -= cents; after += cents;
      }
      return { ...base, wages, deducted: pre + after, withheld, employer, net: left };
    };
    const inRun = (date: string, schedule: string) => people.filter(p => !p.left && (schedule === 'all' || p.schedule === schedule) && (!p.hourly || freeTime(p, date).length > 0));
    const shares = (a: Array<{ id: string }>, b: Array<{ id: string }>) => a.some(x => b.some(y => y.id === x.id));
    const taxedIn = (r: Run) => r.pays.filter(p => !p.contractor);
    /** A run dated before one that stands, this year, for one of the same people. */
    const under = (date: string, whom: Array<{ id: string }>) => standing().some(r => r.date.slice(0, 4) === date.slice(0, 4) && r.date > date && shares(taxedIn(r), whom));
    const sameDay = (date: string, whom: Array<{ id: string }>, except?: Run) => runs.some(r => r !== except && ['processed', 'awaiting_approval'].includes(r.status) && r.date === date && shares(r.pays, whom));

    // ------------------------------------------------------------------ what must hold after every step
    const holds = async () => {
      const [entries, rows, lines, clock] = await Promise.all([c.rows('transactions'), c.rows('payRuns'), c.rows('bankLines'), c.rows('documents')]);
      const held: Record<string, number> = {}, should: Record<string, number> = {};
      const put = (sums: Record<string, number>, key: string, cents: number) => { sums[key] = (sums[key] ?? 0) + cents; };
      for (const [name, code] of [['pay', '6710'], ['taxes', '6720'], ['bank', '1015'], ['owed', '2710']] as const) {
        for (const t of entries.filter(x => x.status !== 'void')) for (const l of t.lines as Row[]) if (l.accountId === c.account(code)) put(held, `${name} ${l.dimensions?.location}`, l.amountCents);
      }
      for (const r of standing()) for (const p of r.pays) {
        put(should, `pay ${p.branch}`, p.gross); put(should, `taxes ${p.branch}`, p.employer); put(should, `bank ${p.branch}`, -p.net); put(should, `owed ${p.branch}`, -(p.withheld + p.employer + p.deducted));
      }
      for (const [branch, cents] of Object.entries(paidOver)) { put(should, `owed ${branch}`, cents); put(should, `bank ${branch}`, -cents); }
      const some = (sums: Record<string, number>) => Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => a.localeCompare(b)));
      assert.deepEqual(some(held), some(should), `the books hold what was paid\n${story()}`);
      assert.deepEqual(rows.map(r => [r.id, r.status]).sort(), runs.map(r => [r.id, r.status]).sort(), `the runs\n${story()}`);
      for (const t of times) assert.equal((clock.find(d => d.id === t.id) as Row).paidRunId ?? undefined, t.paid, `the time of ${t.date} is paid once\n${story()}`);
      const counts = new Map(entries.map(e => [e.id, e.status !== 'void']));
      for (const l of lines) {
        const run = runs.find(r => r.line === l.id);
        assert.equal(l.status, run ? 'matched' : 'pending', `line ${l.description}\n${story()}`);
        if (run) assert.ok(counts.get(l.matchedTransactionId), `line ${l.description} is matched to an entry that counts\n${story()}`);
      }
      const onStatements = new Set((await c.rows('reconciliations')).flatMap(r => r.reconciledTransactionIds as string[]));
      const agreed = entries.filter(e => onStatements.has(e.id) && e.status !== 'void').flatMap(e => e.lines as Row[]).filter(l => l.accountId === accounts.bankAccountId);
      assert.equal(agreed.reduce((sum, l) => sum + l.amountCents, 0), agreedNet.cents, `the finished statements still add up\n${story()}`);
    };

    // ------------------------------------------------------------------ the steps
    const prepare = async () => {
      const date = next() < 0.75 ? calendar[Math.min(calendar.length - 1, at += upTo(4))] : calendar[Math.max(0, at - upTo(12))];
      const schedule = next() < 0.5 ? 'all' : pick(SCHEDULES), again = next() < 0.25, by = next() < 0.5 ? desk.token : app.token;
      const whom = inRun(date, schedule), taxed = whom.filter(p => !p.contractor);
      const why = whom.length === 0 ? 'nobody to pay' : under(date, taxed) ? 'a later run stands' : sameDay(date, whom) && !again ? 'paid that day already' : '';
      const waits = approval && by === desk.token;
      const answer = await c.refused('payroll.run', { date, schedule, again, ...accounts }, by);
      steps.push(`run of ${date}, ${schedule}${again ? ', again' : ''}, by ${by === desk.token ? 'the desk' : 'the owner'}: ${answer.status}${why ? ` (${why})` : ''}`);
      assert.equal(answer.status < 300, !why, `${JSON.stringify(answer.body)}\n${story()}`);
      if (why) return;
      const data = answer.body.data as Row, row = (await c.rows('payRuns')).find(r => r.id === data.payRunId) as Row;
      const lines = new Map((row.employees as Row[]).map(l => [l.employeeId, l]));
      assert.deepEqual([...lines.keys()].sort(), whom.map(p => p.id).sort(), `who is paid\n${story()}`);
      const pays = whom.map(p => payOf(p, date, lines.get(p.id) as Row));
      for (const p of pays) {
        const l = lines.get(p.id) as Row;
        assert.deepEqual({ gross: l.grossCents, deducted: l.deductionsCents, withheld: l.withheldCents, employer: l.employerTaxCents, net: l.netCents, wages: l.ficaWagesCents ?? 0, minutes: l.minutes }, { gross: p.gross, deducted: p.deducted, withheld: p.withheld, employer: p.employer, net: p.net, wages: p.wages, minutes: p.minutes }, `the pay of ${people.find(x => x.id === p.id)!.name}\n${story()}`);
      }
      const run: Run = { id: row.id, date, status: waits ? 'awaiting_approval' : 'processed', again, pays, basis: new Map(pays.filter(p => !p.contractor).map(p => [p.id, earned(p.id, date)])), order: ++order, entry: row.transactionId };
      for (const p of pays) for (const id of p.time ?? []) times.find(t => t.id === id)!.paid = run.id;
      runs.push(run);
    };
    const free = (r: Run) => { for (const t of times) if (t.paid === r.id) t.paid = undefined; };
    const decide = async () => {
      const waiting = runs.filter(r => r.status === 'awaiting_approval');
      if (!waiting.length) return;
      const run = pick(waiting), what = pick(['approve', 'approve', 'approve', 'reject', 'undo']);
      if (what !== 'approve') {
        await c.run(`payroll.${what}`, { payRunId: run.id }, what === 'undo' ? desk.token : undefined);
        run.status = what === 'undo' ? 'withdrawn' : 'rejected'; free(run);
        steps.push(`${what} the waiting run of ${run.date}`);
        return;
      }
      const why = under(run.date, taxedIn(run)) ? 'a later run stands' : taxedIn(run).some(p => earned(p.id, run.date) !== run.basis.get(p.id)) ? 'pay was posted since' : sameDay(run.date, run.pays, run) && !run.again ? 'paid that day already' : '';
      const answer = await c.refused('payroll.approve', { payRunId: run.id });
      steps.push(`approve the run of ${run.date}: ${answer.status}${why ? ` (${why})` : ''}`);
      assert.equal(answer.status < 300, !why, `${JSON.stringify(answer.body)}\n${story()}`);
      if (!why) { run.status = 'processed'; run.order = ++order; run.entry = answer.body.data.transactionId; }
    };
    const undo = async () => {
      if (!standing().length) return;
      const run = pick(standing());
      const why = standing().some(r => r !== run && r.date.slice(0, 4) === run.date.slice(0, 4) && (r.date > run.date || (r.date === run.date && r.order > run.order)) && shares(taxedIn(r), taxedIn(run))) ? 'a later run stands' : '';
      const answer = await c.refused('payroll.undo', { payRunId: run.id });
      steps.push(`undo the run of ${run.date}${run.agreed ? ', on a statement' : run.line ? ', at the bank' : ''}: ${answer.status}${why ? ` (${why})` : ''}`);
      assert.equal(answer.status < 300, !why, `${JSON.stringify(answer.body)}\n${story()}`);
      if (why) return;
      run.status = 'undone'; free(run);
      if (!run.agreed) run.line = undefined;
    };
    const change = async () => {
      const p = pick(people.filter(x => !x.left));
      if (!p) return;
      const what = pick(['raise', 'move', 'schedule', 'leave']);
      if (what === 'raise') p.salary += upTo(900_000);
      if (what === 'move') p.branch = pick(BRANCHES);
      if (what === 'schedule') p.schedule = pick(SCHEDULES);
      if (what === 'leave') { if (people.filter(x => !x.left).length < 4) return; p.left = true; }
      await c.run('employee.update', { id: p.id, salaryCents: p.salary, payFrequency: p.schedule, dimensions: { location: p.branch }, status: p.left ? 'Terminated' : 'Active' });
      steps.push(`${p.name}: ${what} (${p.salary}, ${p.schedule}, ${p.branch})`);
    };
    const work = async () => {
      const who = pick([cook, waiter]), date = calendar[Math.max(0, at - upTo(5) + 2)] ?? calendar[at], minutes = 60 + upTo(2_000) % 1_200;
      const { id } = await c.run('time.log', { entry: { date, minutes, description: 'Shift' } }, who.token);
      await c.run('time.move', { entryIds: [id], to: 'submitted' }, who.token);
      await c.run('time.move', { entryIds: [id], to: 'approved' });
      times.push({ id, person: who.uid, date, minutes });
      steps.push(`${minutes} minutes on ${date} by ${who === cook ? 'the cook' : 'the waiter'}`);
      const paid = times.find(t => t.paid);
      if (paid) assert.ok((await c.refused('time.move', { entryIds: [paid.id], to: 'open' })).status >= 400, `time that is paid stays as it is\n${story()}`);
    };
    const netOf = (r: Run) => r.pays.reduce((sum, p) => sum + p.net, 0);
    let listed = 0;
    const atBank = async () => {
      const waiting = standing().filter(r => !r.line);
      if (!waiting.length) return;
      const run = pick(waiting), id = `${c.id}_l${++listed}`;
      await c.run('journal.bulk', { bankLines: [{ id, date: run.date, description: `PAY ${listed}`, amountCents: -netOf(run), status: 'pending', accountId: accounts.bankAccountId }] });
      const [entry, line] = [(await c.rows('transactions')).find(t => t.id === run.entry) as Row, (await c.rows('bankLines')).find(l => l.id === id) as Row];
      assert.ok(entry && line);
      await c.run('reconciliations.bankline', { id, data: { status: 'matched', matchedTransactionId: run.entry } });
      run.line = id;
      steps.push(`the pay of ${run.date} is on the bank's list`);
    };
    let agreedTo = '';
    const agree = async () => {
      const day = calendar[at], entries = (await c.rows('transactions')).filter(t => t.status !== 'void' && String(t.date) <= day && t.lines.some((l: Row) => l.accountId === accounts.bankAccountId));
      const before = new Set((await c.rows('reconciliations')).flatMap(r => r.reconciledTransactionIds as string[]));
      const ticked = entries.filter(t => !before.has(t.id));
      if (!ticked.length || day <= agreedTo) return;
      agreedNet.cents += ticked.flatMap(t => t.lines as Row[]).filter(l => l.accountId === accounts.bankAccountId).reduce((sum, l) => sum + l.amountCents, 0);
      await c.run('reconciliations.complete', { accountId: accounts.bankAccountId, statementDate: day, statementBalanceCents: agreedNet.cents, reconciledTransactionIds: ticked.map(t => t.id) });
      agreedTo = day;
      for (const r of standing()) if (ticked.some(t => t.id === r.entry)) r.agreed = true;
      steps.push(`the bank's statement of ${day} agrees (${ticked.length} entries)`);
    };
    const payOver = async () => {
      const branch = pick(BRANCHES), owed = standing().flatMap(r => r.pays).filter(p => p.branch === branch).reduce((sum, p) => sum + p.withheld + p.employer + p.deducted, 0) - (paidOver[branch] ?? 0);
      if (owed <= 1) return;
      const cents = next() < 0.5 ? owed : upTo(owed);
      await c.entry(calendar[at], `Taxes of ${branch} paid over`, [['2710', cents, { location: branch }], ['1015', -cents, { location: branch }]]);
      paidOver[branch] = (paidOver[branch] ?? 0) + cents;
      steps.push(`${cents} paid over for ${branch}`);
    };

    await hire(cook); await hire(waiter);
    for (let i = 0; i < 4; i++) await hire();
    for (let i = 0; i < 34; i++) {
      const roll = next();
      if (roll < 0.36) await prepare();
      else if (roll < 0.48) await decide();
      else if (roll < 0.60) await undo();
      else if (roll < 0.68) await change();
      else if (roll < 0.78) await work();
      else if (roll < 0.87) await atBank();
      else if (roll < 0.92) await agree();
      else if (roll < 0.97) await payOver();
      else { approval = !approval; await c.run('payroll.approval', { required: approval }); steps.push(`runs of the desk ${approval ? 'need' : 'do not need'} the owner`); }
      await holds();
    }

    // ------------------------------------------------------------------ the end: the screens' lists and every report
    const rows = await c.rows('payRuns');
    for (const year of ['2025', '2026']) {
      const of = (contractors: boolean) => {
        const sums = new Map<string, number>();
        for (const p of standing().filter(r => r.date.startsWith(year)).flatMap(r => r.pays)) if (!contractors || p.contractor) sums.set(p.id, (sums.get(p.id) ?? 0) + p.gross);
        return [...sums].sort(([a], [b]) => a.localeCompare(b));
      };
      assert.deepEqual([...yearToDate(rows as never, year)].map(([id, t]) => [id, t.grossCents]).sort(([a], [b]) => String(a).localeCompare(String(b))), of(false), `the pay of ${year}\n${story()}`);
      const floor = year === '2025' ? 60_000 : 200_000;
      assert.deepEqual(contractorsToReport(rows as never, year).map(x => [x.employeeId, x.paidCents]).sort(([a], [b]) => String(a).localeCompare(String(b))), of(true).filter(([, cents]) => Number(cents) >= floor), `the contractors to report for ${year}\n${story()}`);
      await reportsAgree({ report: c.report, books: 'USD', from: `${year}-01-01`, to: `${year}-12-31`, dimension: 'location', story });
    }
    for (const branch of BRANCHES) assert.equal((await c.report('balance-sheet-by-label', { dimensionId: 'location', value: branch, endDate: '2026-12-31' })).sheet.isBalanced, true, `${branch} balances\n${story()}`);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
