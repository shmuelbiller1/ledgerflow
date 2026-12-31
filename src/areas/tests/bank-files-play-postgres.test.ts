/**
 * #1659 Bank: two bank accounts played in a random order against the real program: statement files that overlap, come twice,
 * out of order and in the middle of a day; one line for several invoices, part payments and money in advance; fees; transfers
 * between the two accounts; matches taken back, payments voided, entries reversed; statements finished in any order.
 * The play keeps its own account of what the bank did and what was recorded, and never asks the program for it:
 *   after every step   the bank lines are the ones in the files, once each; an entry clears one line in an account; the books
 *                      hold what was recorded; the clearance report says the bank has what cleared; nothing is marked as
 *                      reconciled that no line and no statement holds
 *   a statement        is finished when, and only when, the entries on it add up to what the bank says
 *   at the end         every line is dealt with, both accounts are reconciled to the bank's last balance, the reports agree
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one, LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { generateImportIdentity } from '../lib/algorithms';
import { bankClearance } from '../areas/banking/domain/bankClearance';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;
const BANKS = ['1010', '1020'] as const;
type Bank = typeof BANKS[number];
/** A line at the bank. */
interface AtBank { bank: Bank; date: string; text: string; amount: number }
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const other = (bank: Bank): Bank => (bank === '1010' ? '1020' : '1010');
const byText = (a: string, b: string) => a.localeCompare(b);

