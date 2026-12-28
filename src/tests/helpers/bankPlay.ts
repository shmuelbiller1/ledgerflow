/**
 * The play of `bank-play-postgres.test.ts` (its rules are told there): money moves at two banks, statements are brought in
 * more than once and overlapping, and their lines are booked, paid, matched and taken back in random order.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Companies, Row } from './companyJourney';
import type { BankStatementLine, Transaction } from '../../types';
import { bankClearance } from '../../areas/banking/domain/bankClearance';
import { entriesToAgree } from '../../areas/banking/domain/bankAgreement';
import { olderEntriesOf } from '../../server/services/olderEntries';
import { statementIdentities } from '../../lib/statementLines';
import { callApi } from './liveApiServer';
import { dice } from './dice';

const BOOKS = ['USD', 'EUR', 'JPY', 'KWD'];
const DIGITS: Record<string, number> = { USD: 2, EUR: 2, JPY: 0, KWD: 3 };
const TEXTS = ['Card fee', 'Transfer 0417', 'FERNHOLLOW', 'Saltmarsh  Ltd', 'Standing order', 'Refund'];
const [BANK, SECOND, AR, AP, SALES, COSTS, FEES] = ['1010', '1015', '1200', '2000', '4000', '5000', '6990'];
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

interface Entry { id?: string; paymentId?: string; doc?: { doc: Doc; cents: number }; date: string; amounts: Record<string, number>; said: string; goneOn?: string; closed?: boolean }
/** Money that moved at the bank; `line` once a statement brought it in, `entry` once the books say what it was. */
interface Move { bank: string; date: string; text: string; cents: number; line?: string; entry?: Entry; how?: 'split' | 'paid' | 'matched' | 'created' }
interface Doc { id: string; number: string; side: 'invoices' | 'bills'; date: string; left: number }

