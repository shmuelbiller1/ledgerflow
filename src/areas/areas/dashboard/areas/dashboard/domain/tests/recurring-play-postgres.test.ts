/**
 * Repeating invoices and bills played in a random order against the real program: set to repeat weekly to yearly from any day of the
 * month, in the books' currency or another; saved again, given another interval, paused, resumed, moved to another next date and
 * deleted, while the first invoice or bill is paid, spread over months or voided. The daily job runs on some days and misses others,
 * and sometimes runs twice. The drafts are those of a calendar worked out here: one for each date, never two, with nothing on them of
 * what happened to the first one, at the rate of their own day; the books move only when a person issues one, and issuing one works.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';
import { recurringBillSchedule } from '../lib/recurringBills';
import { scheduleAfterSave, type InvoiceSchedule } from '../lib/recurringInvoices';
import { processRecurring } from '../server/services/recurringService';
import { dayRateSource } from '../server/services/dayRateService';
import type { Bill, Invoice } from '../types';

const DAY = 86_400_000, START = Date.UTC(2026, 0, 25);
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const INTERVALS = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
// what the invoice form offers
const FOR_INVOICES = ['weekly', 'monthly', 'yearly'] as const;
type Interval = (typeof INTERVALS)[number];
/** the day after `from` in an interval; a month that is too short gives its last day, and the next one the full day again */
const following = (from: string, interval: Interval, anchor: number) => {
  const [y, m, d] = from.split('-').map(Number);
  if (interval === 'weekly') return ymd(Date.UTC(y, m - 1, d + 7));
  const month = m - 1 + { monthly: 1, quarterly: 3, yearly: 12 }[interval];
  return ymd(Date.UTC(y, month, Math.min(anchor, new Date(Date.UTC(y, month + 1, 0)).getUTCDate())));
};
/** a rate that is another one each day */
const rateOn = (currency: string, date: string) => Math.round(({ USD: 0.9, GBP: 1.2, JPY: 0.0061 }[currency] ?? 1) * (1 + (Date.parse(date) / DAY % 97) / 1000) * 1e6) / 1e6;
/** what the test knows of a schedule */
interface Known { id: string; table: 'invoices' | 'bills'; of: string; interval: Interval; anchor: number; next: string; active: boolean; currency: string; amountCents: number; drafts: string[] }

