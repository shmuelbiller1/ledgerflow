/**
 * Reads the entries out of another program's transaction export (QuickBooks, Wave, FreshBooks …), whatever way it lists them:
 *
 * - one row for an entry, naming the account and the other account ("Split"). A report by account lists such an entry
 *   under both accounts; it is counted once.
 * - one row for each side of an entry (a journal, a ledger, Wave's accounting file): the rows of one entry are put
 *   together by its number, or by standing one after the other until they balance.
 *
 * Nothing is guessed: a row whose date, amount, account or other side cannot be read is a problem that stops the import.
 */
import { getCurrencyDivisor } from '../../../lib/moneyFormat';
import { parseImportedAmount } from '../../../lib/importAmount';
import { daysInMonth, fromDayNumber } from '../../../lib/calendarDate';

export type DateOrder = 'month' | 'day';
export interface MigrationLine { account: string; amountCents: number; memo: string; class?: string; location?: string }
export interface MigrationEntry {
  date: string; num?: string; payee: string; memo: string;
  lines: MigrationLine[];
  /** the entry's first row in the file (1-based, header counted), for messages; not part of its id */
  fileRow: number;
  /** what the entry's id is made of */
  idFields: ReadonlyArray<string | number>;
}
type ProblemCode = 'date' | 'dateMissing' | 'amount' | 'bothSides' | 'account' | 'otherSide' | 'unbalanced' | 'needsDebitCredit' | 'mixedDates';
export interface MigrationProblem { row: number; code: ProblemCode; text?: string; cents?: number }
export interface MigrationFile {
  entries: MigrationEntry[];
  problems: MigrationProblem[];
  /** rows left out because the file lists their entry under both accounts */
  listedTwice: number;
  /** opening or beginning balance rows, which are no entries */
  openingRows: number;
  /** every date could be read with the month or the day first */
  datesAmbiguous: boolean;
  /** the kind of account the file states, by account name */
  accountTypes: Record<string, string>;
}

type Cell = unknown;
const text = (value: Cell) => String(value ?? '').trim();
const pad = (value: string) => value.padStart(2, '0');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;

function realDay(year: string, month: string, day: string): string | null {
  const y = Number(year), m = Number(month), d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function readDay(value: Cell, order: DateOrder): string | null {
  // a workbook's own date: days since 30 Dec 1899
  if (typeof value === 'number') return value > 0 && value < 2_958_466 ? fromDayNumber(Math.floor(value) - 25_569) : null;
  const said = text(value).replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  const iso = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(said);
  if (iso) return realDay(iso[1], iso[2], iso[3]);
  const slashed = SLASHED.exec(said);
  if (slashed) {
    const [, first, second, year] = slashed, whole = year.length === 2 ? `20${year}` : year;
    return order === 'day' ? realDay(whole, second, first) : realDay(whole, first, second);
  }
  const dayFirst = /^(\d{1,2})[ -]([a-z]{3,9})\.?,?[ -](\d{4})$/i.exec(said), monthFirst = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})$/i.exec(said);
  const [day, month, year] = dayFirst ? [dayFirst[1], dayFirst[2], dayFirst[3]] : monthFirst ? [monthFirst[2], monthFirst[1], monthFirst[3]] : [];
  const at = month ? MONTHS.indexOf(month.slice(0, 3).toLowerCase()) : -1;
  return !year || !day || at < 0 ? null : realDay(year, String(at + 1), day);
}

/** Which number of 3/4/2026 is the month, as the whole file shows it. */
function dateOrderOf(values: readonly Cell[]): DateOrder | 'mixed' | 'ambiguous' | 'none' {
  const parts = values.flatMap(value => { const found = SLASHED.exec(text(value)); return found ? [found] : []; });
  if (!parts.length) return 'none';
  // 13/45/2026 is no date either way, so it says nothing about the others
  const day = parts.some(p => Number(p[1]) > 12 && Number(p[2]) <= 12), month = parts.some(p => Number(p[2]) > 12 && Number(p[1]) <= 12);
  if (day && month) return 'mixed';
  return day ? 'day' : month ? 'month' : 'ambiguous';
}

/** The column a heading names: the exact name first, then a heading that starts with it, then one that holds it. */
function columnFinder(header: readonly string[]) {
  return (names: readonly string[], not?: RegExp): number => {
    const open = header.map(h => (not?.test(h) ? '' : h));
    for (const test of [(h: string, n: string) => h === n, (h: string, n: string) => h.startsWith(n), (h: string, n: string) => h.includes(n)]) {
      for (const name of names) {
        const at = open.findIndex(h => h !== '' && test(h, name));
        if (at >= 0) return at;
      }
    }
    return -1;
  };
}