export async function playBank(app: Companies, seed: number, steps: number): Promise<void> {
  const { next, upTo, pick } = dice(seed);
  const currency = BOOKS[(seed - 1) % BOOKS.length], unit = 10 ** DIGITS[currency];
  const c = await app.company({ name: `Pinecone Press ${seed}`, currency, timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
  await app.db.collection('workspaces').doc(c.id).update({ plan: 'enterprise' });
  await c.addAccount(SECOND, 'Second Bank', 'asset', 'Cash');
  await c.addAccount(FEES, 'Bank fees of the play', 'expense', 'Expenses');
  await c.importRows('customers', [{ name: 'Fernhollow' }]);
  await c.importRows('vendors', [{ name: 'Saltmarsh' }]);
  const [customerId, vendorId] = [await c.idOf('customers', 'Fernhollow'), await c.idOf('vendors', 'Saltmarsh')];
  const today = new Date().toISOString().slice(0, 10), first = addDays(today, -60);

  const told: string[] = [];
  const story = () => `seed ${seed} (${currency}):\n  ${told.join('\n  ')}`;
  const entries: Entry[] = [], moves: Move[] = [], docs: Doc[] = [];
  const statements = new Map<string, { date: string; cents: number }>();
  let pressed = 0, numbers = 0;

  const someDay = (from = first) => { const days = Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000); return next() < 0.15 ? today : addDays(from, upTo(days + 1) - 1); };
  const amount = () => upTo(next() < 0.5 ? 400 : 90_000);
  const press = async (said: string, name: string, input: Row, expected = true): Promise<Row | null> => {
    const { status, json } = await callApi(app.base, 'POST', `/api/v1/commands/${name}`, { token: app.token, body: { workspaceId: c.id, input }, headers: { 'Idempotency-Key': randomUUID(), 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` } });
    const answer = json as Row, ok = status < 300;
    told.push(`${said}: ${ok ? 'done' : `${status} ${JSON.stringify(answer?.message ?? answer?.error)}`}`);
    assert.ok(status < 500, `${said} failed\n${story()}`);
    assert.equal(ok, expected, `${said} should be ${expected ? 'accepted' : 'refused'}\n${story()}`);
    return ok ? (answer.data ?? answer) as Row : null;
  };
  const enter = (e: Entry): Entry => { entries.push(e); return e; };
  const waiting = () => moves.filter(m => m.line && !m.entry);
  const ofBank = (e: Entry, bank: string) => e.amounts[bank] ?? 0;
  const reconcile = (said: string, operations: Row[], expected = true) => press(said, 'reconciliations.reconcile', { operations }, expected);
  const settle = (m: Move, how: Move['how'], entry: Entry) => { m.entry = entry; m.how = how; };
  const say = (m: Move) => `${m.cents} "${m.text}" of ${m.date} at ${m.bank}`;

  const post = async (side: Doc['side']) => {
    const number = `${side === 'bills' ? 'B' : 'I'}-${++numbers}`, date = someDay(), cents = amount();
    await press(`${number} of ${cents} on ${date}`, 'document.post', { action: 'create', collection: side, docId: `${c.id}_${number}`, data: { number, date, dueDate: addDays(today, 30), currency, amountCents: cents, ...(side === 'invoices'
      ? { customerId, customerName: 'Fernhollow', status: 'sent', items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: cents, amountCents: cents, accountId: c.account(SALES) }] }
      : { vendorId, vendorName: 'Saltmarsh', status: 'approved', splits: [{ accountId: c.account(COSTS), description: 'Work', amountCents: cents }] }) } });
    enter({ date, said: number, amounts: side === 'invoices' ? { [AR]: cents, [SALES]: -cents } : { [AP]: -cents, [COSTS]: cents } });
    const doc = { id: `${c.id}_${number}`, number, side, date, left: cents };
    docs.push(doc);
    return doc;
  };

  const scenes: Record<string, () => Promise<void>> = {
    /** Money moves at a bank; now and then exactly like a payment there already was, at this bank or the other. */
    move: async () => {
      const like = next() < 0.3 && pick(moves), bank = pick([BANK, SECOND]);
      const m: Move = like ? { bank: next() < 0.5 ? like.bank : bank, date: like.date, text: like.text, cents: like.cents } : { bank, date: someDay(), text: pick(TEXTS), cents: (next() < 0.4 ? 1 : -1) * amount() };
      // a statement that is agreed gets no more money
      if (m.date <= (statements.get(m.bank)?.date ?? '')) return;
      moves.push(m); told.push(`the bank moves ${say(m)}`);
    },
    issue: async () => { await post(pick(['invoices', 'bills'] as const)); },
    /** A customer or a supplier is paid through a bank, all of it or part. */
    settleAtBank: async () => {
      const doc = pick(docs.filter(d => d.left > 0));
      if (!doc) return;
      const cents = next() < 0.6 ? doc.left : upTo(doc.left), bank = pick([BANK, SECOND]), date = someDay(doc.date);
      if (date <= (statements.get(bank)?.date ?? '')) return;
      const m: Move = { bank, date, text: `${doc.side === 'invoices' ? 'FERNHOLLOW' : 'Saltmarsh  Ltd'} ${doc.number}`, cents: doc.side === 'invoices' ? cents : -cents };
      moves.push(m); told.push(`the bank moves ${say(m)}`);
    },
    /** A statement of some days of one bank, oldest or newest first, often with days that were brought in before. */
    statement: async () => {
      const bank = pick([BANK, SECOND]), from = next() < 0.4 ? first : someDay(), to = next() < 0.6 ? today : someDay(from);
      const listed = moves.filter(m => m.bank === bank && m.date >= from && m.date <= to).sort((a, b) => a.date.localeCompare(b.date));
      if (!listed.length) return;
      if (next() < 0.5) listed.reverse();
      const figure = (cents: number) => `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / unit)}${DIGITS[currency] ? `.${String(Math.abs(cents) % unit).padStart(DIGITS[currency], '0')}` : ''}`;
      const file = `Date,Description,Amount\n${listed.map(m => `${m.date},${m.text},${figure(m.cents)}`).join('\n')}\n`;
      const form = new FormData();
      form.append('workspaceId', c.id);
      form.append('file', new Blob([file], { type: 'text/csv' }), 'statement.csv');
      const res = await fetch(`${app.base}/api/upload-bank-csv`, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'X-LedgerFlow-Request': '1', 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` }, body: form });
      const read = await res.json() as Array<{ date: string; description: string; amountCents: number }>;
      assert.equal(res.status, 200, `${JSON.stringify(read)}\n${story()}`);
      assert.deepEqual(read.map(l => [l.date, l.amountCents]), listed.map(m => [m.date, m.cents]), `the statement is read as it was written\n${story()}`);
      const ids = statementIdentities(read), before = new Set(moves.map(m => m.line));
      const lines = read.map((l, i) => ({ id: `bl_${randomUUID()}`, date: l.date, description: l.description, amountCents: l.amountCents, status: 'pending', accountId: c.account(bank), importIdentity: ids[i] }));
      const fresh = listed.filter(m => !m.line);
      const answer = await press(`statement of ${bank}, ${from} to ${to}: ${listed.length} lines, ${fresh.length} new`, 'journal.bulk', { bankLines: lines });
      assert.equal(Number((answer as Row).body.skippedDuplicates) || 0, listed.length - fresh.length, `what was brought in before is left out: ${JSON.stringify(answer)}\n${story()}`);
      // lines that say the same are the same to the books: each new one gets one of them
      const stored = (await c.rows('bankLines')).filter(l => !before.has(l.id));
      for (const m of fresh) {
        const at = stored.findIndex(l => l.accountId === c.account(bank) && l.date === m.date && l.amountCents === m.cents && String(l.description).replace(/\s+/g, ' ') === m.text.replace(/\s+/g, ' '));
        assert.ok(at >= 0, `${say(m)} has a bank line\n${story()}`);
        m.line = stored.splice(at, 1)[0].id;
      }
      assert.deepEqual(stored, [], `no other bank lines\n${story()}`);
    },
    split: async () => {
      const m = pick(waiting());
      if (!m) return;
      const size = Math.abs(m.cents), one = size > 1 && next() < 0.4 ? upTo(size - 1) : size;
      const parts = [{ code: FEES, cents: one }, ...(one < size ? [{ code: COSTS, cents: size - one }] : [])], sign = Math.sign(m.cents);
      const wrong = next() < 0.1;
      const answer = await press(`books ${say(m)}${wrong ? ' one unit too high' : ''}`, 'reconciliations.banklinesplit', { id: m.line, splits: parts.map((p, i) => ({ accountId: c.account(p.code), amountCents: p.cents + (wrong && i === 0 ? 1 : 0) })) }, !wrong);
      if (answer) settle(m, 'split', enter({ id: answer.transactionId, date: m.date, said: `the booking of ${say(m)}`, amounts: { [m.bank]: m.cents, ...Object.fromEntries(parts.map(p => [p.code, -sign * p.cents])) } }));
    },
    pay: async () => {
      const m = pick(waiting().filter(x => docs.some(d => d.left >= Math.abs(x.cents) && d.date <= x.date && (d.side === 'invoices') === x.cents > 0)));
      if (!m) return;
      const size = Math.abs(m.cents), doc = pick(docs.filter(d => d.left >= size && d.date <= m.date && (d.side === 'invoices') === m.cents > 0));
      const answer = await press(`pays ${doc.number} from ${say(m)}`, 'reconciliations.banklinepay', { id: m.line, allocations: [{ documentId: doc.id, amountCents: size }] });
      doc.left -= size;
      settle(m, 'paid', enter({ id: answer!.transactionId, paymentId: answer!.paymentId, doc: { doc, cents: size }, date: m.date, said: `the payment from ${say(m)}`, amounts: { [m.bank]: m.cents, [m.cents > 0 ? AR : AP]: -m.cents } }));
    },
    /** A payment typed by a person, before or after the bank shows it. */
    typed: async () => {
      const m = pick(moves.filter(x => !x.entry && docs.some(d => d.left >= Math.abs(x.cents) && d.date <= x.date && (d.side === 'invoices') === x.cents > 0)));
      if (!m) return;
      const size = Math.abs(m.cents), doc = pick(docs.filter(d => d.left >= size && d.date <= m.date && (d.side === 'invoices') === m.cents > 0));
      const answer = await press(`types a payment of ${size} on ${doc.number} on ${m.date} at ${m.bank}`, 'payment.receive', { amountCents: size, paymentDate: m.date, cashAccountId: c.account(m.bank), ...(m.cents > 0 ? { customerId, entityName: 'Fernhollow' } : { vendorId, entityName: 'Saltmarsh' }), allocations: [{ documentId: doc.id, documentType: m.cents > 0 ? 'invoice' : 'bill', amountCents: size }] });
      doc.left -= size;
      enter({ id: answer!.transactionId ?? answer!.transactionIds?.[0], paymentId: answer!.paymentId, doc: { doc, cents: size }, date: m.date, said: `the typed payment on ${doc.number}`, amounts: { [m.bank]: m.cents, [m.cents > 0 ? AR : AP]: -m.cents } });
    },
    /** A transfer between the two banks: each bank shows its own side. */
    transfer: async () => {
      const cents = amount(), date = someDay();
      if ([BANK, SECOND].some(b => date <= (statements.get(b)?.date ?? ''))) return;
      const made = await press(`moves ${cents} from ${BANK} to ${SECOND} on ${date}`, 'journal.create', { transaction: { workspaceId: c.id, date, description: 'Between banks', currency, status: 'completed', type: 'actual', lines: [{ accountId: c.account(BANK), amountCents: -cents }, { accountId: c.account(SECOND), amountCents: cents }] } });
      const id = made!.transactionId ?? made!.transaction?.id ?? made!.id;
      assert.ok(id, `the entry has an id: ${JSON.stringify(made)}`);
      enter({ id, date, said: 'the transfer', amounts: { [BANK]: -cents, [SECOND]: cents } });
      moves.push({ bank: BANK, date, text: 'To second bank', cents: -cents }, { bank: SECOND, date, text: 'From first bank', cents });
    },
    match: async () => {
      const fits = waiting().flatMap(m => entries.filter(e => e.id && !e.goneOn && !e.closed && ofBank(e, m.bank) !== 0).map(e => ({ m, e })));
      const right = fits.filter(({ m, e }) => ofBank(e, m.bank) === m.cents), one = right.length && next() < 0.9 ? pick(right) : pick(fits);
      if (!one) return;
      const { m, e } = one, takenBy = moves.find(x => x.entry === e && x.bank === m.bank), good = ofBank(e, m.bank) === m.cents && !takenBy;
      await reconcile(`matches ${say(m)} to ${e.said}`, [{ type: 'updateBankLine', id: m.line, data: { status: 'matched', matchedTransactionId: e.id } }, { type: 'updateTransaction', id: e.id, data: { status: 'reconciled' } }], good);
      if (good) settle(m, 'matched', e);
    },
    create: async () => {
      const m = pick(waiting());
      if (!m) return;
      const id = `made_${randomUUID()}`;
      await reconcile(`makes an entry of ${say(m)}`, [
        { type: 'createTransaction', id, data: { id, workspaceId: c.id, date: m.date, description: m.text, totalAmountCents: Math.abs(m.cents), currency, status: 'reconciled', type: 'actual', lines: [{ accountId: c.account(FEES), amountCents: -m.cents }, { accountId: c.account(m.bank), amountCents: m.cents }] } },
        { type: 'updateBankLine', id: m.line, data: { status: 'matched', matchedTransactionId: id } },
      ]);
      settle(m, 'created', enter({ id, date: m.date, said: `the entry made of ${say(m)}`, amounts: { [m.bank]: m.cents, [FEES]: -m.cents } }));
    },
    /** The match alone is undone: the line waits, the entry stays. */
    unmatch: async () => {
      const m = pick(moves.filter(x => x.entry && !x.entry.closed && !x.entry.goneOn));
      if (!m) return;
      await reconcile(`undoes the match of ${say(m)}`, [{ type: 'updateBankLine', id: m.line, data: { status: 'pending', matchedTransactionId: null } }, { type: 'updateTransaction', id: m.entry!.id, data: { status: 'completed' } }]);
      m.entry = undefined; m.how = undefined;
    },
    /** The entry itself is taken back. On its own day it never was, so its line waits again; later both days count. */
    takeBack: async () => {
      const e = pick(entries.filter(x => x.id && !x.goneOn && !x.closed));
      if (!e) return;
      const date = next() < 0.6 ? e.date : someDay(e.date), its = Object.keys(e.amounts).filter(code => code === BANK || code === SECOND);
      if (its.some(b => date <= (statements.get(b)?.date ?? ''))) return;
      if (e.paymentId) await press(`takes back ${e.said} on ${date}`, 'payment.void', { paymentId: e.paymentId, date });
      else await press(`takes back ${e.said} on ${date}`, 'journal.reverse', { id: e.id, reversalDate: date, reason: 'the play' });
      e.goneOn = date;
      enter({ date, said: `the taking back of ${e.said}`, amounts: Object.fromEntries(Object.entries(e.amounts).map(([k, v]) => [k, -v])) });
      if (e.doc) e.doc.doc.left += e.doc.cents;
      if (date === e.date) for (const m of moves.filter(x => x.entry === e)) { m.entry = undefined; m.how = undefined; }
    },
    /** A statement is agreed: every entry the bank showed by that day and no statement of this bank had. What the bank did not show yet stays open. */
    agree: async () => {
      const bank = pick([BANK, SECOND]), day = someDay(), last = statements.get(bank);
      const shown = moves.filter(m => m.bank === bank && m.date <= day);
      if (!shown.length || (last && day <= last.date) || shown.some(m => !m.entry || m.entry.date > day)) return;
      const account = (await c.rows('chartAccounts')).find(a => a.id === c.account(bank)) as { id: string; name: string };
      const [transactions, finished, lines] = [await c.rows('transactions'), await c.rows('reconciliations'), await c.rows('bankLines')];
      const offered = entriesToAgree(transactions as unknown as Transaction[], account, day, finished, lines as unknown as BankStatementLine[], currency);
      const older = await olderEntriesOf(app.db as never, c.id, day, { kind: 'uncleared', id: account.id });
      assert.deepEqual(new Set(older.entries.map(e => e.id)), new Set(offered.map(o => o.entry.id)), `the server finds the same entries to agree\n${story()}`);
      const cents = shown.reduce((s, m) => s + m.cents, 0), wrong = next() < 0.2, ticked = offered.filter(o => o.seen);
      assert.equal((last?.cents ?? 0) + ticked.reduce((s, o) => s + o.amountCents, 0), cents, `what is ticked at the start agrees ${bank} on ${day}\n${story()}`);
      const input = { accountId: account.id, statementDate: day, statementBalanceCents: cents + (wrong ? 1 : 0), reconciledTransactionIds: ticked.map(o => o.entry.id) };
      if (!await press(`agrees ${bank} on ${day} at ${input.statementBalanceCents} (${ticked.length} entries)`, 'reconciliations.complete', input, !wrong)) return;
      statements.set(bank, { date: day, cents });
      for (const m of shown) m.entry!.closed = true;
      if (ticked.length) await press(`agrees ${bank} again with an entry it had`, 'reconciliations.complete', { ...input, reconciledTransactionIds: [ticked[0].entry.id], statementBalanceCents: cents + ticked[0].amountCents }, false);
    },
  };
  const often = ['move', 'move', 'move', 'move', 'issue', 'settleAtBank', 'settleAtBank', 'statement', 'statement', 'statement', 'split', 'split', 'pay', 'pay', 'typed', 'typed', 'transfer', 'match', 'match', 'match', 'create', 'unmatch', 'takeBack', 'takeBack', 'agree', 'agree'];

  const heldOn = (day: string) => {
    const sums: Record<string, number> = {};
    for (const e of entries) if (e.date <= day) for (const [code, cents] of Object.entries(e.amounts)) sums[code] = (sums[code] ?? 0) + cents;
    return Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0));
  };
  const holds = async () => {
    const [lines, transactions, invoices, bills, finished] = await Promise.all([c.rows('bankLines'), c.rows('transactions'), c.rows('invoices'), c.rows('bills'), c.rows('reconciliations')]);
    for (const day of [someDay(), addDays(today, 1)]) {
      const tb = await c.report('trial-balance', { asOfDate: day });
      assert.deepEqual(c.byCode(tb.accounts, a => a.debit - a.credit), heldOn(day), `the trial balance on ${day}\n${story()}`);
      for (const bank of [BANK, SECOND]) {
        const seen = bankClearance(c.account(bank), transactions as unknown as Transaction[], lines as unknown as BankStatementLine[], first, day, currency, finished);
        assert.equal(seen.bookBalanceCents, heldOn(day)[bank] ?? 0, `the clearance report's book balance of ${bank} on ${day}\n${story()}`);
        const shown = moves.filter(m => m.entry && m.bank === bank && m.date <= day && m.entry.date <= day).reduce((s, m) => s + m.cents, 0);
        assert.equal(seen.bankBalanceCents, shown, `what the bank should show at ${bank} on ${day}\n${story()}`);
      }
    }
    const brought = moves.filter(m => m.line);
    assert.equal(lines.length, brought.length, `one bank line for every move brought in\n${story()}`);
    for (const m of brought) {
      const line = lines.find(l => l.id === m.line)!;
      assert.deepEqual([line.status, line.matchedTransactionId ?? null], m.entry ? ['matched', m.entry.id] : ['pending', null], `the line ${say(m)}\n${story()}`);
    }
    for (const row of [...invoices, ...bills]) {
      const d = docs.find(x => x.id === row.id)!;
      assert.equal(row.amountCents - (row.amountPaidCents || 0), d.left, `what is open on ${d.number}\n${story()}`);
    }
    const said = await c.matches();
    assert.equal(said.waiting, waiting().length, `how many lines wait\n${story()}`);
    for (const found of said.matches as Row[]) {
      const m = moves.find(x => x.line && x.line === found.line.id);
      assert.ok(m && !m.entry, `only a waiting line is given a match: ${JSON.stringify(found)}\n${story()}`);
      const there = entries.some(e => e.id && !e.goneOn && ofBank(e, m!.bank) === m!.cents && Math.abs(Date.parse(e.date) - Date.parse(m!.date)) <= 14 * 86_400_000 && !moves.some(x => x.entry === e && x.bank === m!.bank));
      if (there) assert.ok(found.reasons.includes('alreadyRecorded'), `the same money is in the books: ${JSON.stringify(found)}\n${story()}`);
    }
  };

  for (let i = 0; i < 4; i += 1) { await scenes.move(); await scenes.issue(); }
  await holds();
  for (let i = 0; i < steps; i += 1) { await scenes[pick(often)](); await holds(); }
  if (process.env.LF_PLAY_STORY) console.log(story());
}
