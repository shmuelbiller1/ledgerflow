/**
 * E-54 (#1477 Q7): the QuickBooks Desktop IIF transaction sections — TRNS / SPL / ENDTRNS — read into
 * structured groups, ready to go through the existing review/preview path before posting.
 *
 * The format (Intuit's Import Kit and the IIF header docs): a `!TRNS` header line declares the columns of
 * a transaction's header row, a `!SPL` header line declares the columns of its split rows, and an
 * `!ENDTRNS` line ends the block. QuickBooks does not quote: header cells are split on tabs and column
 * names are compared without case. A transaction block carries the double-entry rule itself — the TRNS
 * amount and its splits' amounts must add up to zero — and that rule is enforced here, per group, with
 * the group's line numbers in the refusal.
 *
 * Nothing here guesses: a group whose date, amounts or missing header cells cannot be read is refused
 * as a group and reported with its line numbers; the rest of the file is read untouched. Nothing is
 * posted here — the posting happens through the caller's review and the existing bulk-posting route.
 */
import { parseMoneyCents } from './recordImport';
import { formatMoney } from './moneyFormat';
import { importWords } from '../locales/areas/import-words';

export interface IifSplitLine {
  /** 1-based line number of the SPL row in the file. */
  line: number;
  /** The SPL row's ACCNT cell ('' when the file has no ACCNT column). */
  account: string;
  /** The SPL row's NAME cell ('' when the file has no NAME column). */
  name: string;
  /** The split's signed amount, in the books' currency's minor units. */
  amountCents: number;
  /** The SPL row's MEMO cell. */
  memo: string;
}

export interface IifTransactionGroup {
  /** 1-based line number of the TRNS row. */
  line: number;
  /** The TRNSTYPE the file carries (upper-cased, as written; '' when the file has no column for it). */
  type: string;
  /** YYYY-MM-DD; '' when the file's DATE cell is not a usable date. */
  date: string;
  /** The TRNS row's ACCNT cell ('' when missing). */
  account: string;
  /** The TRNS row's NAME cell ('' when missing). */
  name: string;
  /** The TRNS row's signed amount, in the books' currency's minor units. */
  amountCents: number;
  /** The TRNS row's MEMO cell ('' when missing). */
  memo: string;
  /** The REFNUM-family column cell (REFNUM, DOCNUM, NUM, NUMBER, CHECKNUM); '' when the file has none. */
  refnum: string;
  /** The SPL rows of this group, in file order. */
  splits: IifSplitLine[];
  /** True when the block sums to zero AND every cell that must be read was read. */
  balanced: boolean;
  /** Every reason this group must be refused, with its line numbers. */
  issues: string[];
}

/** Header names a transaction file may carry. Ordered: the first one the file carries wins. */
const TYPE_KEYS = ['TRNSTYPE'];
const DATE_KEYS = ['DATE'];
const ACCOUNT_KEYS = ['ACCNT'];
const NAME_KEYS = ['NAME', 'PAYEE'];
const AMOUNT_KEYS = ['AMOUNT'];
const MEMO_KEYS = ['MEMO', 'DESCRIPTION', 'NOTE'];
const REFNUM_KEYS = ['REFNUM', 'DOCNUM', 'NUM', 'NUMBER', 'CHECKNUM'];

const clean = (value: string | undefined): string => String(value ?? '').replace(/^"|"$/g, '').trim();

/** Reads the cell the file carries for `keys`: the first of those header names wins, even when empty. */
function cell(header: ReadonlyMap<string, number>, parts: string[], keys: readonly string[]): string {
  for (const key of keys) {
    const position = header.get(key);
    if (position !== undefined) return clean(parts[position + 1]);
  }
  return '';
}

/** The header of one transaction section → a name → data-cell position map (0-based). */
function headerMap(parts: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let index = 1; index < parts.length; index++) {
    const name = clean(parts[index]).toUpperCase();
    if (name && !map.has(name)) map.set(name, index - 1);
  }
  return map;
}