function headerRowOf(table: readonly (readonly Cell[])[]): number {
  for (let r = 0; r < Math.min(table.length, 15); r++) {
    const cells = table[r].map(c => text(c).toLowerCase()), has = (...words: string[]) => cells.some(c => words.some(w => c.includes(w)));
    if (has('date') && cells.filter(Boolean).length > 1 && has('amount', 'debit', 'total', 'balance', 'account', 'memo', 'description', 'name', 'payee')) return r;
  }
  return 0;
}

interface Row {
  row: number; date: string; type: string; num: string; payee: string; memo: string; account: string; split: string;
  group: string; debit: number; credit: number; net: number; class?: string; location?: string;
}
const SPLIT_WORD = /^-+\s*split\s*-+$/i;
const NO_ENTRY = /^(total|net |sub-?total|grand total|ending balance|closing balance)/i;
const OPENING = /^(beginning|opening|starting) balance/i;

function entryOfRow(r: Row): MigrationEntry {
  const line = { memo: r.memo, ...(r.class !== undefined ? { class: r.class } : {}), ...(r.location !== undefined ? { location: r.location } : {}) };
  return {
    date: r.date, num: r.num || undefined, payee: r.payee, memo: r.memo, fileRow: r.row,
    lines: [{ account: r.account, amountCents: r.net, ...line }, { account: r.split, amountCents: -r.net, ...line }],
    // the same fields as before, so a file imported earlier is still recognised
    idFields: [r.date, r.num, r.payee, r.memo, r.account, r.split, r.debit, r.credit, r.net, r.class ?? '', r.location ?? ''],
  };
}

function entryOfRows(rows: readonly Row[]): MigrationEntry {
  const first = rows[0], said = (pick: (r: Row) => string) => rows.map(pick).find(Boolean) ?? '';
  const lines = rows.map(r => ({ account: r.account, amountCents: r.net, memo: r.memo, ...(r.class !== undefined ? { class: r.class } : {}), ...(r.location !== undefined ? { location: r.location } : {}) }));
  const num = said(r => r.num);
  return {
    date: first.date, num: num || undefined, payee: said(r => r.payee), memo: said(r => r.memo), lines, fileRow: first.row,
    idFields: ['entry', first.group, first.date, num, ...lines.flatMap(side => [side.account, side.amountCents, side.memo, side.class ?? '', side.location ?? ''])],
  };
}

const sum = (rows: readonly Row[]) => rows.reduce((total, r) => total + r.net, 0);
function grouped(rows: readonly Row[], keyOf: (r: Row) => string): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) { const key = keyOf(r); groups.set(key, [...(groups.get(key) ?? []), r]); }
  return [...groups.values()];
}
const key = (...parts: Array<string | number>) => JSON.stringify(parts);

/** Rows that each name both accounts. */
function readPairs(rows: readonly Row[], byAmountOnly: boolean): Pick<MigrationFile, 'entries' | 'problems' | 'listedTwice'> {
  const problems: MigrationProblem[] = [], kept: Row[] = [];
  const several = rows.filter(r => SPLIT_WORD.test(r.split));
  const pairs = rows.filter(r => {
    if (SPLIT_WORD.test(r.split)) return false;
    if (r.split && r.split !== r.account) return true;
    problems.push({ row: r.row, code: 'otherSide' });
    return false;
  });
  let listedTwice = 0;
  const debitFirst = (r: Row) => r.net > 0;
  for (const same of grouped(pairs, r => key(r.date, r.num, r.payee, Math.abs(r.net), debitFirst(r) ? r.account : r.split, debitFirst(r) ? r.split : r.account))) {
    // the same entry seen from its debit account and from its credit account
    const debits = same.filter(debitFirst), credits = same.filter(r => !debitFirst(r));
    const side = debits.length === credits.length ? (debitFirst(same[0]) ? debits : credits) : debits.length > credits.length ? debits : credits;
    kept.push(...side);
    listedTwice += same.length - side.length;
  }
  if (byAmountOnly) {
    // one figure for both accounts, positive on each: the sign says "more", not "debit"
    const seen = new Set(kept.map(r => key(r.date, r.num, r.payee, r.net, r.account, r.split)));
    const mirrored = kept.find(r => seen.has(key(r.date, r.num, r.payee, r.net, r.split, r.account)));
    if (mirrored) return { entries: [], problems: [{ row: mirrored.row, code: 'needsDebitCredit' }], listedTwice: 0 };
  }
  // "-Split-": the other sides are rows of their own, which name this row's account as theirs
  const left: Row[] = [];
  for (const same of grouped(several, r => key(r.date, r.type, r.num, r.account))) {
    const other = kept.filter(r => r.split === same[0].account && r.date === same[0].date && r.type === same[0].type && r.num === same[0].num);
    if (other.length > 0 && sum(other) === -sum(same)) { listedTwice += same.length; continue; }
    left.push(...same);
  }
  const whole = left.length ? readSides(left) : { entries: [], problems: [] };
  problems.push(...whole.problems);
  return { entries: [...kept.map(entryOfRow), ...whole.entries], problems, listedTwice };
}

