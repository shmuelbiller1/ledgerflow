/**
 * Loans, played in a random order against the real program as the Loans screen does it: the money arriving, installments recorded on
 * any day, by one person or by two at the same moment, a note on the loan that never arrived, entries reversed, corrected by
 * hand and recorded again, months closed. What is paid and what is owed is worked out here from the presses that were accepted.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one, LF_PLAY_STORY=1 prints the steps of one that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  createLoanDisbursementEntry, createLoanPaymentEntry, loanArrivalUndone, loanEntryId, loanLedgerCents, recordedInstallments, entryBelongsToLoan, type Loan,
} from '../lib/loans';
import { buildLoanSchedule, nextInstallment } from '../lib/loanSchedule';
import { modulesForBusiness } from '../lib/modules';
import type { ChartAccount, Transaction } from '../types';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const sum = (list: number[]) => list.reduce((total, x) => total + x, 0);
/** What the test knows of a loan: the entry that stands for the money arriving, and for each installment. */
interface Known { loan: Loan; arrival: string; paid: Map<number, { entry: string; principal: number; interest: number; date: string }> }

describe('loans in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('loans-play'); });
  afterEach(async () => { await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = pick(['EUR', 'JPY', 'KWD', 'USD']), steps: string[] = [];
    const story = () => `seed ${seed}, books in ${books}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Alder & Finch ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: ['Lane'] } } });
    await c.run('workspace.modules', { modules: { ...modulesForBusiness(['multi_brand_ecommerce']), loans: true } });
    if (!(await c.rows('chartAccounts')).some(a => String(a.code) === '2710')) await c.addAccount('2710', 'Bank loan', 'liability', 'Long-term Liability');
    if (!(await c.rows('chartAccounts')).some(a => String(a.code) === '6710')) await c.addAccount('6710', 'Loan interest', 'expense', 'Expense');
    const chart = await c.rows('chartAccounts') as unknown as ChartAccount[];
    const of = (code: string) => chart.find(a => a.id === c.account(code))!;
    const bank = of('1010'), liability = of('2710'), interest = of('6710');
    let day = 1, closed = '';
    const date = () => new Date(Date.UTC(2026, 0, day)).toISOString().slice(0, 10);
    const isOpen = (on: string) => on > closed;
    const loans: Known[] = [];
    let borrowed = 0;
    const entries = async () => await c.rows('transactions') as unknown as Transaction[];

    const press = async (what: string, name: string, input: Row, headers?: string) => {
      const answer = await c.refused(name, input);
      const told = answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 160)}`;
      steps.push(`${date()} ${what}${headers ?? ''}: ${told}`);
      assert.ok(answer.status < 500 && answer.status !== 429, `a step failed\n${story()}`);
      return { ok: answer.status < 300, body: (answer.body?.data ?? answer.body) as Row };
    };
    /** The Loans screen posts an entry with the id everybody gets for it, then notes it on the loan. */
    const book = (what: string, id: string, entry: Partial<Transaction>) => press(what, 'journal.create', { transaction: { ...entry, id, workspaceId: c.id } });
    const now = async (k: Known) => ({ ledger: await entries(), row: (await c.rows('loans')).find(l => l.id === k.loan.id) as unknown as Loan });
    const planOf = (loan: Loan) => {
      const plan = buildLoanSchedule(loan);
      assert.ok(plan.ok);
      return plan.schedule;
    };

    const moves: Record<string, () => Promise<unknown>> = {
      borrow: async () => {
        if (loans.length > 2) return;
        const nth = ++borrowed, id = `${c.id}_loan${nth}`, startDate = date(), loan = {
          id, workspaceId: c.id, lender: `Lender ${nth}`, principalCents: 10_000 + upTo(900_000), annualRate: pick([0, 0.065, 0.12, 0.0475]), termMonths: 1 + upTo(11), startDate,
          firstPaymentDate: new Date(Date.UTC(2026, 0, day + 7 + upTo(60))).toISOString().slice(0, 10), liabilityAccountId: liability.id, interestAccountId: interest.id, bankAccountId: bank.id,
          currency: books, reference: `LOAN-${seed}${nth}`, payments: [],
        } as Loan;
const { id: _, workspaceId: _w, ...data } = loan;
        assert.ok((await press(`borrow ${loan.principalCents} at ${loan.annualRate} over ${loan.termMonths}`, 'record.save', { collection: 'loans', id, create: true, data })).ok, story());
        loans.push({ loan, arrival: '', paid: new Map() });
      },
      arrive: async () => {
        const k = pick(loans);
        if (!k) return;
        const { ledger } = await now(k), offered = !ledger.some(t => entryBelongsToLoan(k.loan, t)) || loanArrivalUndone(k.loan, ledger);
        assert.ok(!(offered && k.arrival), `money that is in the books is not offered again\n${story()}`);
        if (!offered) return;
        const id = loanEntryId(k.loan, null, ledger), entry = createLoanDisbursementEntry({ loan: k.loan, bank, liability });
        const told = await Promise.all(Array.from({ length: pick([1, 1, 2]) }, () => book(`the money of ${k.loan.lender} arrives`, id, entry)));
        assert.equal(told.filter(t => t.ok).length, isOpen(k.loan.startDate) ? 1 : 0, `it arrives once\n${story()}`);
        if (told.some(t => t.ok)) k.arrival = id;
      },
      pay: async () => {
        const k = pick(loans);
        if (!k) return;
        const { ledger, row } = await now(k), plan = planOf(k.loan), due = nextInstallment(plan, recordedInstallments(row, ledger));
        const missing = plan.installments.find(i => !k.paid.has(i.number));
        assert.equal(due?.number, missing?.number, `the installment that is offered is the first unpaid one\n${story()}`);
        if (!due) return;
        const on = date(), id = loanEntryId(k.loan, due.number, ledger), entry = createLoanPaymentEntry({ loan: k.loan, installment: due, date: on, bank, liability, interest });
        const told = await Promise.all(Array.from({ length: pick([1, 1, 2]) }, async () => {
          const done = await book(`pays ${due.number} of ${k.loan.lender}`, id, entry);
          // the line may drop between the entry and the note
          if (done.ok && next() < 0.8) assert.ok((await press(`notes ${due.number} on ${k.loan.lender}`, 'loan.payment', { loanId: k.loan.id, installment: due.number, date: on, transactionId: id })).ok, `a payment that was made is noted\n${story()}`);
          return done;
        }));
        assert.equal(told.filter(t => t.ok).length, 1, `it is paid once\n${story()}`);
        k.paid.set(due.number, { entry: id, principal: due.principalCents, interest: due.interestCents, date: on });
      },
      noteTwice: async () => {
        const k = pick(loans.filter(x => x.paid.size));
        if (!k) return;
        const { row } = await now(k), [number, p] = pick([...k.paid]), noted = (row.payments ?? []).some(x => x.installment === number);
        if (noted && (row.payments ?? []).some(x => x.installment === number && x.transactionId === p.entry)) assert.equal((await press(`notes ${number} on ${k.loan.lender} again`, 'loan.payment', { loanId: k.loan.id, installment: number, date: p.date, transactionId: p.entry })).ok, false, story());
      },
      takeBack: async () => {
        const k = pick(loans.filter(x => x.paid.size));
        if (!k) return;
        const [number, p] = pick([...k.paid]);
        if ((await press(`takes back payment ${number} of ${k.loan.lender}`, 'journal.reverse', { id: p.entry, reversalDate: date(), reason: 'It bounced' })).ok) k.paid.delete(number);
      },
      takeBackArrival: async () => {
        const k = pick(loans.filter(x => x.arrival));
        if (k && next() < 0.4 && (await press(`takes back the money of ${k.loan.lender}`, 'journal.reverse', { id: k.arrival, reversalDate: date(), reason: 'Wrong bank' })).ok) k.arrival = '';
      },
      /** the bank took another interest: the entry is corrected by hand, by a person who names the loan nowhere */
      correct: async () => {
        const k = pick(loans.filter(x => x.paid.size));
        if (!k) return;
        const [number, p] = pick([...k.paid]), interestNow = upTo(5000);
        const lines = [...(p.principal ? [{ accountId: liability.id, amountCents: p.principal }] : []), { accountId: interest.id, amountCents: interestNow }, { accountId: bank.id, amountCents: -(p.principal + interestNow) }];
        const told = await press(`corrects the interest of payment ${number} of ${k.loan.lender} to ${interestNow}`, 'journal.reverse', { id: p.entry, reversalDate: date(), reason: 'The bank took another interest', replacement: { date: date(), description: 'Loan payment, corrected', lines } });
        if (told.ok) k.paid.set(number, { ...p, entry: String(told.body.replacement.id), interest: interestNow, date: date() });
      },
      drop: async () => {
        const k = pick(loans);
        if (!k || next() > 0.3) return;
        const told = await press(`deletes the loan of ${k.loan.lender}`, 'record.delete', { collection: 'loans', id: k.loan.id });
        assert.equal(told.ok, !k.arrival && !k.paid.size, `a loan goes only while no money stands on it\n${story()}`);
        if (told.ok) loans.splice(loans.indexOf(k), 1);
      },
      close: async () => {
        const month = closed ? new Date(Date.UTC(2026, Number(closed.slice(5, 7)), 1)).toISOString().slice(0, 7) : '2026-01', end = new Date(Date.UTC(2026, Number(month.slice(5)), 0)).toISOString().slice(0, 10);
        if (end < date() && (await press(`closes ${month}`, 'period.close', { mode: 'hard', month })).ok) closed = end;
      },
    };

    const agree = async () => {
      const ledger = await entries(), rows = await c.rows('loans');
      for (const k of loans) {
        const row = rows.find(l => l.id === k.loan.id) as unknown as Loan;
        assert.deepEqual(recordedInstallments(row, ledger).map(p => p.installment).sort((a, b) => a - b), [...k.paid.keys()].sort((a, b) => a - b), `what is paid of ${k.loan.lender}\n${story()}`);
        const owed = (k.arrival ? k.loan.principalCents : 0) - sum([...k.paid.values()].map(p => p.principal));
        assert.equal(loanLedgerCents(k.loan, ledger, books), owed, `what the books say is owed to ${k.loan.lender}\n${story()}`);
      }
      const all = loans.flatMap(k => [...k.paid.values()]);
      const tb = await c.trialBalance('2027-12-31');
      const owed = sum(loans.filter(k => k.arrival).map(k => k.loan.principalCents)) - sum(all.map(p => p.principal)), cost = sum(all.map(p => p.interest));
      assert.deepEqual([tb['2710'] ?? 0, tb['6710'] ?? 0, tb['1010'] ?? 0], [0 - owed, cost, owed - cost], `the accounts of the loans\n${story()}`);
    };
    const often = ['drop', 'borrow', 'arrive', 'arrive', 'pay', 'pay', 'pay', 'pay', 'noteTwice', 'takeBack', 'takeBackArrival', 'correct', 'close'];
    await moves.borrow();
    for (let i = 0; i < 45; i += 1) { await moves[pick(often)](); day += upTo(9); await agree(); }
    await c.booksAgree('2026-01-01', '2027-12-31', 'location', ['Lane']);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});