describe('repeating invoices and bills in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, played = '';
  const read = dayRateSource.read;
  beforeEach(async () => { app = await startCompanies('recurring-play'); });
  afterEach(async () => { dayRateSource.read = read; await app.db.pool.query('delete from public."recurring" where workspace_id = $1', [played]); await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed), books = 'EUR', steps: string[] = [];
    const story = () => `seed ${seed}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Larch & Fennel ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: ['Lane', 'Wharf'], ownBalance: true } } });
    played = c.id;
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    await c.importRows('customers', [{ name: 'Acme' }]); await c.importRows('vendors', [{ name: 'Claywork' }]);
    await c.addAccount('1490', 'Prepaid Expenses', 'asset', 'Current Asset'); await c.addAccount('2490', 'Deferred Revenue', 'liability', 'Current Liability');
    const [customer, vendor] = [(await c.rows('customers'))[0], (await c.rows('vendors'))[0]];
    // some days the rate service does not answer
    const unanswered = (date: string) => Date.parse(date) / DAY % 7 === 0;
    dayRateSource.read = async (currency, _home, date) => (unanswered(date) ? undefined : rateOn(currency, date));
    let day = 0, number = 0;
    const known = new Map<string, Known>(), today = () => ymd(START + day * DAY);

    const step = async (what: string, name: string, input: Row) => {
      const answer = await c.refused(name, input);
      steps.push(`${today()} ${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 160)}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return answer.status < 300;
    };
    const schedules = async () => await c.rows('recurring') as InvoiceSchedule[];
    /** what the invoice screen does after it saved an invoice */
    const afterSave = async (inv: Row, before?: Row) => {
      const change = scheduleAfterSave(inv as Invoice, before as Invoice | undefined, await schedules());
      if (!change) return;
      if (!('create' in change)) { assert.ok(await step(`its schedule goes ${change.frequency}`, 'record.save', { collection: 'recurring', id: change.id, data: { frequency: change.frequency } }), story()); known.get(change.id)!.interval = change.frequency as Interval; return; }
      const id = `${c.id}_R${++number}`;
      assert.ok(await step(`${inv.number} repeats ${change.create.frequency}`, 'record.save', { collection: 'recurring', id, create: true, data: JSON.parse(JSON.stringify(change.create)) }), story());
      begin(id, 'invoices', inv, change.create.frequency as Interval);
    };
    const begin = (id: string, table: Known['table'], d: Row, interval: Interval) => {
      const anchor = Number(d.date.slice(8));
      known.set(id, { id, table, of: d.id, interval, anchor, next: following(d.date, interval, anchor), active: true, currency: d.currency, amountCents: d.amountCents, drafts: [] });
    };
    const write = async (table: Known['table'], repeats: boolean) => {
      const id = `${c.id}_N${++number}`, selling = table === 'invoices', currency = pick(['EUR', 'EUR', 'USD', 'GBP', 'JPY']), date = today(), net = upTo(50_000), tax = pick([0, Math.round(net / 5)]);
      const line = { id: 'l1', description: 'Every time', accountId: c.account(selling ? '4100' : '5200'), amountCents: net, dimensions: { location: pick(['Lane', 'Wharf']) } };
      const d: Row = { number: `N${number}`, date, dueDate: ymd(START + (day + upTo(40)) * DAY), currency, ...(currency === books ? {} : { exchangeRate: rateOn(currency, date) }), taxVersion: 2, taxRate: tax ? 20 : 0, taxAmountCents: tax, amountCents: net + tax, status: selling ? 'sent' : 'approved',
        ...(selling ? { customerId: customer.id, customerName: customer.name, items: [{ ...line, quantity: 1, rateCents: net }], type: repeats ? 'recurring' : 'standard', recurringInterval: pick(FOR_INVOICES) } : { vendorId: vendor.id, vendorName: vendor.name, splits: [line] }) };
      assert.ok(await step(`${table} ${d.number} ${currency} ${d.amountCents}`, 'document.post', { action: 'create', collection: table, docId: id, data: d }), story());
      if (selling) return afterSave({ ...d, id });
      if (!repeats) return;
      const interval = pick(INTERVALS), scheduleId = `${c.id}_R${++number}`;
      assert.ok(await step(`${d.number} repeats ${interval}`, 'record.save', { collection: 'recurring', id: scheduleId, create: true, data: JSON.parse(JSON.stringify(recurringBillSchedule(d as Bill, interval))) }), story());
      begin(scheduleId, 'bills', { ...d, id }, interval);
    };
    const documents = async () => [...(await c.rows('invoices')).map(d => ({ ...d, table: 'invoices' })), ...(await c.rows('bills')).map(d => ({ ...d, table: 'bills' }))] as Row[];
    const written = async () => (await documents()).filter(d => !d.recurrenceOccurrenceKey);
    const save = async (d: Row, what: string, change: Row) => {
      const { table, id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = d;
      const done = await step(`${what} ${d.number || d.id}`, 'document.post', { action: 'update', collection: table, docId: id, data: { ...data, ...change } });
      if (done && table === 'invoices') await afterSave({ ...d, ...change }, d);
      return done;
    };
    const change = async (what: string, input: Row) => { const s = pick([...known.values()]); if (s && await step(`${what} the schedule of ${s.of.split('_').pop()}`, 'record.save', { collection: 'recurring', id: s.id, data: input })) return s; return undefined; };

    const run = async () => {
      const done = await processRecurring(app.db, today(), c.id);
      steps.push(`${today()} the daily job: ${done.details.length}`);
      for (const s of known.values()) while (s.active && s.next <= today()) { s.drafts.push(s.next); s.next = following(s.next, s.interval, s.anchor); }
    };
    const moves: Record<string, () => Promise<unknown>> = {
      invoice: () => write('invoices', true), bill: () => write('bills', true), ordinary: () => write('invoices', false),
      again: async () => { const d = pick((await written()).filter(x => x.status !== 'void')); if (d) await save(d, 'save again', next() < 0.5 ? {} : { dueDate: '2027-12-31' }); },
      interval: async () => { const d = pick((await written()).filter(x => x.type === 'recurring' && x.status !== 'void')); if (d) await save(d, 'another interval for', { recurringInterval: pick(FOR_INVOICES) }); },
      repeatNow: async () => { const d = pick((await written()).filter(x => x.type === 'standard' && x.status !== 'void')); if (d) await save(d, 'set to repeat', { type: 'recurring' }); },
      pay: async () => {
        const d = pick((await documents()).filter(x => !['void', 'draft', 'paid'].includes(x.status))), selling = d?.table === 'invoices';
        if (d) await step(`pay ${d.number}`, 'payment.receive', { ...(selling ? { customerId: customer.id } : { vendorId: vendor.id }), amountCents: d.amountCents - (d.amountPaidCents || 0), paymentDate: d.date, paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: d.id, documentType: selling ? 'invoice' : 'bill', amountCents: d.amountCents - (d.amountPaidCents || 0) }] });
      },
      spread: async () => {
        const d = pick((await written()).filter(x => x.status !== 'void' && !x.revenueSchedule && !x.prepaidSchedule)), selling = d?.table === 'invoices';
        if (d) await step(`spread ${d.number}`, selling ? 'invoice.spread' : 'bill.spread', selling ? { invoiceId: d.id, revenueAccountId: c.account('4100'), amountCents: 100, months: 3 } : { billId: d.id, expenseAccountId: c.account('5200'), amountCents: 100, months: 3 });
      },
      void: async () => { const d = pick((await written()).filter(x => x.status !== 'void')); if (d) await save(d, 'void', { status: 'void' }); },
      pause: async () => { const s = await change('pause', { isActive: false, status: 'paused' }); if (s) s.active = false; },
      resume: async () => { const s = await change('resume', { isActive: true, status: 'active' }); if (s) s.active = true; },
      move: async () => { const to = ymd(START + (day + upTo(40)) * DAY), s = await change(`from ${to} on:`, { nextOccurrence: to, anchorDay: Number(to.slice(8)) }); if (s) { s.next = to; s.anchor = Number(to.slice(8)); } },
      forget: async () => { const s = pick([...known.values()]); if (s && next() < 0.4 && await step(`delete the schedule of ${s.of.split('_').pop()}`, 'record.delete', { collection: 'recurring', id: s.id })) { gone.push(s); known.delete(s.id); } },
      issue: async () => {
        const d = pick((await documents()).filter(x => x.status === 'draft'));
        if (!d) return;
        const needsRate = d.currency !== books && !d.exchangeRate;
        // the form asks for a rate when the draft has none
        assert.ok(await step(`issue the draft of ${d.date}`, 'document.post', { action: 'update', collection: d.table, docId: d.id, data: { status: d.table === 'invoices' ? 'sent' : 'approved', ...(needsRate ? { exchangeRate: 1.5 } : {}) } }), `a draft can be issued\n${story()}`);
      },
      run, twice: async () => { await run(); await run(); },
    };
    const gone: Known[] = [];
    const agree = async () => {
      const made = (await documents()).filter(d => d.recurrenceOccurrenceKey), all = [...known.values(), ...gone];
      const line = (d: { table: string; from: string; date: string; currency: string; amountCents: number }) => [d.table, d.from, d.date, d.currency, d.amountCents].join(' ');
      assert.deepEqual(made.map(d => line({ table: d.table, from: d.metadata.recurringTemplateId, date: d.date, currency: d.currency, amountCents: d.amountCents })).sort((a, b) => (a < b ? -1 : 1)),
        all.flatMap(s => s.drafts.map(date => line({ table: s.table, from: s.id, date, currency: s.currency, amountCents: s.amountCents }))).sort((a, b) => (a < b ? -1 : 1)), `one draft for each date of the calendar\n${story()}`);
      for (const d of made.filter(x => x.status === 'draft')) {
        assert.deepEqual([d.amountPaidCents, d.settledByRecordsCents, d.revenueSchedule, d.prepaidSchedule, d.paidAt, d.approval].filter(x => x), [], `a new draft was not paid, spread or approved\n${story()}`);
        assert.equal(d.exchangeRate, d.currency === books ? 1 : unanswered(d.date) ? undefined : rateOn(d.currency, d.date), `the rate of ${d.date}\n${story()}`);
      }
      const starts = (await c.rows('recurring')).map(r => (r as InvoiceSchedule).sourceInvoiceId).filter(Boolean);
      assert.equal(new Set(starts).size, starts.length, `an invoice has one schedule\n${story()}`);
      const posted = new Set((await c.rows('transactions')).filter(t => t.status !== 'void').flatMap(t => [t.metadata?.invoiceId, t.metadata?.billId]));
      for (const d of made) assert.equal(posted.has(d.id), d.status !== 'draft', `only an issued one is in the books\n${story()}`);
    };
    const often = ['invoice', 'bill', 'ordinary', 'again', 'again', 'interval', 'repeatNow', 'pay', 'spread', 'void', 'pause', 'resume', 'move', 'forget', 'issue', 'issue', 'run', 'run', 'run', 'twice'];
    for (let i = 0; i < 45; i++) { await moves[pick(often)](); day += upTo(12); await agree(); }
    await c.booksAgree('2026-01-01', '2027-12-31', 'location', ['Lane', 'Wharf'], { ownBalance: true });
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