/** Rows that are each one side of an entry. */
function readSides(rows: readonly Row[]): Pick<MigrationFile, 'entries' | 'problems'> {
  const check = (groups: readonly Row[][]) => ({
    entries: groups.filter(g => g.length > 1 && sum(g) === 0).map(entryOfRows),
    problems: groups.filter(g => g.length < 2 || sum(g) !== 0).map((g): MigrationProblem => ({ row: g[0].row, code: 'unbalanced', cents: sum(g) })),
  });
  if (rows.every(r => r.group)) return check(grouped(rows, r => r.group));
  const groups: Row[][] = [];
  let open: Row[] = [];
  for (const r of rows) {
    const last = open.at(-1);
    const next = last && ((open.length > 1 && sum(open) === 0) || last.date !== r.date || last.num !== r.num);
    if (next) { groups.push(open); open = []; }
    open.push(r);
  }
  if (open.length) groups.push(open);
  const inOrder = check(groups);
  if (!inOrder.problems.length || !rows.every(r => r.num)) return inOrder;
  // a ledger lists the sides under their accounts, far from each other: the number brings them together
  const byNumber = check(grouped(rows, r => key(r.date, r.type, r.num)));
  return byNumber.problems.length ? inOrder : byNumber;
}

/** How many entries touch each account of the file, in the file's order. */
export function entriesByAccount(entries: readonly MigrationEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) for (const name of new Set(entry.lines.map(line => line.account))) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** What the entries add up to on each side. */
export function migrationTotals(entries: readonly MigrationEntry[]): { debitCents: number; creditCents: number } {
  const amounts = entries.flatMap(entry => entry.lines.map(line => line.amountCents));
  return { debitCents: amounts.reduce((sum, cents) => sum + Math.max(cents, 0), 0), creditCents: amounts.reduce((sum, cents) => sum + Math.max(-cents, 0), 0) };
}

/** An entry as the books keep it: its accounts by id, each line with its own labels. */
export function bookedEntry<L>(entry: MigrationEntry, account: (name: string) => { accountId: string; accountName: string }, labels: (line: MigrationLine) => L | undefined) {
  const lines = entry.lines.map(line => {
    const dimensions = labels(line);
    return { ...account(line.account), amountCents: line.amountCents, description: line.memo || entry.memo, ...(dimensions ? { dimensions } : {}) };
  });
  return { date: entry.date, description: entry.memo || entry.payee || entry.lines.map(line => line.account).join(' / '), payee: entry.payee, totalAmountCents: migrationTotals([entry]).debitCents, lines };
}

