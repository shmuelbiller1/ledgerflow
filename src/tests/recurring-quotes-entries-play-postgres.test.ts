/**
 * Repeating quotes and repeating ledger entries played in a random order against the real program (repeating invoices and bills
 * are `recurring-play-postgres.test.ts`). Quotes with milestones are written, accepted with the customer's order number and set to
 * repeat as the screen does; entries repeat daily to yearly, some in another currency. Schedules are paused, resumed, moved to
 * another date (also one already made), given another interval and deleted, months are closed and opened again, and the daily job
 * runs on some days, misses others and sometimes runs twice at the same moment. After every step the test's own calendar says what there must be:
 *   - one draft quote and one entry for each date, never two; a date in a closed month waits, with all after it, until it is opened
 *   - a new quote is a draft with its own number, valid as long as the first, its milestones as long after its date as they were
 *     after the first one's, and nothing on it of what happened to the first
 *   - the books hold the entries and nothing else
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one, LF_PLAY_STORY=1 prints a play that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';
import { ESTIMATE_FREQUENCIES, recurringEstimateSchedule } from '../lib/recurringEstimates';
import { processRecurring } from '../server/services/recurringService';
import type { Estimate } from '../types';

const DAY = 86_400_000, START = Date.UTC(2026, 0, 25), STEPS = Number(process.env.LF_PLAY_STEPS) || 50;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const later = (date: string, days: number) => ymd(Date.parse(date) + days * DAY);
const EVERY = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;
type Interval = (typeof EVERY)[number];
/** the next date; a month that is too short gives its last day, and the next one the full day again */
const following = (from: string, interval: Interval, anchor: number) => {
  if (interval === 'daily' || interval === 'weekly') return later(from, interval === 'daily' ? 1 : 7);
  const [y, m] = from.split('-').map(Number), month = m - 1 + { monthly: 1, quarterly: 3, yearly: 12 }[interval];
  return ymd(Date.UTC(y, month, Math.min(anchor, new Date(Date.UTC(y, month + 1, 0)).getUTCDate())));
};
interface Known { id: string; quote?: { id: string; date: string; valid: number; dues: number[]; cents: number }; cents: number; interval: Interval; anchor: number; next: string; active: boolean; made: string[] }

