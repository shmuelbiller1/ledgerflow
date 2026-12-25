/**
 * Several people at once (#1659): three people press buttons in the same moment against the real server and a real database.
 * They pay the same invoice, correct the same bill, void what another one is paying, use one credit twice, sell the same goods,
 * press a button twice, and close the month while the others post in it. The second calculation knows only who was told "done":
 *   nothing counted twice or lost   the documents, the bank, what is owed, sales, costs and stock are what the accepted presses say
 *   nothing half done               a document is one of the versions somebody saved, whole
 *   a closed month stays            what the month said when it was closed is what it says until it is opened again
 *   the late one is told why        every refusal is a 4xx with a sentence, never a failure of the program
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one (7,8,9 those three), LF_PLAY_STEPS=45 makes them
 * longer, LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice } from './helpers/dice';

const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4];
const ROUNDS = Number(process.env.LF_PLAY_STEPS) || 14;
/** The books' currency, a usual price in its smallest unit, and a foreign currency: how many of the books' smallest units one of its smallest units is. */
const BOOKS = [
  { books: 'USD', price: 30_000, foreign: 'JPY', rate: 0.0067, each: 0.67 },
  { books: 'EUR', price: 30_000, foreign: 'USD', rate: 0.9137, each: 0.9137 },
  { books: 'JPY', price: 9_000, foreign: 'USD', rate: 151.37, each: 1.5137 },
  { books: 'KWD', price: 90_000, foreign: 'EUR', rate: 0.3347, each: 3.347 },
];
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

interface Told { status: number; body: Row; ok: boolean }
type State = 'draft' | 'live' | 'void';
/** A document as the second calculation knows it. */
interface Doc { id: string; number: string; kind: 'invoices' | 'bills'; each: number; date: string; units: number; amount: number; state: State; paid: Map<string, number>; row?: Row }

