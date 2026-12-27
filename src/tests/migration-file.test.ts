/**
 * A transaction export of another program becomes the same books, whatever way it lists the entries. Every shape below is
 * written from entries made here, read back, and its trial balance compared with a count made by hand.
 * Was wrong: a file with one row for each side of an entry was recorded row by row against a made-up sales, expense or cash
 * account; a report that lists an entry under both its accounts was recorded twice; an unreadable date became today.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMigrationTable, type MigrationFile } from '../areas/accounting/domain/migrationFile';
import { getCurrencyDivisor } from '../lib/moneyFormat';

interface Entry { date: string; num: string; name: string; memo: string; lines: Array<[string, number]> }
const ACCOUNTS = ['Checking', 'Savings', 'Accounts Receivable', 'Accounts Payable', 'Design income', 'Rent', 'Phone', 'Owner equity'];
const mulberry = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

function book(seed: number, size: number): Entry[] {
  const next = mulberry(seed), upTo = (n: number) => Math.floor(next() * n);
  return Array.from({ length: size }, (_, i) => {
    const order = [...ACCOUNTS].sort(() => next() - 0.5), sides = 1 + upTo(3);
    const lines = order.slice(1, 1 + sides).map((name): [string, number] => [name, 1 + upTo(90_000)]);
    const total = lines.reduce((sum, [, cents]) => sum + cents, 0), sign = next() < 0.5 ? 1 : -1;
    return { date: `2026-0${1 + upTo(9)}-${String(1 + upTo(28)).padStart(2, '0')}`, num: `N${i}`, name: ['Paper Co', 'Beta LLC', ''][upTo(3)], memo: ['', 'March, part "two"'][upTo(2)],
      lines: [[order[0], -total * sign], ...lines.map(([name, cents]): [string, number] => [name, cents * sign])] };
  });
}
const balance = (lines: Iterable<readonly [string, number]>) => {
  const sums: Record<string, number> = {};
  for (const [name, cents] of lines) sums[name] = (sums[name] ?? 0) + cents;
  return Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => a.localeCompare(b)));
};
const byHand = (entries: readonly Entry[]) => balance(entries.flatMap(entry => entry.lines));
const ofFile = (file: MigrationFile) => balance(file.entries.flatMap(entry => entry.lines.map(line => [line.account, line.amountCents] as const)));

for (const currency of ['USD', 'JPY', 'KWD']) {
  const plain = (cents: number) => (cents === 0 ? '' : String(cents / getCurrencyDivisor(currency)));
  const [debit, credit] = [(cents: number) => plain(Math.max(cents, 0)), (cents: number) => plain(Math.max(-cents, 0))];
  const other = (entry: Entry, at: number) => (entry.lines.length > 2 && at === 0 ? '-Split-' : entry.lines[at === 0 ? 1 : 0][0]);
  const shapes: Record<string, (entries: Entry[]) => unknown[][]> = {
    'a journal: the date and number on the first side only, totals between': entries => [['Journal'], [], ['Date', 'Transaction Type', 'Num', 'Name', 'Memo/Description', 'Account', 'Debit', 'Credit'],
      ...entries.flatMap(e => [...e.lines.map(([name, cents], i) => [i ? '' : e.date, i ? '' : 'Journal Entry', i ? '' : e.num, e.name, e.memo, name, debit(cents), credit(cents)]),
        ['', '', '', '', '', '', debit(e.lines.reduce((s, [, c]) => s + Math.max(c, 0), 0)), credit(e.lines.reduce((s, [, c]) => s + Math.min(c, 0), 0))].map((c, i) => (i === 0 ? '' : i === 5 ? 'Total' : c))])],
    'a journal: the date on every side': entries => [['Date', 'Num', 'Name', 'Account', 'Debit', 'Credit'], ...entries.flatMap(e => e.lines.map(([name, cents]) => [e.date, e.num, e.name, name, debit(cents), credit(cents)]))],
    'Wave: a transaction id on every side, one amount': entries => [['Transaction ID', 'Transaction Date', 'Account Name', 'Transaction Description', 'Transaction Line Description', 'Amount (One column)', 'Other Accounts for this Transaction', 'Customer', 'Vendor', 'Account Type'],
      ...entries.flatMap((e, i) => e.lines.map(([name, cents]) => [String(9000 + i), e.date, name, e.memo, '', plain(cents), '-', e.name, '', name === 'Savings' ? 'Cash and Bank' : ''])).reverse()],
    'a ledger by account that shows the other account': entries => [['', 'Date', 'Transaction Type', 'Num', 'Name', 'Memo/Description', 'Split', 'Debit', 'Credit', 'Balance'],
      ...ACCOUNTS.flatMap(account => [[account], ['Beginning Balance', '', '', '', '', '', '', '', '', '0'],
        ...entries.flatMap(e => e.lines.flatMap(([name, cents], i) => (name === account ? [['', e.date, 'Expense', e.num, e.name, e.memo, other(e, i), debit(cents), credit(cents), '1']] : []))),
        [`Total for ${account}`, '', '', '', '', '', '', '5', '3', '']])],
    'a ledger by account without the other account': entries => [['Account', 'Date', 'Num', 'Debit', 'Credit'], ...ACCOUNTS.flatMap(account => entries.flatMap(e => e.lines.flatMap(([name, cents]) => (name === account ? [[name, e.date, e.num, debit(cents), credit(cents)]] : []))))],
  };
  for (const [shape, write] of Object.entries(shapes)) {
    test(`${shape} (${currency})`, () => {
      for (let seed = 1; seed <= 25; seed++) {
        const entries = book(seed, 1 + seed * 2), file = readMigrationTable(write(entries), currency);
        assert.deepEqual(file.problems, [], `book ${seed}`);
        assert.deepEqual(ofFile(file), byHand(entries), `book ${seed}`);
        assert.ok(file.entries.every(entry => entry.lines.reduce((sum, line) => sum + line.amountCents, 0) === 0));
      }
    });
  }
}

const read = (rows: unknown[][], order?: 'month' | 'day') => readMigrationTable(rows, 'USD', order);
const codes = (file: MigrationFile) => file.problems.map(problem => [problem.row, problem.code]);

test('one row for an entry, as before: the same sums, and the same id for a file imported earlier', () => {
  const file = read([['Date', 'Num', 'Name', 'Memo', 'Account', 'Split', 'Debit', 'Credit'], ['2026-01-05', '7', 'Paper Co', 'Desk', 'Checking', 'Supplies', '', '24.50']]);
  assert.deepEqual(file.entries[0].lines.map(line => [line.account, line.amountCents]), [['Checking', -2450], ['Supplies', 2450]]);
  assert.deepEqual(file.entries[0].idFields, ['2026-01-05', '7', 'Paper Co', 'Desk', 'Checking', 'Supplies', 0, 2450, -2450, '', '']);
});

test('two equal payments on one day stay two; the same two under both accounts are still two', () => {
  const head = ['Date', 'Account', 'Split', 'Debit', 'Credit'], out = ['2026-01-05', 'Checking', 'Rent', '', '10'], back = ['2026-01-05', 'Rent', 'Checking', '10', ''];
  assert.equal(read([head, out, out]).entries.length, 2);
  const both = read([head, out, out, back, back]);
  assert.deepEqual([both.entries.length, both.listedTwice], [2, 2]);
});

test('what cannot be read is refused with its row, never guessed', () => {
  const head = ['Date', 'Memo', 'Account', 'Split', 'Debit', 'Credit'];
  assert.deepEqual(codes(read([head, ['soon', 'a', 'Checking', 'Rent', '1', ''], ['2026-02-30', 'b', 'Checking', 'Rent', '1', ''], ['', 'c', 'Checking', 'Rent', '1', ''],
    ['2026-01-02', 'd', 'Checking', 'Rent', 'ten', ''], ['2026-01-02', 'e', 'Checking', 'Rent', '1', '2'], ['2026-01-02', 'f', '', 'Rent', '1', ''], ['2026-01-02', 'g', 'Checking', '', '1', '']])),
  [[2, 'date'], [3, 'date'], [4, 'dateMissing'], [5, 'amount'], [6, 'bothSides'], [7, 'account'], [8, 'otherSide']]);
  const uneven = read([['Date', 'Account', 'Debit', 'Credit'], ['2026-01-02', 'Checking', '100', ''], ['2026-01-02', 'Rent', '', '90'], ['2026-01-03', 'Checking', '5', ''], ['2026-01-03', 'Rent', '', '5']]);
  assert.deepEqual(uneven.problems, [{ row: 2, code: 'unbalanced', cents: 1000 }]);
});

test('a report with one amount that only means "more" is sent back for its debit and credit columns', () => {
  const bill = [['Date', 'Account', 'Split', 'Amount'], ['2026-01-05', 'Accounts Payable', 'Rent', '100'], ['2026-01-05', 'Rent', 'Accounts Payable', '100']];
  assert.deepEqual(codes(read(bill)), [[2, 'needsDebitCredit']]);
  assert.deepEqual(codes(read([['', 'Date', 'Split', 'Amount'], ['Rent'], ['', '2026-01-05', 'Checking', '100']])), [[1, 'needsDebitCredit']]);
});

test('dates: the file shows which number is the month, else the person says it; amounts with a decimal comma', () => {
  const rows = (...dates: unknown[]) => [['Date', 'Account', 'Split', 'Amount'], ...dates.map(date => [date, 'Checking', 'Sales', '1.234,56'])];
  const days = (file: MigrationFile) => file.entries.map(entry => entry.date);
  assert.deepEqual(days(read(rows('3/4/2026', '25/4/2026'))), ['2026-04-03', '2026-04-25']);
  assert.deepEqual(days(read(rows('3/4/2026', '4/25/26'))), ['2026-03-04', '2026-04-25']);
  const either = read(rows('3/4/2026'));
  assert.deepEqual([days(either), either.datesAmbiguous, days(read(rows('3/4/2026'), 'day'))], [['2026-03-04'], true, ['2026-04-03']]);
  assert.deepEqual(codes(read(rows('25/4/2026', '4/25/2026'))), [[1, 'mixedDates']]);
  assert.deepEqual(days(read(rows(46026, 'Jan 5, 2026', '5 Jan 2026', '2026-01-05T00:00:00'))), ['2026-01-04', '2026-01-05', '2026-01-05', '2026-01-05']);
  assert.equal(either.entries[0].lines[0].amountCents, 123456);
});
