/**
 * The play of `currencies-play-postgres.test.ts` (its rules are told there): invoices, bills, payments and credits in three
 * currencies and two branches, in random order. `also` is asked after every step, for a test that looks at more of the books.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Companies, Company, Row } from './companyJourney';
import { callApi } from './liveApiServer';
import { dice } from './dice';

const DIGITS: Record<string, number> = { USD: 2, EUR: 2, JPY: 0, KWD: 3 };
/** What one whole unit of each currency is worth in dollars on an ordinary day. */
const WORTH: Record<string, number> = { USD: 1, EUR: 1.0837, JPY: 0.006613, KWD: 3.2519 };
const BOOKS = ['USD', 'EUR', 'JPY', 'KWD'];
const TYPICAL: Record<string, number> = { USD: 40_000, EUR: 40_000, JPY: 60_000, KWD: 130_000 };

/** An amount in smallest units at a rate with at most six decimals, to the nearest smallest unit of the other currency. */
function worth(cents: number, rate: number, from: string, to: string): number {
  const top = BigInt(cents) * BigInt(Math.round(rate * 1e6)) * 10n ** BigInt(DIGITS[to]), below = 1_000_000n * 10n ** BigInt(DIGITS[from]);
  return Number((2n * top + below) / (2n * below));
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const BRANCHES = ['Quayside', 'Hilltop'];
type Side = 'invoices' | 'bills';
interface Doc { id: string; number: string; side: Side; branch: string; currency: string; rate: number; date: string; amount: number; left: number; held: number; credited: number; at: Entry }
/** `ofCredits` is the part of the receivable that is a customer's credit; `ofRate` says it only restates what is open at the rate of a day. */
interface Entry { date: string; branch: string; amounts: Record<string, number>; said: string; ofCredits?: number; ofRate?: boolean }
interface Credit { id: string; number: string; branch: string; currency: string; rate: number; date: string; left: number; held: number }
interface Payment { id: string; date: string; parts: Array<{ doc: Doc; cents: number; cleared: number }>; at: Entry; void: boolean }

export interface PlayedBooks {
  c: Company; books: string; story: () => string; next: () => number; pick: <T>(list: readonly T[]) => T; someDay: (from?: string) => string;
  /** what each account must hold on a day, for all or for one branch, by its code */
  heldOn: (day: string, branch?: string) => Record<string, number>;
  /** what is open on a day on invoices, on bills and on credits, in the books' currency and without a revaluation */
  owedOn: (day: string, branch?: string) => { invoices: number; bills: number; credits: number };
  /** a report the server must give */
  report: (path: string, params: Record<string, string>) => Promise<Row>;
  docs: readonly Doc[]; credits: readonly Credit[]; today: string; first: string;
}

export async function playCurrencies(app: Companies, seed: number, steps: number, also?: (books: PlayedBooks) => Promise<void>): Promise<void> {
  const { next, upTo, pick } = dice(seed);
  const books = BOOKS[(seed - 1) % BOOKS.length], foreign = BOOKS.filter(x => x !== books).slice((seed >> 2) % 2, (seed >> 2) % 2 + 2);
  const c = await app.company({ name: `Lark & Sorrel ${seed}`, currency: books, timezone: 'UTC', labels: { location: { values: BRANCHES } }, kinds: ['multi_brand_ecommerce'] });
  await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
  await c.importRows('customers', [{ name: 'Fernhollow' }]);
  await c.importRows('vendors', [{ name: 'Saltmarsh' }]);
  const [customerId, vendorId] = [await c.idOf('customers', 'Fernhollow'), await c.idOf('vendors', 'Saltmarsh')];
  const [BANK, AR, AP, SALES, COSTS] = ['1010', '1200', '2000', '4000', '5000'], FX = c.codeOf('Rounding Differences');
  const today = new Date().toISOString().slice(0, 10), first = addDays(today, -120);
  const monthEnds = Array.from({ length: 121 }, (_, i) => addDays(first, i)).filter(d => addDays(d, 1).endsWith('-01') && d < today);

  const told: string[] = [];
  const story = () => `seed ${seed} (${books}):\n  ${told.join('\n  ')}`;
  const entries: Entry[] = [], docs: Doc[] = [], payments: Payment[] = [], credits: Credit[] = [], uses: Array<{ date: string; doc: Doc }> = [];
  const revalued = new Map<string, { done: Entry[]; undone: Entry[] }>();
  let pressed = 0, numbers = 0;

  const rates = new Map<string, number>();
  /** The rate of a day: the same whenever it is asked for, and another one every day. */
  const rateOn = (currency: string, day: string) => {
    const key = `${currency} ${day}`, usual = WORTH[currency] / WORTH[books], places = usual < 0.1 ? 6 : 4;
    if (!rates.has(key)) rates.set(key, Number((usual * (0.88 + next() * 0.24)).toFixed(places)));
    return rates.get(key)!;
  };
  const someDay = (from = first) => { const days = Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000); return next() < 0.15 ? today : addDays(from, upTo(days + 1) - 1); };
  const press = async (said: string, name: string, input: Row, expected: boolean): Promise<Row | null> => {
    const { status, json } = await callApi(app.base, 'POST', `/api/v1/commands/${name}`, { token: app.token, body: { workspaceId: c.id, input }, headers: { 'Idempotency-Key': randomUUID(), 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` } });
    const answer = json as Row, ok = status < 300;
    told.push(`${said}: ${ok ? 'done' : `${status} ${answer?.message ?? answer?.error}`}`);
    assert.ok(status < 500, `${said} failed\n${story()}`);
    assert.equal(ok, expected, `${said} should be ${expected ? 'accepted' : 'refused'}\n${story()}`);
    return ok ? (answer.data ?? answer) as Row : null;
  };
  const enter = (date: string, branch: string, said: string, amounts: Record<string, number>, more: Pick<Entry, 'ofCredits' | 'ofRate'> = {}): Entry => { const e = { date, branch, said, amounts, ...more }; entries.push(e); return e; };
  const back = (date: string, e: Entry) => enter(date, e.branch, `takes back ${e.said}`, Object.fromEntries(Object.entries(e.amounts).map(([k, v]) => [k, -v])), { ofRate: e.ofRate });
  const own = (d: Doc) => (d.side === 'invoices' ? 1 : -1);
  const open = () => docs.filter(d => d.left > 0);

  const scenes: Record<string, () => Promise<void>> = {
    issue: async () => {
      const side = pick(['invoices', 'bills'] as const), currency = next() < 0.12 ? books : pick(foreign), date = someDay(), branch = pick(BRANCHES), dimensions = { location: branch };
      const rate = currency === books ? 1 : rateOn(currency, date), amount = upTo(TYPICAL[currency] * 2), number = `${side === 'bills' ? 'B' : 'I'}-${++numbers}`, id = `${c.id}_${number}`;
      const both = { number, date, dueDate: addDays(today, 30), currency, ...(currency === books ? {} : { exchangeRate: rate }), amountCents: amount };
      await press(`${number} of ${amount} ${currency} at ${rate} on ${date} of ${branch}`, 'document.post', { action: 'create', collection: side, docId: id, data: side === 'invoices'
        ? { ...both, customerId, customerName: 'Fernhollow', status: 'sent', items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: amount, amountCents: amount, accountId: c.account(SALES), dimensions }] }
        : { ...both, vendorId, vendorName: 'Saltmarsh', status: 'approved', splits: [{ accountId: c.account(COSTS), description: 'Work', amountCents: amount, dimensions }] } }, true);
      const held = worth(amount, rate, currency, books);
      const at = enter(date, branch, number, side === 'invoices' ? { [AR]: held, [SALES]: -held } : { [AP]: -held, [COSTS]: held });
      docs.push({ id, number, side, branch, currency, rate, date, amount, left: amount, held, credited: 0, at });
    },
    pay: async () => {
      const one = pick(open());
      if (!one) return;
      // one payment takes only documents of one side, currency and rate; here also of one branch, so that every branch's part is exact
      const same = open().filter(d => d !== one && d.branch === one.branch && d.side === one.side && d.currency === one.currency && d.rate === one.rate);
      const paid = [one, ...same.slice(0, 2)], date = someDay(paid.reduce((last, d) => (d.date > last ? d.date : last), one.date));
      const foreignMoney = one.currency !== books, day = foreignMoney && next() < 0.85 ? rateOn(one.currency, date) : one.rate;
      const parts = paid.map(doc => ({ doc, cents: next() < 0.45 ? doc.left : upTo(doc.left) }));
      const cents = parts.reduce((s, p) => s + p.cents, 0), money = worth(cents, day, one.currency, books);
      const cleared = parts.map(({ doc, cents: part }) => (part === doc.left ? doc.held : Math.min(doc.held, worth(part, doc.rate, doc.currency, books))));
      const settled = cleared.reduce((s, x) => s + x, 0);
      const told = await press(`pays ${parts.map(p => `${p.cents} of ${p.doc.left} on ${p.doc.number}`).join(' and ')} at ${day} on ${date}`, 'payment.receive', {
        amountCents: cents, paymentDate: date, cashAccountId: c.account(BANK), ...(one.side === 'invoices' ? { customerId, entityName: 'Fernhollow' } : { vendorId, entityName: 'Saltmarsh' }),
        ...(day !== one.rate ? { paymentExchangeRate: day } : {}),
        allocations: parts.map(p => ({ documentId: p.doc.id, documentType: one.side === 'invoices' ? 'invoice' : 'bill', amountCents: p.cents })),
      }, money !== 0 || settled !== 0);
      if (!told) return;
      const sign = own(one), at = enter(date, one.branch, `payment ${payments.length + 1}`, { [BANK]: sign * money, [one.side === 'invoices' ? AR : AP]: -sign * settled, [FX]: -sign * (money - settled) });
      parts.forEach((p, i) => { p.doc.left -= p.cents; p.doc.held -= cleared[i]; });
      payments.push({ id: String(told.paymentId), date, parts: parts.map((p, i) => ({ ...p, cleared: cleared[i] })), at, void: false });
    },
    takePaymentBack: async () => {
      const p = pick(payments.filter(x => !x.void));
      if (!p) return;
      const date = someDay(p.date);
      await press(`takes ${p.at.said} back on ${date}`, 'payment.void', { paymentId: p.id, date }, true);
      back(date, p.at); p.void = true;
      for (const { doc, cents, cleared } of p.parts) { doc.left += cents; doc.held += cleared; }
    },
    giveCredit: async () => {
      const of = pick(docs.filter(d => d.side === 'invoices')); // a credit has the branch of the invoice it takes from
      if (!of) return;
      const { currency, branch } = of, date = someDay(of.date), number = `C-${++numbers}`, id = `${c.id}_${number}`;
      const rate = currency === books ? 1 : rateOn(currency, date), amount = upTo(of.amount), held = worth(amount, rate, currency, books);
      // the credits of an invoice are never more than the invoice
      if (!await press(`credit ${number} of ${amount} ${currency} at ${rate} on ${date} of ${branch}`, 'document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number, customerId, customerName: 'Fernhollow', invoiceId: of.id, date, status: 'open', currency, ...(currency === books ? {} : { exchangeRate: rate }), amountCents: amount, remainingCents: amount } }, of.credited + amount <= of.amount)) return;
      of.credited += amount;
      enter(date, branch, number, { [AR]: -held, [SALES]: held }, { ofCredits: -held });
      credits.push({ id, number, branch, currency, rate, date, left: amount, held });
    },
    useCredit: async () => {
      const k = pick(credits.filter(x => x.left > 0)), doc = k && pick(open().filter(d => d.side === 'invoices' && d.currency === k.currency && d.branch === k.branch));
      if (!k || !doc) return;
      const date = someDay(k.date > doc.date ? k.date : doc.date), most = Math.min(k.left, doc.left), cents = next() < 0.5 ? most : upTo(most);
      const part = (x: { left: number; held: number; rate: number; currency: string }) => (cents === x.left ? x.held : Math.min(x.held, worth(cents, x.rate, x.currency, books)));
      const [cleared, used] = [part(doc), part(k)];
      await press(`uses ${cents} of ${k.left} of ${k.number} on ${doc.number} on ${date}`, 'payment.creditapply', { kind: 'customer', creditId: k.id, documentId: doc.id, amountCents: cents, date }, true);
      enter(date, k.branch, `the use of ${k.number}`, { [AR]: used - cleared, [FX]: cleared - used }, { ofCredits: used });
      doc.left -= cents; doc.held -= cleared; k.left -= cents; k.held -= used;
      uses.push({ date, doc });
    },
    refund: async () => {
      const k = pick(credits.filter(x => x.left > 0));
      if (!k) return;
      const date = someDay(k.date), cents = next() < 0.5 ? k.left : upTo(k.left), money = worth(cents, k.rate, k.currency, books), used = cents === k.left ? k.held : Math.min(k.held, money);
      if (!await press(`pays ${cents} of ${k.left} of ${k.number} back on ${date}`, 'payment.creditrefund', { kind: 'customer', creditId: k.id, amountCents: cents, cashAccountId: c.account(BANK), date }, money > 0)) return;
      enter(date, k.branch, `the refund of ${k.number}`, { [AR]: used, [BANK]: -money, [FX]: money - used }, { ofCredits: used });
      k.left -= cents; k.held -= used;
    },
    revalue: async () => {
      const day = next() < 0.6 || !monthEnds.length ? today : pick(monthEnds), then = day === today ? open() : docs.filter(d => d.date <= day && d.left > 0);
      const settledLater = day !== today && (payments.some(p => !p.void && p.date > day && p.parts.some(x => x.doc.currency !== books && x.doc.date <= day)) || uses.some(u => u.date > day && u.doc.currency !== books && u.doc.date <= day));
      const moves = then.filter(d => d.currency !== books).map(d => ({ d, by: worth(d.left, rateOn(d.currency, day), d.currency, books) - d.held })).filter(m => m.by !== 0);
      const by = BRANCHES.map(branch => ({ branch, move: (['invoices', 'bills'] as const).map(side => moves.filter(m => m.d.side === side && m.d.branch === branch).reduce((s, m) => s + own(m.d) * m.by, 0)) }));
      const again = revalued.has(day), nothing = by.every(b => b.move.every(x => x === 0));
      const told = await press(`revalues on ${day} at ${foreign.map(x => `${x} ${rateOn(x, day)}`).join(', ')}`, 'period.fxrevaluation', { date: day, rates: Object.fromEntries(foreign.map(x => [x, rateOn(x, day)])) }, !settledLater && (nothing || !again));
      if (!told) return;
      assert.equal(told.posted, !nothing, `there was ${nothing ? 'nothing' : 'something'} to revalue\n${story()}`);
      if (nothing) return;
      const done = by.map(({ branch, move: [ar, ap] }) => enter(day, branch, `the revaluation of ${day}`, { [AR]: ar, [AP]: ap, [FX]: -ar - ap }, { ofRate: true }));
      revalued.set(day, { done, undone: done.map(e => back(addDays(day, 1), e)) });
    },
    undoRevaluation: async () => {
      const day = pick([...revalued.keys(), today]), done = revalued.get(day);
      // one of an earlier month has undone itself the day after
      if (!await press(`undoes the revaluation of ${day}`, 'period.fxrevaluationundo', { date: day }, Boolean(done) && day === today)) return;
      for (const e of done!.undone) entries.splice(entries.indexOf(e), 1);
      for (const e of done!.done) back(today, e);
      revalued.delete(day);
    },
  };
  const often = ['issue', 'issue', 'issue', 'issue', 'pay', 'pay', 'pay', 'pay', 'pay', 'pay', 'takePaymentBack', 'giveCredit', 'useCredit', 'useCredit', 'useCredit', 'refund', 'revalue', 'revalue', 'undoRevaluation'];

  const heldOn = (day: string, branch?: string) => {
    const sums: Record<string, number> = {};
    for (const e of entries) if (e.date <= day && (!branch || e.branch === branch)) for (const [code, cents] of Object.entries(e.amounts)) sums[code] = (sums[code] ?? 0) + cents;
    return Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0));
  };
  const owedOn = (day: string, branch?: string) => {
    const now = entries.filter(e => e.date <= day && !e.ofRate && (!branch || e.branch === branch)), sum = (of: (e: Entry) => number) => now.reduce((s, e) => s + of(e), 0);
    const credits = sum(e => e.ofCredits ?? 0);
    return { invoices: sum(e => e.amounts[AR] ?? 0) - credits, bills: 0 - sum(e => e.amounts[AP] ?? 0), credits: 0 - credits };
  };
  const report = async (path: string, params: Record<string, string>) => {
    const { status, json } = await callApi(app.base, 'GET', `/api/v1/reports/${path}?${new URLSearchParams({ workspaceId: c.id, ...params })}`, { token: app.token, headers: { 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` } });
    assert.equal(status, 200, `${path} ${JSON.stringify(json).slice(0, 300)}\n${story()}`);
    return json as Row;
  };
  const holds = async () => {
    for (const day of [pick([someDay(), ...monthEnds]), today, addDays(today, 1)]) {
      const tb = await report('trial-balance', { asOfDate: day });
      assert.deepEqual(c.byCode(tb.accounts, a => a.debit - a.credit), heldOn(day), `the trial balance on ${day}\n${story()}`);
      const branch = pick(BRANCHES), its = await report('trial-balance', { asOfDate: day, labelDimension: 'location', labelValue: branch });
      assert.deepEqual(c.byCode(its.accounts, a => a.debit - a.credit), heldOn(day, branch), `the trial balance of ${branch} on ${day}\n${story()}`);
    }
    // the day after today every revaluation has undone itself: what is owed is what the documents stand at
    const last = heldOn(addDays(today, 1));
    for (const [code, side] of [[AR, 'invoices'], [AP, 'bills']] as const) assert.equal(last[code] ?? 0, docs.filter(d => d.side === side).reduce((s, d) => s + own(d) * d.held, 0) - (side === 'invoices' ? credits.reduce((s, k) => s + k.held, 0) : 0), `what is owed on ${side}\n${story()}`);
    for (const side of ['invoices', 'bills'] as const) for (const row of await c.rows(side)) {
      const d = docs.find(x => x.id === row.id)!;
      assert.equal(row.amountPaidCents || 0, d.amount - d.left, `what is paid on ${d.number}\n${story()}`);
    }
  };

  for (let i = 0; i < 5; i += 1) await scenes.issue();
  const look = { c, books, story, next, pick, someDay, heldOn, owedOn, report, docs, credits, today, first };
  await holds();
  await also?.(look);
  for (let i = 0; i < steps; i += 1) { await scenes[pick(often)](); await holds(); await also?.(look); }
  if (process.env.LF_PLAY_STORY) console.log(story());
}