/** Digits with an optional sign, currency sign, thousands commas and decimals, or the same in brackets. */
const AMOUNT = /^[+-]?\p{Sc}?[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u;

/**
 * Money as QuickBooks writes it: a plain signed decimal ("-70", "500.00"), optionally with a
 * "CR"/"DR" suffix like QuickBooks' own export writes. Anything else ("1e3", "12 pcs") is not an amount:
 * the shared reader drops what it does not know, so 1e3 would be read as 13.
 */
export function parseIifAmount(raw: string, currency: string): number | null {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  const suffix = /(CR|DR)$/i.exec(s);
  if (suffix) {
    s = s.slice(0, s.length - suffix[0].length).trim();
    const parsed = readAmount(s, currency);
    if (parsed === null) return null;
    return suffix[1].toUpperCase() === 'CR' ? -Math.abs(parsed) : Math.abs(parsed);
  }
  return readAmount(s, currency);
}

function readAmount(text: string, currency: string): number | null {
  const compact = text.replace(/\s/g, '');
  return AMOUNT.test(/^\(.*\)$/.test(compact) ? compact.slice(1, -1) : compact) ? parseMoneyCents(compact, currency) : null;
}

/** Intuit IIF dates are US-order: MM/DD/YYYY (2- or 4-digit year), or YYYY-MM-DD as written. */
export function parseIifDate(raw: string): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const probe = new Date(`${iso}T00:00:00Z`);
      if (!Number.isNaN(probe.getTime()) && probe.toISOString().slice(0, 10) === iso) return iso;
    }
    return '';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const probe = new Date(`${s}T00:00:00Z`);
    if (!Number.isNaN(probe.getTime()) && probe.toISOString().slice(0, 10) === s) return s;
  }
  return '';
}

/** SHA-256 of the text (hex), the same helper the import and migration modules use. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The stable source id of a group: a hash of everything the group says — the reference number rides
 * INSIDE the hash, never alone. A bare REFNUM is not an identity: vendors' bill numbers repeat across
 * files, and a check and an invoice can share one, so two different bills numbered 42 would be
 * reported as one and the second would never post. The number is still kept in the entry's
 * `reference` and `originalRef` for the user to read.
 *
 * Duplicate re-import is detected by this id (the caller keys its ledger ids on it), never by content alone.
 * Position is deliberately excluded: two identical groups in one file are told apart by their occurrence
 * below (and identical groups in different files of one workspace are the same source).
 */
export async function transactionSourceId(group: IifTransactionGroup): Promise<string> {
  const content = [
    group.refnum.trim().toUpperCase(), group.type, group.date, group.account, group.name, group.memo,
    String(group.amountCents),
    ...group.splits.map(s => [s.account, s.name, String(s.amountCents), s.memo].join('|')),
  ].join('\n');
  return `iif-${(await sha256Hex(content)).slice(0, 24)}`;
}

/** Format minor units with the books' currency's own minor-unit exponent (JPY whole, KWD three-decimal). */
function formatAmount(cents: number, currency: string): string {
  return formatMoney(cents, currency);
}

/**
 * Parses the TRNS/SPL/ENDTRNS blocks of an IIF file. Pure: no stores, no clocks, no account lookup.
 * A group is returned even when it has issues — the caller reports and refuses it; the rest of the
 * file is read untouched.
 */
