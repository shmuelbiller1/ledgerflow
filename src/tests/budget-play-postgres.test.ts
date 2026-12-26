/**
 * Budgets of every kind against random books: monthly, quarterly and yearly, from any month, for an account or for one label value of
 * it, changed and removed. Every report that shows a budget must give the figures worked out here by hand and agree with the others.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one, LF_PLAY_STORY=1 prints the steps of one that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { budgetedResult } from '../lib/budgetByLabel';
import { BUDGET_VS_ACTUAL_ALGO } from '../lib/algorithms/budget-vs-actual';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { formatCurrency } from '../lib/utils';
import type { Budget, ChartAccount, Transaction } from '../types';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
const SPAN = { monthly: 1, quarterly: 3, yearly: 12 } as const;
const end = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
interface Plan { id: string; account: string; cents: number; period: keyof typeof SPAN; from: number; place: string | null }

describe('budgets in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('budget-play'); });
  afterEach(async () => { await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = pick(['EUR', 'JPY', 'KWD', 'USD']), places = ['Lane', 'Quay'], steps: string[] = [];
    const story = () => `seed ${seed}, books in ${books}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Rowan & Thrift ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: places } } });
    const chart = await c.rows('chartAccounts') as unknown as ChartAccount[];
    const isIncome = (a?: ChartAccount) => a?.type === 'income' || String(a?.type) === 'revenue';
    const costs = chart.filter(a => a.type === 'expense').slice(0, 2), sales = chart.filter(isIncome).slice(0, 1);
    const bank = c.account('1010'), used = [...costs, ...sales];
    const plans: Plan[] = [], posted: Array<{ account: string; month: string; cents: number }> = [];

    /** By hand: a third of a quarter and a twelfth of a year a month, whole units, what is left over in the last month. */
    const allowed = (p: Plan, month: string) => {
      const n = MONTHS.indexOf(month) - p.from, span = SPAN[p.period];
      if (n < 0) return 0;
      const part = Math.floor(p.cents / span);
      return n % span === span - 1 ? p.cents - part * (span - 1) : part;
    };
    const holds = (p: Plan, months: string[]) => months.some(m => MONTHS.indexOf(m) >= p.from);
    const over = (p: Plan, months: string[]) => months.reduce((total, m) => total + allowed(p, m), 0);
    const spent = (account: string, months: string[]) => posted.filter(e => e.account === account && months.includes(e.month)).reduce((total, e) => total + e.cents, 0);
    const input = (p: Omit<Plan, 'id'>) => ({ targetId: p.account, amountCents: p.cents, period: p.period, startDate: `${MONTHS[p.from]}-01`, label: p.place ? { dimensionId: 'location', value: p.place } : null });
    const some = (): Omit<Plan, 'id'> => ({ account: pick(used).id, cents: upTo(90_000), period: pick(['monthly', 'quarterly', 'yearly'] as const), from: upTo(8) - 1, place: next() < 0.4 ? pick(places) : null });
    const said = (p: Omit<Plan, 'id'>) => `${p.cents} ${p.period} from ${MONTHS[p.from]} on ${chart.find(a => a.id === p.account)!.name}${p.place ? ` for ${p.place}` : ''}`;

    const moves: Record<string, () => Promise<void>> = {
      plan: async () => { const p = some(), { id } = await c.run('budget.save', input(p)); plans.push({ ...p, id }); steps.push(`plans ${said(p)}`); },
      change: async () => {
        if (!plans.length) return;
        const p = pick(plans), to = some();
        await c.run('budget.save', { id: p.id, ...input(to) }); steps.push(`changes ${said(p)} to ${said(to)}`); Object.assign(p, to);
      },
      remove: async () => {
        if (plans.length < 2) return;
        const p = pick(plans); await c.run('budget.delete', { id: p.id }); steps.push(`removes ${said(p)}`); plans.splice(plans.indexOf(p), 1);
      },
      book: async () => {
        const account = pick(used), month = pick(MONTHS), cents = (next() < 0.15 ? -1 : 1) * (100 + upTo(20_000)), debit = isIncome(account) ? -cents : cents;
        await c.run('journal.create', { transaction: { workspaceId: c.id, date: `${month}-${String(1 + upTo(26)).padStart(2, '0')}`, description: 'Entry', currency: books, status: 'completed', type: 'actual',
          lines: [{ accountId: account.id, amountCents: debit, dimensions: { location: pick(places) } }, { accountId: bank, amountCents: -debit }] } });
        posted.push({ account: account.id, month, cents }); steps.push(`books ${cents} on ${account.name} in ${month}`);
      },
    };
    const often = ['plan', 'plan', 'plan', 'change', 'remove', 'book', 'book', 'book', 'book'];
    for (let i = 0; i < 30; i += 1) await moves[pick(often)]();

    const rowsOf = (months: string[]) => plans.filter(p => !p.place && holds(p, months)).map(p => [p.account, over(p, months), spent(p.account, months)]);
    const order = (rows: unknown[][]) => rows.map(r => JSON.stringify(r)).sort((a, b) => (a < b ? -1 : 1));
    // one month at a time
    for (const month of [pick(MONTHS), pick(MONTHS), '2026-12']) {
      const rows = await c.report('budget-vs-actual', { month }) as unknown as Row[];
      assert.deepEqual(order(rows.map(r => [r.accountId, r.budget, r.actual])), order(rowsOf([month])), `${month}\n${story()}`);
    }
    // the report a person downloads, over any months
    const first = upTo(6) - 1, last = first + upTo(12 - first) - 1, span = MONTHS.slice(first, last + 1);
    const file = await c.report('registry/budget-vs-actual', { startDate: `${span[0]}-01`, endDate: end(span[span.length - 1]) });
    assert.deepEqual(order((file.rows as Row[]).filter(r => String(r.id).startsWith('budget:')).map(r => [r.drilldown.targetId, r.cells.budgetCents, r.cells.actualCents])), order(rowsOf(span)), `${span[0]} to ${span.at(-1)}\n${story()}`);
    // the tool on the insights screen, over the year; costs and income apart, an account with two budgets once
    const budgets = await c.rows('budgets') as unknown as Budget[], transactions = await c.rows('transactions') as unknown as Transaction[];
    const money = (cents: number) => formatCurrency(cents, books);
    const tool = BUDGET_VS_ACTUAL_ALGO.compute(buildAlgorithmContext(transactions, chart, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, books, { budgets }), { period: '2026' });
    const wanted = rowsOf(MONTHS);
    assert.deepEqual(order((tool.rows ?? []).map(r => [r.budget, r.actual])), order(wanted.map(([, b, a]) => [money(b as number), money(a as number)])), `the tool\n${story()}`);
    const cost = wanted.filter(([id]) => costs.some(a => a.id === id)), shown = cost.length ? cost : wanted;
    if (shown.length) assert.deepEqual(tool.metrics.slice(0, 2).map(m => m.value), [money(shown.reduce((t, r) => t + (r[1] as number), 0)), money([...new Set(shown.map(r => r[0] as string))].reduce((t, id) => t + spent(id, MONTHS), 0))], `the tool's totals\n${story()}`);
    // Profit by Label: each place's own budgets
    for (const place of places) {
      const mine = plans.filter(p => p.place === place), sign = (p: Plan) => (sales.some(a => a.id === p.account) ? 1 : -1);
      const result = budgetedResult({ budgets, accounts: chart, dimensionId: 'location', value: place, start: `${span[0]}-01`, end: end(span[span.length - 1]) });
      assert.equal(result ?? 0, mine.reduce((t, p) => t + sign(p) * over(p, span), 0), `${place}, ${span[0]} to ${span.at(-1)}\n${story()}`);
    }
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