export function readMigrationTable(table: readonly (readonly Cell[])[], currency: string, chosenOrder?: DateOrder): MigrationFile {
  const headerAt = headerRowOf(table), header = (table[headerAt] ?? []).map(c => text(c).toLowerCase());
  const col = columnFinder(header), none = { entries: [], problems: [], listedTwice: 0, openingRows: 0, datesAmbiguous: false, accountTypes: {} };
  const at = {
    date: col(['date', 'transaction date', 'txn date', 'tx_date'], /due|added|modified|created/), type: col(['transaction type', 'txn type']),
    group: col(['transaction id', 'transaction #', 'trans #', 'trans id', 'txn id', 'journal id', 'entry id', 'entry number', 'journal entry number']),
    num: col(['num', 'no.', 'ref', 'check', 'doc', 'invoice number'], /account|transaction id|entry|phone/), payee: col(['name', 'payee', 'customer', 'vendor', 'entity'], /account/),
    memo: col(['memo/description', 'memo', 'transaction description', 'description', 'desc'], /account/), account: col(['account', 'account name', 'posting account', 'bank account', 'source'], /other|expense account|type|group|number|(?:id$)/),
    accountType: col(['account type']), split: col(['split', 'category', 'expense account', 'offset']),
    debit: col(['debit']), credit: col(['credit'], /card/), amount: col(['amount', 'total', 'net']), class: col(['class']), location: col(['location', 'site']),
  };
  const body = table.slice(headerAt + 1).map((cells, i) => ({ cells, row: headerAt + i + 2 })).filter(r => r.cells.some(c => text(c) !== ''));
  const cell = (cells: readonly Cell[], index: number) => (index >= 0 ? cells[index] : '');
  const byAmountOnly = at.debit < 0 && at.credit < 0;
  if (at.date < 0 || (byAmountOnly && at.amount < 0)) return none;

  const found = dateOrderOf(body.map(r => cell(r.cells, at.date)));
  if (found === 'mixed') return { ...none, problems: [{ row: headerAt + 1, code: 'mixedDates' }] };
  const order: DateOrder = found === 'day' || found === 'month' ? found : chosenOrder ?? 'month';

  const money = (value: Cell): number => {
    if (text(value) === '') return 0;
    return typeof value === 'number' ? Math.round(value * getCurrencyDivisor(currency)) : parseImportedAmount(text(value), currency);
  };
  const problems: MigrationProblem[] = [], rows: Row[] = [], accountTypes: Record<string, string> = {};
  // some programs write every figure of the credit column with a minus
  const creditsAreNegative = at.credit >= 0 && body.some(r => /^[(-]/.test(text(cell(r.cells, at.credit)))) && body.every(r => /^$|^[(-]|^0/.test(text(cell(r.cells, at.credit))));
  let section = '', openingRows = 0, last: Row | undefined;
  for (const { cells, row } of body) {
    const words = cells.map(text).filter(Boolean), dated = text(cell(cells, at.date)) !== '';
    if (!dated && words.some(w => OPENING.test(w))) { openingRows++; continue; }
    if (!dated && words.some(w => NO_ENTRY.test(w))) { last = undefined; continue; }
    // a report by account names the account on a line of its own above its rows
    if (at.account < 0 && !dated && words.length === 1) { section = words[0]; last = undefined; continue; }
    let debit: number, credit: number;
    try {
      const amount = byAmountOnly ? money(cell(cells, at.amount)) : 0;
      debit = byAmountOnly ? Math.max(amount, 0) : money(cell(cells, at.debit));
      credit = byAmountOnly ? Math.max(-amount, 0) : money(cell(cells, at.credit)) * (creditsAreNegative ? -1 : 1);
    } catch {
      problems.push({ row, code: 'amount' });
      continue;
    }
    if (debit === 0 && credit === 0) continue;
    if (debit !== 0 && credit !== 0) { problems.push({ row, code: 'bothSides' }); continue; }
    // the further sides of a journal's entry leave the date empty
    const date = dated ? readDay(cell(cells, at.date), order) : at.split < 0 || at.group >= 0 ? last?.date : undefined;
    if (!date) { problems.push(dated ? { row, code: 'date', text: text(cell(cells, at.date)) } : { row, code: 'dateMissing' }); continue; }
    const account = at.account >= 0 ? text(cell(cells, at.account)) : section;
    if (!account) { problems.push({ row, code: 'account' }); continue; }
    const payee = text(cell(cells, at.payee)), type = text(cell(cells, at.accountType));
    if (type) accountTypes[account] = type;
    last = {
      row, date, account, payee, type: text(cell(cells, at.type)), num: text(cell(cells, at.num)) || (dated ? '' : last?.num ?? ''),
      memo: text(cell(cells, at.memo)) || payee, split: text(cell(cells, at.split)), group: text(cell(cells, at.group)) || (dated ? '' : last?.group ?? ''),
      debit, credit, net: debit - credit,
      ...(at.class >= 0 ? { class: text(cell(cells, at.class)) } : {}), ...(at.location >= 0 ? { location: text(cell(cells, at.location)) } : {}),
    };
    rows.push(last);
  }
  // under an account's own heading a plain amount means "more" of that account, so its side is not known
  if (at.account < 0 && byAmountOnly && rows.length) return { ...none, problems: [{ row: headerAt + 1, code: 'needsDebitCredit' }] };
  const read = at.split >= 0 && !(at.group >= 0 && rows.every(r => r.group)) ? readPairs(rows, byAmountOnly) : { ...readSides(rows), listedTwice: 0 };
  return {
    entries: read.entries.sort((a, b) => a.fileRow - b.fileRow),
    problems: [...problems, ...read.problems].sort((a, b) => a.row - b.row),
    listedTwice: read.listedTwice, openingRows, datesAmbiguous: found === 'ambiguous', accountTypes,
  };
}