describe('the bank in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('bank-files-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of playsOf([1, 2, 3, 4, 5, 6, 7007, 7012])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = ['EUR', 'JPY', 'KWD'][seed % 3];
    // some people do not say which account a file is of; then the two banks word their lines differently
    const named = seed % 4 !== 0;
    const c: Company = await app.company({ name: `Heron & Quill ${seed}`, kinds: ['software_agency'], currency: books, timezone: 'Europe/Dublin', labels: { project: { values: ['Alpha'] } } });
    await c.addAccount('1020', 'Savings', 'asset', 'Cash');
    await c.addAccount('2390', 'Customer Deposits', 'liability', 'Other');
    await c.addAccount('5990', 'Bank charges', 'expense', 'Expense');
    await c.run('workspace.settings', { defaultAccountMappings: { 'customer deposits': c.account('2390') } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    const customerId = await c.idOf('customers', 'Acme');
    const idOf = { 1010: c.account('1010'), 1020: c.account('1020') } as Record<Bank, string>;

    const steps: string[] = [];
    const story = () => `seed ${seed} (${books}${named ? '' : ', files name no account'}):\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const today = () => `2026-${String(3 + Math.floor((day - 1) / 28)).padStart(2, '0')}-${String(1 + (day - 1) % 28).padStart(2, '0')}`;

    // what the play itself knows
    const atBank: AtBank[] = [];
    const inFiles = new Map<string, number>();
    const inBooks: Record<Bank, number> = { 1010: 0, 1020: 0 };
    /** the entry a line of the books' list holds */
    const heldBy = new Map<string, string>();
    /** the entry of the payment a line made */
    const made = new Map<string, string>();
    /** entry → its money in each account */
    const moved = new Map<string, Partial<Record<Bank, number>>>();
    const statements: Array<{ bank: Bank; date: string; balance: number; entries: Set<string> }> = [];
    const keyOf = (l: AtBank) => JSON.stringify([named ? l.bank : '', l.date, l.text, l.amount]);
    const word = (bank: Bank, text: string) => (named ? text : `${text} ${bank}`);

    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500 && answer.status !== 429, `a step failed (${answer.status})\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };
    const post = (entry: string, legs: Partial<Record<Bank, number>>) => {
      moved.set(entry, legs);
      for (const bank of BANKS) inBooks[bank] += legs[bank] ?? 0;
    };
    const lineRows = () => c.rows('bankLines');
    const bankOf = (l: Row): Bank => (l.accountId ? (l.accountId === idOf['1010'] ? '1010' : '1020') : String(l.description).endsWith('1020') ? '1020' : '1010');
    const onStatement = (bank: Bank, entry: string) => statements.some(s => s.bank === bank && s.entries.has(entry));
    /** What cleared in an account: what its lines hold, and what a finished statement has even after a match was taken back. */
    const clearedIn = (bank: Bank, lines: Row[]) => {
      const held = new Set(lines.filter(l => heldBy.has(l.id) && bankOf(l) === bank).map(l => String(heldBy.get(l.id))));
      for (const s of statements) if (s.bank === bank) for (const entry of s.entries) held.add(entry);
      return held;
    };
    const pending = async () => (await lineRows()).filter(l => l.status === 'pending');
    const entryNamed = async (description: string) => {
      const found = (await c.rows('transactions')).find(t => t.description === description);
      assert.ok(found, description);
      return found.id as string;
    };

    const holds = async () => {
      const [lines, entries, finished] = await Promise.all([lineRows(), c.rows('transactions'), c.rows('reconciliations')]);
      const stored = new Map<string, number>();
      for (const l of lines) { const key = JSON.stringify([named ? bankOf(l) : '', l.date, l.description, l.amountCents]); stored.set(key, (stored.get(key) ?? 0) + 1); }
      const list = (m: Map<string, number>) => [...m].map(([key, n]) => `${key} x${n}`).toSorted(byText);
      assert.deepEqual(list(stored), list(inFiles), `the bank lines are those of the files\n${story()}`);
      for (const l of lines) {
        assert.equal(l.status === 'matched' ? l.matchedTransactionId : undefined, heldBy.get(l.id), `line "${l.description}" ${l.amountCents} is ${l.status}\n${story()}`);
        const entry = heldBy.get(l.id);
        if (entry) assert.equal(moved.get(entry)?.[bankOf(l)], l.amountCents, `the entry moved what the line says\n${story()}`);
      }
      for (const bank of BANKS) {
        const has = lines.filter(l => bankOf(l) === bank).flatMap(l => heldBy.get(l.id) ?? []);
        assert.equal(new Set(has).size, has.length, `an entry clears one line in ${bank}\n${story()}`);
        const said = bankClearance(idOf[bank], entries as never, lines as never, '2020-01-01', '2027-12-31', books, finished);
        assert.equal(said.bookBalanceCents, inBooks[bank], `the books hold what was recorded in ${bank}\n${story()}`);
        assert.equal(said.bankBalanceCents, sum([...clearedIn(bank, lines)].map(entry => moved.get(entry)?.[bank] ?? 0)), `the bank has what cleared in ${bank}\n${story()}`);
      }
      const somewhere = new Set([...heldBy.values(), ...statements.flatMap(s => [...s.entries])]);
      for (const t of entries) if (t.status === 'reconciled') assert.ok(somewhere.has(t.id), `"${t.description}" is marked as reconciled and nothing holds it\n${story()}`);
    };

    const openInvoices = async () => (await c.rows('invoices')).filter(i => i.amountCents > (i.amountPaidCents || 0));
    const importFile = async (bank: Bank, from: string, to: string) => {
      const file = atBank.filter(l => l.bank === bank && l.date >= from && l.date <= to);
      if (!file.length) return;
      if (next() < 0.5) file.reverse();
      const seen = new Map<string, number>(), counts = new Map<string, number>();
      const bankLines = file.map(l => {
        const alike = JSON.stringify([l.date, Math.abs(l.amount), l.text]), occurrence = seen.get(alike) ?? 0;
        seen.set(alike, occurrence + 1);
        counts.set(keyOf(l), (counts.get(keyOf(l)) ?? 0) + 1);
        return { id: `${c.id}_l${++number}`, date: l.date, description: l.text, amountCents: l.amount, status: 'pending', ...(named ? { accountId: idOf[bank] } : {}), importIdentity: generateImportIdentity('statement_csv', 'line', { date: l.date, amountCents: l.amount, description: l.text }, occurrence) };
      });
      assert.ok(await step(`file of ${bank}, ${from} to ${to}, ${file.length} lines`, 'journal.bulk', { bankLines }), story());
      for (const [key, count] of counts) inFiles.set(key, Math.max(inFiles.get(key) ?? 0, count));
    };
    const matchInput = (line: Row, entry: string) => ({ operations: [
      { type: 'updateBankLine', id: line.id, data: { status: 'matched', matchedTransactionId: entry } },
      { type: 'updateTransaction', id: entry, data: { status: 'reconciled' } },
    ] });
    /** Entries that moved what this line says, and whether another line has that movement already. */
    const candidates = (line: Row, lines: Row[]) => {
      const bank = bankOf(line), taken = new Set(lines.filter(l => bankOf(l) === bank).flatMap(l => heldBy.get(l.id) ?? []));
      return [...moved].filter(([, legs]) => legs[bank] === line.amountCents).map(([entry]) => ({ entry, free: !taken.has(entry) }));
    };
    const split = async (line: Row) => {
      const amount = Math.abs(line.amountCents), first = amount > 1 && next() < 0.4 ? upTo(amount - 1) : amount;
      const splits = [{ accountId: c.account(line.amountCents > 0 ? '4000' : '5990'), amountCents: first }, ...(first < amount ? [{ accountId: c.account('5990'), amountCents: amount - first }] : [])];
      const done = await step(`"${line.description}" ${line.amountCents} over ${splits.length} accounts`, 'reconciliations.banklinesplit', { id: line.id, bankAccountId: idOf[bankOf(line)], splits });
      assert.ok(done, story());
      post(done.transactionId, { [bankOf(line)]: line.amountCents });
      heldBy.set(line.id, done.transactionId);
    };
    const match = async (line: Row) => {
      const found = candidates(line, await lineRows());
      const choice = found.find(e => e.free) && next() < 0.85 ? found.find(e => e.free) : pick(found);
      if (!choice) return false;
      const single = next() < 0.3;
      const [name, input]: [string, Row] = single
        ? ['reconciliations.bankline', { id: line.id, data: { status: 'matched', matchedTransactionId: choice.entry } }]
        : ['reconciliations.reconcile', matchInput(line, choice.entry)];
      const done = await step(`"${line.description}" ${line.amountCents} is an entry${choice.free ? '' : ' that has cleared'}`, name, input);
      assert.equal(!!done, choice.free, `an entry clears once\n${story()}`);
      if (done) heldBy.set(line.id, choice.entry);
      return !!done;
    };

    const finish = async (bank: Bank, date: string) => {
      const lines = (await lineRows()).filter(l => bankOf(l) === bank && l.date <= date);
      const before = statements.filter(s => s.bank === bank && s.date <= date).toSorted((a, b) => a.date.localeCompare(b.date)).at(-1);
      const entries = await c.rows('transactions');
      const dated = new Map(entries.map(t => [t.id as string, String(t.date)]));
      const ticked = [...new Set(lines.flatMap(l => heldBy.get(l.id) ?? []))].filter(e => !onStatement(bank, e) && String(dated.get(e)) <= date);
      const balance = sum(atBank.filter(l => l.bank === bank && l.date <= date).map(l => l.amount));
      const from = before?.balance ?? 0;
      const agrees = from + sum(ticked.map(e => moved.get(e)?.[bank] ?? 0)) === balance;
      const done = await step(`statement of ${bank} on ${date}: ${balance}, ${ticked.length} entries${agrees ? '' : ' (does not agree)'}`, 'reconciliations.complete', { accountId: idOf[bank], statementDate: date, statementBalanceCents: balance, reconciledTransactionIds: ticked });
      assert.equal(!!done, agrees, `a statement is finished when it agrees\n${story()}`);
      if (done) statements.push({ bank, date, balance, entries: new Set(ticked) });
      return !!done;
    };

    const moves: Record<string, () => Promise<unknown>> = {
      invoice: async () => { const amount = upTo(20_000); await c.invoice(`D-${++number}`, 'Acme', today(), '2026-12-31', [['4000', amount]]); steps.push(`invoice D-${number} ${amount}`); },
      // recorded first, seen at the bank some days later
      received: async () => {
        const doc = pick(await openInvoices());
        if (!doc) return;
        const bank = pick(BANKS), left = doc.amountCents - (doc.amountPaidCents || 0), amount = next() < 0.5 ? left : upTo(left);
        const done = await step(`${doc.number} paid ${amount} into ${bank}`, 'payment.receive', { customerId, amountCents: amount, paymentDate: today(), paymentMethod: 'bank_transfer', cashAccountId: idOf[bank], allocations: [{ documentId: doc.id, documentType: 'invoice', amountCents: amount }] });
        assert.ok(done, story());
        const payment = (await c.rows('payments')).filter(p => p.status !== 'void').find(p => !paid.has(p.id));
        assert.ok(payment, story());
        paid.add(payment.id);
        const entry = (await c.rows('transactions')).find(t => t.metadata?.paymentId === payment.id && t.lines.some((l: Row) => l.accountId === idOf[bank]));
        assert.ok(entry, story());
        post(entry.id, { [bank]: amount });
        if (next() < 0.8) arrive.push({ bank, date: '', text: word(bank, pick(['Acme', 'Transfer Acme'])), amount });
      },
      transfer: async () => {
        const bank = pick(BANKS), amount = upTo(3_000), name = `Between accounts ${++number}`;
        await c.entry(today(), name, [[other(bank), amount], [bank, -amount]]);
        steps.push(`${name}: ${amount} from ${bank}`);
        post(await entryNamed(name), { [bank]: -amount, [other(bank)]: amount });
        arrive.push({ bank, date: '', text: word(bank, 'Own transfer'), amount: -amount }, { bank: other(bank), date: '', text: word(other(bank), 'Own transfer'), amount });
      },
      // seen at the bank first
      atTheBank: async () => {
        const bank = pick(BANKS), kind = next();
        if (kind < 0.35) arrive.push({ bank, date: '', text: word(bank, 'Monthly fee'), amount: -500 });
        else if (kind < 0.6) { const amount = pick([350, 420]); arrive.push({ bank, date: '', text: word(bank, 'Coffee bar'), amount: -amount }); if (next() < 0.4) arrive.push({ bank, date: '', text: word(bank, 'Coffee bar'), amount }); }
        else arrive.push({ bank, date: '', text: word(bank, 'Acme pays'), amount: upTo(30_000) });
      },
      file: async () => {
        const bank = pick(BANKS), days = [...new Set(atBank.filter(l => l.bank === bank).map(l => l.date))].toSorted(byText);
        if (!days.length) return;
        const from = next() < 0.4 ? 0 : Math.floor(next() * days.length), to = next() < 0.6 ? days.length - 1 : from + Math.floor(next() * (days.length - from));
        await importFile(bank, days[from], days[to]);
      },
      match: async () => { const line = pick(await pending()); if (line) await match(line); },
      split: async () => { const line = pick((await pending()).filter(l => /fee|Coffee/.test(l.description))); if (line) await split(line); },
      payFromLine: async () => {
        const line = pick((await pending()).filter(l => l.amountCents > 0 && /pays/.test(l.description)));
        const open = line ? (await openInvoices()).filter(i => next() < 0.6 && String(i.issueDate ?? i.date) <= line.date) : [];
        let left = line?.amountCents ?? 0;
        const allocations = open.flatMap(i => {
          const due = i.amountCents - (i.amountPaidCents || 0), amountCents = Math.min(left, next() < 0.7 ? due : upTo(due));
          left -= amountCents;
          return amountCents > 0 ? [{ documentId: i.id, amountCents }] : [];
        });
        if (!allocations.length) return;
        const done = await step(`"${line.description}" ${line.amountCents} pays ${allocations.length} invoices, ${left} in advance`, 'reconciliations.banklinepay', { id: line.id, bankAccountId: idOf[bankOf(line)], allocations });
        assert.ok(done, story());
        paid.add(done.paymentId);
        post(done.transactionId, { [bankOf(line)]: line.amountCents });
        heldBy.set(line.id, done.transactionId);
        made.set(line.id, done.transactionId);
      },
      takeBack: async () => {
        const line = pick((await lineRows()).filter(l => heldBy.has(l.id)));
        if (!line) return;
        const entry = String(heldBy.get(line.id));
        const done = await step(`"${line.description}" ${line.amountCents} is not that entry`, 'reconciliations.reconcile', { operations: [
          { type: 'updateBankLine', id: line.id, data: { status: 'pending', matchedTransactionId: null } }, { type: 'updateTransaction', id: entry, data: { status: 'completed' } },
        ] });
        assert.ok(done, `a match can be taken back\n${story()}`);
        heldBy.delete(line.id);
        made.delete(line.id);
      },
      voidPayment: async () => {
        const payment = pick((await c.rows('payments')).filter(p => p.status !== 'void'));
        if (!payment) return;
        const before = await c.rows('transactions'), had = new Set(before.map(t => t.id));
        const done = await step(`payment ${payment.number} is void`, 'payment.void', { paymentId: payment.id, date: payment.paymentDate });
        if (!done) return;
        for (const t of (await c.rows('transactions')).filter(x => !had.has(x.id))) {
          const original = before.find(x => x.id === t.metadata?.reversesTxId), legs = original && moved.get(original.id);
          if (!original || !legs) continue;
          post(t.id, Object.fromEntries(Object.entries(legs).map(([bank, amount]) => [bank, -amount])));
          // undone on its own day it never was: its line waits again, however it was matched, unless a statement has it
          if (BANKS.some(bank => onStatement(bank, original.id))) continue;
          for (const [line, entry] of [...heldBy]) if (entry === original.id) heldBy.delete(line);
        }
      },
      statement: async () => { if (atBank.length) { const bank = pick(BANKS); await finish(bank, next() < 0.6 ? today() : pick(atBank).date); } },
      sleep: async () => { day += upTo(4); },
    };
    /** at the bank soon: the day it gets there is the day the play is on then */
    const arrive: AtBank[] = [], paid = new Set<string>();
    const names = ['invoice', 'invoice', 'received', 'received', 'transfer', 'atTheBank', 'atTheBank', 'atTheBank', 'file', 'file', 'file', 'match', 'match', 'match', 'match', 'split', 'split', 'payFromLine', 'payFromLine', 'takeBack', 'voidPayment', 'statement', 'statement', 'sleep', 'sleep'];
    const reachBank = (all = false) => { for (let i = arrive.length - 1; i >= 0; i--) if (all || next() < 0.5) atBank.push({ ...arrive.splice(i, 1)[0], date: today() }); };

    for (let i = 0; i < STEPS; i++) {
      await moves[pick(names)]();
      reachBank();
      await holds();
    }

    /**
     * Each account's last statement. What cleared later than the statement it should have been on (a line that came in a later
     * file) is put on the next one, so the last one takes up everything still open and agrees with the bank.
     */
    const reconcileBoth = async () => {
      day += 1;
      for (const bank of BANKS) {
        const ok = await finish(bank, today());
        const settled = new Set(statements.filter(s => s.bank === bank).flatMap(s => [...s.entries]));
        const held = (await lineRows()).filter(l => bankOf(l) === bank).map(l => heldBy.get(l.id));
        // unless an entry was taken off its line after its statement was finished, and the line then given to another
        if ([...settled].every(entry => held.includes(entry))) assert.ok(ok, `${bank} is reconciled\n${story()}`);
      }
    };

    // everything reaches the bank, every line is dealt with, and both accounts are reconciled to the bank
    day += 5;
    reachBank(true);
    for (const bank of BANKS) await importFile(bank, '2026-01-01', today());
    for (const line of await pending()) {
      const free = candidates(line, await lineRows()).find(e => e.free && !onStatement(bankOf(line), e.entry) && heldBy.get(line.id) === undefined);
      // an entry on a finished statement stays there: its line goes back to it
      const back = candidates(line, await lineRows()).find(e => e.free);
      const choice = free ?? back;
      if (choice) { assert.ok(await step(`"${line.description}" ${line.amountCents} at the end`, 'reconciliations.reconcile', matchInput(line, choice.entry)), story()); heldBy.set(line.id, choice.entry); }
      else await split(line);
    }
    await holds();
    assert.equal((await pending()).length, 0);
    await reconcileBoth();
    assert.deepEqual(await c.report('trial-balance', { asOfDate: '2027-12-31' }).then(tb => tb.isBalanced), true);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