export function parseIifTransactions(content: string, currency: string): IifTransactionGroup[] {
  const lines = content.split(/\r?\n/);
  const groups: IifTransactionGroup[] = [];
  const headers: { TRNS: Map<string, number>; SPL: Map<string, number> } = { TRNS: new Map(), SPL: new Map() };
  let current: {
    line: number; type: string; date: string; account: string; name: string; amountCents: number;
    memo: string; refnum: string; splits: IifSplitLine[]; issues: string[];
  } | null = null;

  const finish = (missingEof: boolean) => {
    if (!current) return;
    const group = current;
    current = null;
    const issues = [...group.issues];
    if (missingEof) issues.push(importWords.t('iifTransactions.lineMissingEndtrnsTransactionWas', { line: group.line }));
    const splitSum = group.splits.reduce((sum, split) => sum + split.amountCents, 0);
    const total = group.amountCents + splitSum;
    if (!group.date) issues.push(importWords.t('iifTransactions.lineDateCellMissingNot', { line: group.line }));
    if (!group.account) issues.push(importWords.t('iifTransactions.lineTrnsRowHasNo', { line: group.line }));
    if (group.amountCents !== 0 && group.splits.length === 0) issues.push(importWords.t('iifTransactions.lineTransactionNoSplitsMust', { line: group.line }));
    if (total !== 0) issues.push(group.splits.length === 1 ? importWords.t('iifTransactions.lineTransactionDoesNotBalance', { line: group.line, amount: formatAmount(group.amountCents, currency), amount2: formatAmount(splitSum, currency), amount3: formatAmount(total, currency) }) : importWords.t('iifTransactions.lineTransactionDoesNotBalance2', { line: group.line, amount: formatAmount(group.amountCents, currency), count: group.splits.length, amount2: formatAmount(splitSum, currency), amount3: formatAmount(total, currency) }));
    groups.push({
      line: group.line,
      type: group.type,
      date: group.date,
      account: group.account,
      name: group.name,
      amountCents: group.amountCents,
      memo: group.memo,
      refnum: group.refnum,
      splits: group.splits,
      balanced: issues.length === 0,
      issues,
    });
  };

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const type = clean(parts[0]).toUpperCase();

    if (type === '!HDR' || type === 'HDR') continue;

    if (type.startsWith('!')) {
      if (type === '!TRNS') {
        if (current) finish(true);
        headers.TRNS = headerMap(parts);
        continue;
      }
      if (type === '!SPL') {
        headers.SPL = headerMap(parts);
        continue;
      }
      if (type === '!ENDTRNS') continue; // the ENDTRNS row itself closes the group
      // any other section header ends the open transaction block
      if (current) finish(true);
      continue;
    }

    if (type === 'ENDTRNS') {
      finish(false);
      continue;
    }

    if (type === 'TRNS') {
      if (current) finish(true); // a TRNS with no ENDTRNS before it: the open block was never closed
      const header = headers.TRNS;
      const typeValue = cell(header, parts, TYPE_KEYS);
      const account = cell(header, parts, ACCOUNT_KEYS);
      const name = cell(header, parts, NAME_KEYS);
      const memo = cell(header, parts, MEMO_KEYS);
      const refnum = cell(header, parts, REFNUM_KEYS);
      const rawAmount = cell(header, parts, AMOUNT_KEYS);
      const issues: string[] = [];
      let amountCents = 0;
      if (!rawAmount) issues.push(importWords.t('iifTransactions.lineTrnsRowHasNo2', { lineNumber }));
      else {
        const parsed = parseIifAmount(rawAmount, currency);
        if (parsed === null) issues.push(importWords.t('iifTransactions.lineTrnsAmountNotAmount', { lineNumber, rawAmount }));
        else amountCents = parsed;
      }
      if (!typeValue) issues.push(importWords.t('iifTransactions.lineTrnsRowHasNo3', { lineNumber }));
      current = {
        line: lineNumber,
        type: typeValue,
        date: parseIifDate(cell(header, parts, DATE_KEYS)),
        account,
        name,
        amountCents,
        memo,
        refnum,
        splits: [],
        issues,
      };
      continue;
    }

    if (type === 'SPL') {
      const header = headers.SPL;
      if (!current) {
        // a split with no transaction before it cannot post
        groups.push({
          line: lineNumber, type: 'SPL', date: '', account: cell(header, parts, ACCOUNT_KEYS), name: '',
          amountCents: 0, memo: '', refnum: '', splits: [], balanced: false,
          issues: [importWords.t('iifTransactions.lineSplRowNoTrns', { lineNumber })],
        });
        continue;
      }
      const account = cell(header, parts, ACCOUNT_KEYS);
      const name = cell(header, parts, NAME_KEYS);
      const memo = cell(header, parts, MEMO_KEYS);
      const rawAmount = cell(header, parts, AMOUNT_KEYS);
      let amountCents = 0;
      if (!rawAmount) {
        current.issues.push(importWords.t('iifTransactions.lineSplRowHasNo', { lineNumber }));
      } else {
        const parsed = parseIifAmount(rawAmount, currency);
        if (parsed === null) current.issues.push(importWords.t('iifTransactions.lineSplAmountNotAmount', { lineNumber, rawAmount }));
        else amountCents = parsed;
      }
      if (!account) current.issues.push(importWords.t('iifTransactions.lineSplRowHasNo2', { lineNumber }));
      current.splits.push({ line: lineNumber, account, name, amountCents, memo });
      continue;
    }

    // any other record (a list data row after a transaction block) belongs to the list reader
  }

  finish(true);
  return groups;
}