describe('repeating quotes and entries in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, played = '';
  beforeEach(async () => { app = await startCompanies('repeats-play'); });
  afterEach(async () => { await app.db.pool.query('delete from public."recurring" where workspace_id = $1', [played]); await app.stop(); });

  for (const seed of playsOf([1, 2, 3, 4])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed), books = 'EUR', steps: string[] = [], count: Record<string, number> = {};
    const story = () => `seed ${seed}:\n  ${steps.join('\n  ')}`;
    const c = await app.company({ name: `Rowan & Finch ${seed}`, kinds: ['software_agency'], currency: books, timezone: 'UTC', labels: { project: { values: ['Autumn fair'] } } });
    played = c.id;
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    await c.importRows('customers', [{ name: 'Acme' }]);
    const customerId = await c.idOf('customers', 'Acme'), [sales, cash] = [c.account('4000'), c.account('1010')];
    let day = 0, number = 0;
    const known: Known[] = [], gone: Known[] = [], closed: string[] = [];
    const today = () => later(ymd(START), day), short = (id: string) => id.split('_').pop();
    const step = async (what: string, name: string, input: Row) => {
      const answer = await c.refused(name, input), ok = answer.status < 300, key = `${what.split(' ')[0]} ${ok ? 'done' : 'refused'}`;
      steps.push(`${today()} ${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 160)}`}`);
      count[key] = (count[key] ?? 0) + 1;
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return ok;
    };
    const quotes = async () => (await c.rows('estimates')) as unknown as Array<Estimate & Row>;
    const change = async (what: string, data: Row, of: Known[] = known) => { const s = pick(of); return s && await step(`${what} ${short(s.id)}`, 'record.save', { collection: 'recurring', id: s.id, data }) ? s : undefined; };
    const run = async (times = 1) => {
      const done = await Promise.all(Array.from({ length: times }, () => processRecurring(app.db, today(), c.id)));
      steps.push(`${today()} the daily job: ${done.map(d => `${d.processedCount} made, ${d.skippedCount} skipped, ${d.failedCount} failed${d.details.filter(x => x.status === 'failed').map(x => ` (${short(x.operationId)}: ${x.error})`).join('')}`).join(' and ')}`);
      for (const s of known.filter(k => k.active)) for (let date = s.next; date <= today(); date = following(date, s.interval, s.anchor)) {
        if (s.made.includes(date)) continue;
        // a quote is not in the books, so a closed month does not hold it
        if (!s.quote && closed.includes(date.slice(0, 7))) break;
        s.made.push(date); s.next = following(date, s.interval, s.anchor);
      }
    };
    const moves: Record<string, () => Promise<unknown>> = {
      quote: async () => {
        const cents = upTo(90_000), dues = next() < 0.7 ? [upTo(20), 20 + upTo(40)] : [];
        assert.ok(await step(`quote Q${++number} of ${cents}, milestones after ${dues.join(' and ')} days`, 'estimate.save', { number: `Q${number}`, customerId, customerName: 'Acme', date: today(), expiryDate: later(today(), upTo(60)), currency: books, status: 'sent', amountCents: cents,
          lines: [{ description: 'Care plan', quantity: 1, unitPriceCents: cents, amountCents: cents }], ...(dues.length ? { milestones: dues.map((d, i) => ({ id: `m${i}`, label: `Step ${i + 1}`, percent: 50, due: later(today(), d) })) } : {}) }), story());
      },
      accept: async () => { const q = pick((await quotes()).filter(x => x.status === 'sent')); if (q) await step(`accept ${q.number}`, 'estimate.status', { id: q.id, status: 'accepted', customerReference: `PO-${q.number}` }); },
      repeatQuote: async () => {
        const q = pick((await quotes()).filter(x => !x.recurrenceOccurrenceKey && !known.concat(gone).some(k => k.quote?.id === x.id)));
        if (!q) return;
        const interval = pick(ESTIMATE_FREQUENCIES), id = `${c.id}_R${++number}`, schedule = recurringEstimateSchedule(q, interval, today()), anchor = Number(q.date.slice(8));
        assert.ok(await step(`repeatQuote ${q.number} ${interval} as R${number}`, 'record.save', { collection: 'recurring', id, create: true, data: JSON.parse(JSON.stringify(schedule)) }), story());
        let from = following(q.date, interval, anchor);
        while (from <= today()) from = following(from, interval, anchor);
        known.push({ id, interval, anchor, next: from, active: true, made: [], cents: q.amountCents, quote: { id: q.id, date: q.date, cents: q.amountCents, valid: (Date.parse(q.expiryDate!) - Date.parse(q.date)) / DAY, dues: (q.milestones || []).map(m => (Date.parse(m.due!) - Date.parse(q.date)) / DAY) } });
      },
      repeatEntry: async () => {
        const interval = pick(EVERY), dollars = next() < 0.3, cents = 10 * upTo(9_000), id = `${c.id}_R${++number}`, start = later(today(), upTo(20) - 5);
        const line = (accountId: string, accountName: string, amountCents: number) => ({ accountId, accountName, amountCents });
        assert.ok(await step(`repeatEntry R${number} ${interval} from ${start}, ${cents} ${dollars ? 'USD' : books}`, 'record.save', { collection: 'recurring', id, create: true, data: { description: `Licence ${number}`, amountCents: cents, frequency: interval, nextOccurrence: start, anchorDay: Number(start.slice(8)), isActive: true, status: 'active',
          template: { ...(dollars ? { currency: 'USD', exchangeRate: 0.9 } : {}), lines: [line(cash, 'Bank', cents), line(sales, 'Sales', -cents)] } } }), story());
        known.push({ id, interval, anchor: Number(start.slice(8)), next: start, active: true, made: [], cents: dollars ? cents * 9 / 10 : cents });
      },
      pause: async () => { const s = await change('pause', { isActive: false, status: 'paused' }); if (s) s.active = false; },
      resume: async () => { const s = await change('resume', { isActive: true, status: 'active' }, known.filter(k => !k.active)); if (s) s.active = true; },
      move: async () => { const to = later(today(), upTo(50) - 20), s = await change(`move to ${to}`, { nextOccurrence: to, anchorDay: Number(to.slice(8)) }); if (s) { s.next = to; s.anchor = Number(to.slice(8)); } },
      interval: async () => { const to = pick(ESTIMATE_FREQUENCIES) as Interval, s = await change(`interval ${to}`, { frequency: to }); if (s) s.interval = to; },
      forget: async () => { const s = pick(known); if (s && next() < 0.4 && await step(`forget ${short(s.id)}`, 'record.delete', { collection: 'recurring', id: s.id })) { gone.push(s); known.splice(known.indexOf(s), 1); } },
      close: async () => {
        const month = closed.length ? following(`${closed.at(-1)}-01`, 'monthly', 1).slice(0, 7) : '2026-01';
        if (following(`${month}-01`, 'monthly', 1) <= today() && await step(`close ${month}`, 'period.close', { mode: 'hard', month })) closed.push(month);
      },
      reopen: async () => { const month = closed.at(-1); if (month && await step(`reopen ${month}`, 'period.reopen', { month, reason: 'An entry came late' })) closed.pop(); },
      run, together: () => run(2),
    };
    const often = ['quote', 'quote', 'accept', 'repeatQuote', 'repeatQuote', 'repeatEntry', 'repeatEntry', 'pause', 'resume', 'move', 'interval', 'forget', 'close', 'close', 'reopen', 'reopen', 'run', 'run', 'run', 'run', 'together'];
    const inOrder = (list: string[]) => list.sort((a, b) => a.localeCompare(b));

    const check = async () => {
      const all = [...known, ...gone], copies = (await quotes()).filter(q => q.recurrenceOccurrenceKey), entries = (await c.rows('transactions')).filter(t => t.recurrenceOccurrenceKey);
      const of = (rows: Row[]) => inOrder(rows.map(r => `${short(r.metadata.recurringTemplateId)} ${r.date}`)), wanted = (list: Known[]) => inOrder(list.flatMap(s => s.made.map(date => `${short(s.id)} ${date}`)));
      assert.deepEqual(of(copies), wanted(all.filter(s => s.quote)), `one quote for each date\n${story()}`);
      assert.deepEqual(of(entries), wanted(all.filter(s => !s.quote)), `one entry for each date\n${story()}`);
      for (const q of copies) {
        const { quote } = all.find(s => s.id === q.metadata!.recurringTemplateId)!;
        assert.deepEqual([q.amountCents, q.expiryDate, (q.milestones || []).map(m => [m.due, m.invoicedAt])], [quote!.cents, later(q.date, quote!.valid), quote!.dues.map(d => [later(q.date, d), undefined])], `${q.number} of ${q.date}\n${story()}`);
        assert.deepEqual([q.status, q.customerReference, q.orderedAt, q.signature, q.convertedInvoiceId], ['draft', undefined, undefined, undefined, undefined], `nothing happened to ${q.number} yet\n${story()}`);
      }
      assert.equal(new Set(copies.map(q => q.number)).size, copies.length, `each its own number\n${story()}`);
      const stored = await c.rows('recurring');
      assert.deepEqual(inOrder(stored.map(r => `${short(r.id)} ${r.nextOccurrence}`)), inOrder(known.map(s => `${short(s.id)} ${s.next}`)), `where each schedule goes next\n${story()}`);
      const tb = await c.trialBalance('2030-12-31'), earned = all.filter(s => !s.quote).reduce((a, s) => a + s.cents * s.made.length, 0);
      assert.deepEqual([tb['1010'] ?? 0, tb['4000'] ?? 0], [earned, 0 - earned], `the books hold the entries\n${story()}`);
    };
    for (let i = 0; i < STEPS; i++) { await moves[pick(often)](); await check(); day += upTo(9) - 1; }
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify({ ...count, 'made quotes': known.concat(gone).filter(s => s.quote).flatMap(s => s.made).length, 'made entries': known.concat(gone).filter(s => !s.quote).flatMap(s => s.made).length }));
  });
});