describe('several people at once', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('together-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, price, foreign, rate, each } = BOOKS[(seed - 1) % BOOKS.length];
    const c = await app.company({ name: `Wren & Tallow ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: ['Quayside'] } } });
    await c.importRows('customers', [{ name: 'Fernhollow' }]);
    await c.importRows('vendors', [{ name: 'Saltmarsh' }]);
    await c.importRows('items', [{ name: 'Candle', sku: 'CAN' }]);
    await c.run('workspace.settings', { defaultAccountMappings: { revenue: c.account('4000') } });
    const [customerId, vendorId, itemId] = [await c.idOf('customers', 'Fernhollow'), await c.idOf('vendors', 'Saltmarsh'), await c.idOf('inventory', 'Candle')];
    const bank = c.account('1010');
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for one person
    const ada = await c.colleague('ada'), bo = await c.colleague('bo');
    await c.run('workspace.updaterole', { targetUid: ada.uid, role: 'accountant' });
    await c.run('workspace.updaterole', { targetUid: bo.uid, role: 'bookkeeper' });
    const people = [app.token, ada.token, bo.token];
    const names = ['Owner', 'Ada', 'Bo'];

    const steps: string[] = [];
    const story = () => `seed ${seed} (${books}):\n  ${steps.join('\n  ')}`;
    const docs = new Map<string, Doc>(), payments = new Map<string, { doc: Doc; amount: number; void: boolean }>();
    const credits = new Map<string, { doc: Doc; amount: number; used: number }>();
    const entriesByHand = new Map<string, { date: string; amount: number }>();
    let refunded = 0, refundsAway = 0;
    const closed = new Map<string, Row[]>();
    let opened = false;
    let pressed = 0, number = 0, month = 1, atOnce: Array<{ said: string; press: Promise<Told>; done?: (told: Told) => void }> = [];

    const dayIn = (m: number) => `2026-${String(m).padStart(2, '0')}-${String(upTo(28)).padStart(2, '0')}`;
    const someDay = () => dayIn(next() < 0.35 ? Math.max(1, month - 1) : month);
    /** Somebody presses a button now, without waiting for the others. */
    const press = (said: string, name: string, input: Row, done?: (told: Told) => void, more: { key?: string; who?: number } = {}) => {
      const who = more.who ?? Math.floor(next() * people.length);
      const answer = callApi(app.base, 'POST', `/api/v1/commands/${name}`, { token: people[who], body: { workspaceId: c.id, input }, headers: { 'Idempotency-Key': more.key ?? randomUUID(), 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` } })
        .then(({ status, json }) => ({ status, body: json as Row, ok: status < 300 }));
      atOnce.push({ said: `${names[who]}: ${said}`, press: answer, done });
    };
    /** Everything pressed so far has its answer; what was accepted goes into the second calculation. */
    const settle = async () => {
      const round = atOnce; atOnce = [];
      const answers = await Promise.all(round.map(r => r.press));
      steps.push(`--- together:`, ...round.map((r, i) => `${r.said}: ${answers[i].ok ? 'done' : `${answers[i].status} ${answers[i].body?.message ?? answers[i].body?.error}`}`));
      answers.forEach((told, i) => {
        assert.ok(told.status < 500 && told.status !== 429, `a press failed (${told.status}) ${JSON.stringify(told.body)}\n${story()}`);
        if (!told.ok) assert.match(String(told.body?.message ?? told.body?.error ?? ''), /\w+ \w+ \w+/, `the late one is told why: ${JSON.stringify(told.body)}\n${story()}`);
        if (told.ok) round[i].done?.(told);
      });
    };

    const body = (d: Doc, units = d.units, amount = d.amount, state: State = d.state): Row => {
      const money = d.each === 1 ? { currency: books } : { currency: foreign, exchangeRate: rate };
      const both = { number: d.number, date: d.date, dueDate: '2026-12-31', ...money, amountCents: amount };
      return d.kind === 'invoices'
        ? { ...both, customerId, customerName: 'Fernhollow', status: state === 'live' ? 'sent' : state, items: [{ id: 'l1', description: `${units} candles`, itemId, quantity: units, rateCents: amount / units, amountCents: amount, accountId: c.account('4000') }] }
        : { ...both, vendorId, vendorName: 'Saltmarsh', status: state === 'live' ? 'approved' : state, splits: [{ accountId: c.account('1300'), description: `${units} candles`, itemId, quantity: units, amountCents: amount }] };
    };
    const newDoc = (kind: Doc['kind'], date = someDay(), state: State = 'live'): Doc => {
      const units = kind === 'bills' ? 5 + upTo(20) : upTo(4), away = next() < 0.35;
      return { id: `${c.id}_${++number}`, number: `${kind === 'bills' ? 'B' : 'I'}-${number}`, kind, each: away ? each : 1, date, units, amount: units * Math.max(1, Math.round(price * (0.3 + next()) / (away ? each : 1) / 10)), state, paid: new Map() };
    };
    const live = (kind?: Doc['kind']) => [...docs.values()].filter(d => d.state === 'live' && (!kind || d.kind === kind));
    const paidOf = (d: Doc) => sum([...d.paid.values()]);
    const save = (d: Doc, more: { key?: string; who?: number } = {}) => press(`${d.number} on ${d.date}, ${d.units} for ${d.amount}${d.each === 1 ? '' : ` ${foreign}`}`, 'document.post', { action: 'create', collection: d.kind, docId: d.id, data: body(d) }, () => { docs.set(d.id, d); }, more);
    const pay = (d: Doc, amount: number, more: { key?: string; who?: number } = {}) => press(`pays ${amount} on ${d.number}`, 'payment.receive', {
      amountCents: amount, paymentDate: dayIn(month), cashAccountId: bank, ...(d.kind === 'invoices' ? { customerId, entityName: 'Fernhollow' } : { vendorId, entityName: 'Saltmarsh' }),
      allocations: [{ documentId: d.id, documentType: d.kind === 'invoices' ? 'invoice' : 'bill', amountCents: amount }],
    }, told => {
      const id = String((told.body.data ?? told.body).paymentId);
      payments.set(id, { doc: d, amount, void: false }); d.paid.set(id, amount);
    }, more);
    /** The versions of each document that were saved in this round: it must be one of them now, whole. A void changes only the state. */
    const versions = new Map<string, Array<{ units?: number; amount?: number; state: State }>>();
    const saved = (d: Doc, version: { units?: number; amount?: number; state: State }) => () => { versions.set(d.id, [...(versions.get(d.id) ?? []), version]); };
    const voidDoc = (d: Doc) => press(`voids ${d.number}`, 'document.post', { action: 'update', collection: d.kind, docId: d.id, data: { status: 'void' } }, saved(d, { state: 'void' }));
    const correct = (d: Doc, state: State = d.state) => {
      const units = upTo(d.kind === 'bills' ? 25 : 4), amount = units * Math.max(1, Math.round(price * (0.3 + next()) / d.each / 10));
      press(`corrects ${d.number} to ${units} for ${amount}${state === d.state ? '' : ` and makes it ${state}`}`, 'document.post', { action: 'update', collection: d.kind, docId: d.id, data: body(d, units, amount, state) }, saved(d, { units, amount, state }));
    };
    const send = (d: Doc) => press(`sends ${d.number} as it is, ${d.units} for ${d.amount}`, 'document.post', { action: 'update', collection: d.kind, docId: d.id, data: body(d, d.units, d.amount, 'live') }, saved(d, { units: d.units, amount: d.amount, state: 'live' }));
    const sendOnly = (d: Doc) => press(`sends ${d.number}`, 'document.post', { action: 'update', collection: d.kind, docId: d.id, data: { status: d.kind === 'invoices' ? 'sent' : 'approved' } }, saved(d, { state: 'live' }));
    /** Two forms opened at the same time, each saved with other figures: the second would put the first one's change away unseen. */
    const forms = new Map<string, number>();
    const fromForm = (d: Doc) => {
      const units = upTo(d.kind === 'bills' ? 25 : 4), amount = units * Math.max(1, Math.round(price * (0.3 + next()) / d.each / 10));
      const done = saved(d, { units, amount, state: d.state }), same = units === d.units && amount === d.amount;
      press(`saves the form of ${d.number} with ${units} for ${amount}`, d.kind === 'invoices' ? 'invoice.update' : 'bill.update', { id: d.id, data: body(d, units, amount), opened: d.row }, () => { done(); if (!same) forms.set(d.id, (forms.get(d.id) ?? 0) + 1); });
    };
    /** Only a note is new, but the form sends the whole document as it was when it was opened. */
    const note = (d: Doc) => {
      const { units, amount, state } = d;
      press(`adds a note to ${d.number}, opened at ${units} for ${amount}`, 'document.post', { action: 'update', collection: d.kind, docId: d.id, data: { ...body(d), notes: `Call first ${++number}` } }, saved(d, { units, amount, state }));
    };
    const idOf = (told: Told) => String((told.body.data ?? told.body).transaction?.id ?? (told.body.data ?? told.body).transactionId ?? (told.body.data ?? told.body).id);
    const entry = (date = someDay()) => {
      const amount = upTo(price);
      press(`entry of ${amount} on ${date}`, 'journal.create', { transaction: { workspaceId: c.id, date, description: 'Van hire', currency: books, status: 'completed', type: 'actual', lines: [{ accountId: c.account('5000'), amountCents: amount }, { accountId: bank, amountCents: -amount }] } }, told => { entriesByHand.set(idOf(told), { date, amount }); });
    };

    const scenes: Record<string, () => void> = {
      twoPay: () => { const d = pick(live()); if (d) for (let i = 0; i < 2 + upTo(2) - 1; i += 1) pay(d, next() < 0.6 ? d.amount : upTo(d.amount)); },
      twoCorrect: () => { const d = pick(live()); if (d) { correct(d); correct(d); if (next() < 0.3) correct(d); } },
      twoForms: () => { const d = pick([...docs.values()].filter(x => x.state !== 'void' && !x.paid.size)); if (d) { fromForm(d); fromForm(d); if (next() < 0.4) note(d); } },
      noteAndCorrect: () => { const d = pick(live()); if (d) for (const what of next() < 0.5 ? [note, correct] : [correct, note, note]) what(d); },
      drafts: () => {
        const d = pick([...docs.values()].filter(x => x.state === 'draft'));
        if (!d) { for (const _ of [1, 2]) save(newDoc(pick(['bills', 'invoices']), someDay(), 'draft')); return; }
        for (const what of pick([[send, correct], [sendOnly, correct], [sendOnly, note], [send, voidDoc], [sendOnly, send], [sendOnly, voidDoc, correct]])) what(d);
      },
      payAndCorrect: () => { const d = pick(live()); if (d) { pay(d, d.amount); correct(d); } },
      payAndVoid: () => { const d = pick(live()); if (d) { pay(d, upTo(d.amount)); voidDoc(d); } },
      voidTwice: () => { const d = pick(live()); if (d) { voidDoc(d); voidDoc(d); if (next() < 0.5) correct(d); } },
      pressTwice: () => {
        const key = randomUUID(), d = newDoc(pick(['bills', 'invoices']));
        save(d, { key, who: 1 }); save(d, { key, who: 1 });
        const old = pick(live()), again = randomUUID();
        if (old) { const amount = upTo(old.amount); pay(old, amount, { key: again, who: 2 }); pay(old, amount, { key: again, who: 2 }); }
      },
      voidPaymentTwice: () => {
        const list = [...payments].filter(([, p]) => !p.void), chosen = pick(list);
        if (!chosen) return;
        const [id, p] = chosen;
        for (const _ of [1, 2]) press(`voids the payment of ${p.amount} on ${p.doc.number}`, 'payment.void', { paymentId: id, date: dayIn(month) }, () => { p.void = true; p.doc.paid.delete(id); });
        if (next() < 0.5) pay(p.doc, p.doc.amount);
      },
      creditTwice: () => {
        const open = [...credits].filter(([, k]) => k.used < k.amount), chosen = pick(open);
        if (chosen) {
          const [id, k] = chosen;
          for (const d of [k.doc, pick(live('invoices').filter(x => x.each === k.doc.each)), k.doc]) {
            const amount = Math.min(k.amount, d?.amount ?? 0);
            if (d && amount > 0) press(`uses ${amount} of the credit of ${k.amount} on ${d.number}`, 'payment.creditapply', { kind: 'customer', creditId: id, documentId: d.id, amountCents: amount, date: dayIn(month) }, () => { k.used += amount; d.paid.set(randomUUID(), amount); });
          }
          return;
        }
        const d = pick(live('invoices'));
        if (!d) return;
        const no = `CN-${++number}`, amount = upTo(d.amount), id = `${c.id}_${no}`;
        for (const _ of [1, 2]) press(`credit note ${no} of ${amount} on ${d.number}`, 'document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number: no, customerId, customerName: 'Fernhollow', invoiceId: d.id, date: dayIn(month), status: 'open', ...(d.each === 1 ? { currency: books } : { currency: foreign, exchangeRate: rate }), amountCents: amount, remainingCents: amount } }, () => { credits.set(id, { doc: d, amount, used: 0 }); });
      },
      refundTwice: () => {
        const chosen = pick([...credits].filter(([, k]) => k.used < k.amount));
        if (!chosen) { scenes.creditTwice(); return; }
        const [id, k] = chosen, amount = upTo(k.amount - k.used);
        for (const _ of [1, 2]) press(`pays ${amount} of the credit of ${k.amount} back`, 'payment.creditrefund', { kind: 'customer', creditId: id, amountCents: amount, cashAccountId: bank, date: dayIn(month) }, () => { k.used += amount; refunded += Math.round(amount * k.doc.each); if (k.doc.each !== 1) refundsAway += 1; });
        press(`uses ${k.amount - k.used} of the same credit on ${k.doc.number}`, 'payment.creditapply', { kind: 'customer', creditId: id, documentId: k.doc.id, amountCents: k.amount - k.used, date: dayIn(month) }, () => { k.doc.paid.set(randomUUID(), k.amount - k.used); k.used = k.amount; });
      },
      undoEntryTogether: () => {
        const chosen = pick([...entriesByHand]);
        if (!chosen) { entry(); return; }
        const [id, e] = chosen, reverse = () => press(`reverses the entry of ${e.amount} on ${e.date}`, 'journal.reverse', { id, reversalDate: dayIn(month), reason: 'Entered twice' }, () => { entriesByHand.delete(id); });
        reverse(); reverse();
        const amount = upTo(price);
        if (next() < 0.5) press(`corrects the same entry to ${amount}`, 'journal.reverse', { id, reversalDate: dayIn(month), reason: 'Wrong amount', replacement: { date: dayIn(month), description: 'Van hire', lines: [{ accountId: c.account('5000'), amountCents: amount }, { accountId: bank, amountCents: -amount }] } }, told => { entriesByHand.delete(id); entriesByHand.set(String((told.body.data ?? told.body).replacement?.id), { date: '', amount }); });
      },
      sellTogether: () => { save(newDoc('invoices')); save(newDoc('invoices')); save(newDoc('bills')); },
      post: () => { entry(); entry(); },
      close: () => {
        if (month > 11) return;
        const m = `2026-${String(month).padStart(2, '0')}`;
        entry(dayIn(month)); save(newDoc('invoices', dayIn(month)));
        press(`closes ${m}`, 'period.close', { mode: 'hard', month: m }, () => { closed.set(m, []); month += 1; }, { who: 0 });
        entry(dayIn(month)); save(newDoc('bills', dayIn(month)));
      },
      reopen: () => {
        const last = [...closed.keys()].sort().at(-1);
        if (!last) return;
        press(`opens ${last} again`, 'period.reopen', { month: last, reason: 'A bill came late' }, () => { opened = true; for (const m of [...closed.keys()]) if (m >= last) closed.delete(m); month = Number(last.slice(5)); }, { who: 0 });
        entry(`${last}-15`);
      },
    };
    const often = ['twoForms', 'twoForms', 'twoPay', 'twoPay', 'twoPay', 'twoCorrect', 'twoCorrect', 'noteAndCorrect', 'noteAndCorrect', 'noteAndCorrect', 'payAndCorrect', 'payAndCorrect', 'drafts', 'drafts', 'drafts', 'payAndVoid', 'voidTwice', 'pressTwice', 'pressTwice', 'voidPaymentTwice', 'creditTwice', 'creditTwice', 'creditTwice', 'refundTwice', 'refundTwice', 'undoEntryTogether', 'undoEntryTogether', 'sellTogether', 'post', 'close', 'close', 'reopen'];

    /** What must hold when everybody has their answer. */
    const holds = async () => {
      const [entries, invoices, bills, notes, paid, items] = await Promise.all(['transactions', 'invoices', 'bills', 'creditNotes', 'payments', 'inventory'].map(c.rows));
      const rows = [...invoices, ...bills];
      assert.deepEqual(rows.map(d => d.number).sort(), [...docs.values()].map(d => d.number).sort(), `the documents are the accepted ones, each once\n${story()}`);
      for (const d of docs.values()) {
        const row = rows.find(x => x.id === d.id)!, line = (row.items ?? row.splits)[0];
        const state = row.status === 'void' || row.status === 'draft' ? row.status : 'live', was = [{ units: d.units, amount: d.amount }, ...(versions.get(d.id) ?? [])];
        const choices = (versions.get(d.id) ?? [{ units: d.units, amount: d.amount, state: d.state }]).flatMap(v => (v.units ? [v] : was.filter(w => w.units).map(w => ({ ...w, state: v.state }))));
        assert.ok(choices.some(v => row.amountCents === v.amount && line.quantity === v.units && line.amountCents === v.amount && state === v.state), `${d.number} is one of the versions saved, whole: ${JSON.stringify([line.quantity, row.amountCents, line.amountCents, state])}, not one of ${JSON.stringify(choices)}\n${story()}`);
        [d.units, d.amount, d.state, d.row] = [line.quantity, row.amountCents, state, row];
        assert.ok((forms.get(d.id) ?? 0) <= 1, `${d.number}: ${forms.get(d.id)} forms opened at the same time each put their figures over the other's\n${story()}`);
        assert.ok(paidOf(d) <= d.amount, `${d.number}: ${paidOf(d)} paid of ${d.amount}\n${story()}`);
        assert.equal(row.amountPaidCents || 0, paidOf(d), `${d.number}: what is paid\n${story()}`);
        if (d.state !== 'live') assert.equal(paidOf(d), 0, `${d.number} is ${d.state} and nothing is paid on it\n${story()}`);
        else assert.equal(row.status === 'paid', paidOf(d) === d.amount, `${d.number} is ${row.status} with ${paidOf(d)} of ${d.amount} paid\n${story()}`);
      }
      versions.clear(); forms.clear();
      assert.equal(paid.filter(p => p.status !== 'void').length, [...payments.values()].filter(p => !p.void).length, `each accepted payment once\n${story()}`);
      for (const [id, k] of credits) {
        assert.ok(k.used <= k.amount, `a credit of ${k.amount} was used for ${k.used}\n${story()}`);
        assert.equal(notes.find(n => n.id === id)?.remainingCents, k.amount - k.used, `what is left of the credit\n${story()}`);
      }
      /** A line in the books' currency: what it says itself, or its amount at the entry's rate. */
      const booked = (t: Row, l: Row): number => Number(l.baseAmountCents ?? (t.currency === foreign ? Math.sign(l.amountCents) * Math.round(Math.abs(l.amountCents) * each) : l.amountCents));
      const posted = (code: string, list = entries) => sum(list.flatMap(t => (t.lines as Row[]).filter(l => l.accountId === c.account(code)).map(l => booked(t, l))));
      for (const t of entries) assert.equal(sum(t.lines.map((l: Row) => booked(t, l))), 0, `"${t.description}" balances\n${story()}`);
      const money = (cents: number, d: Doc) => Math.round(cents * d.each);
      const alive = [...payments.values()].filter(p => !p.void);
      const cash = sum(alive.map(p => (p.doc.kind === 'invoices' ? 1 : -1) * money(p.amount, p.doc))) - sum([...entriesByHand.values()].map(e => e.amount)) - refunded;
      // an entry kept in another currency may put an exact half either way, so such a refund may be one unit off
      assert.ok(Math.abs(posted('1010') - cash) <= refundsAway, `the bank is what was paid: ${posted('1010')} in the books, ${cash} paid\n${story()}`);
      const given = [...credits.values()];
      assert.equal(posted('4000'), sum(given.map(k => money(k.amount, k.doc))) - sum(live('invoices').map(d => money(d.amount, d))), `the sales are the invoices less the credits\n${story()}`);
      // each part paid in another currency is rounded once
      const parts = alive.length + given.length * 2;
      const owed = (kind: Doc['kind']) => sum(live(kind).map(d => money(d.amount, d) - paidOf(d) * d.each));
      const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= parts, `${what}: ${a} in the books, ${b} on the documents\n${story()}`);
      near(posted('1200'), owed('invoices') - sum(given.map(k => (k.amount - k.used) * k.doc.each)), 'what customers owe');
      near(-posted('2000'), owed('bills'), 'what is owed to suppliers');
      const units = sum(live('bills').map(d => d.units)) - sum(live('invoices').map(d => d.units));
      assert.equal(items.find(i => i.id === itemId)?.quantityAtHand ?? 0, units, `the candles on hand\n${story()}`);
      const moves = await c.rows('stockMoves');
      assert.equal(sum(moves.map(m => m.quantity)), units, `the stock history\n${story()}`);
      assert.equal(sum(moves.map(m => m.valueCents)), posted('1300'), `the stock history and the Inventory account\n${story()}`);
      // answers may come in another order than the saves: a month closed at the moment an earlier one was opened again is open
      // when the opening was saved last. The books say which; without an opening a closed month is closed.
      const through = String((await app.db.collection('workspaces').doc(c.id).get()).data()?.lockDate ?? '').slice(0, 7);
      for (const m of [...closed.keys()].filter(x => x > through)) {
        assert.ok(opened, `${m} was closed and is open, and nobody opened it\n${story()}`);
        closed.delete(m); month = Math.min(month, Number(m.slice(5)));
      }
      opened = false;
      for (const [m, then] of closed) {
        const now = entries.filter(t => String(t.date).slice(0, 7) <= m).map(t => ({ id: t.id, date: t.date, status: t.status, currency: t.currency, lines: t.lines })).sort((a, b) => a.id.localeCompare(b.id));
        if (!then.length) {
          closed.set(m, now);
          // what the month was closed with holds all of its entries: none slipped in while it was being closed
          const kept = (await c.rows('periods')).find(x => x.periodId === m)?.closingSnapshot, atClose = new Map<string, number>();
          const counted = now.filter(t => t.status !== 'draft' && t.status !== 'void');
          for (const t of counted) for (const l of t.lines as Row[]) atClose.set(l.accountId, (atClose.get(l.accountId) ?? 0) + booked(t, l));
          assert.deepEqual(Object.fromEntries((kept?.accounts ?? []).map((x: Row) => [x.accountId, x.cents])), Object.fromEntries([...atClose].filter(([, cents]) => cents !== 0)), `${m} was closed with the balances of all its entries\n${story()}`);
        }
        else assert.deepEqual(now, then, `${m} is closed and says what it said\n${story()}`);
      }
    };

    for (const kind of ['bills', 'bills', 'invoices', 'invoices'] as const) save(newDoc(kind));
    await settle(); await holds();
    for (let i = 0; i < ROUNDS; i += 1) {
      for (let j = 0; j < 1 + upTo(2); j += 1) scenes[pick(often)]();
      await settle(); await holds();
    }
    await c.booksAgree('2026-01-01', '2026-12-31', 'location', ['Quayside']);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
