import { normalizeSearchText } from '../../../lib/textNormalization';

/** Text fields `search_records` for connected apps matches, shared with the server search. */
export const RECORD_SEARCH_FIELDS = ['name', 'number', 'invoiceNumber', 'billNumber', 'poNumber', 'assetTag', 'contactName', 'lender', 'periodId', 'itemName', 'reference', 'description', 'memo', 'notes', 'email', 'title', 'customerName', 'vendorName', 'entityName', 'payee', 'sku', 'code'];

/**
 * Shared search language for the app palette and the server search endpoint.
 * It only reads text that the caller is allowed to see. It never calculates a figure and
 * never sends a query anywhere.
 */
export type SearchCollection =
  | 'invoices' | 'bills' | 'estimates' | 'purchaseOrders' | 'creditNotes' | 'vendorCredits'
  | 'customers' | 'vendors' | 'transactions' | 'journalEntries' | 'payments' | 'projects'
  | 'inventory' | 'documents' | 'employees' | 'chartAccounts' | 'recurring' | 'leads' | 'deals';

export interface SearchField {
  /** A stable word the screen turns into "found on a line", "found in a note", etc. */
  key: string;
  value: string;
  /** 1-based line/item number when the value is one line of a document. */
  line?: number;
  /** 1 is a title/number, 2 is a normal field, 3 is OCR text. */
  weight?: 1 | 2 | 3;
}

export interface SearchDocument {
  collection: SearchCollection | string;
  id: string;
  title: string;
  subtitle?: string;
  type: string;
  fields: SearchField[];
  /** Major units, for "acme 1,250". */
  amounts: number[];
  /** ISO dates, for "rent march". */
  dates: string[];
  /** Normalised workflow status, for "unpaid". */
  statuses: string[];
  nav?: { recordType?: string; tab?: string; sub?: string };
}

export interface SearchPeriod {
  startDate: string;
  endDate: string;
  month?: number;
  year?: number;
}

export interface SearchFigureQuestion {
  report: string;
  startDate: string;
  endDate: string;
  period: SearchPeriod;
}

export interface ParsedSearchQuery {
  raw: string;
  folded: string;
  /** Literal content words, with numbers, months and status words removed. */
  textTerms: string[];
  /** Plain numbers (amounts, phone and tax numbers) matched against amounts or any shown field. */
  numbers: ParsedSearchNumber[];
  /** First number, kept for callers that ask for one amount. */
  amount?: ParsedSearchNumber;
  month?: number;
  year?: number;
  period?: SearchPeriod;
  unpaid: boolean;
  /** A figure question opens a report for its period; no figure is ever produced or estimated here. */
  figure?: SearchFigureQuestion;
}

export interface ParsedSearchNumber {
  value: number;
  digits: string;
  raw: string;
  /** True when the typed number has decimals and must match an amount, never text that contains the digits. */
  decimal: boolean;
}

export interface MatchedSearchField {
  field: SearchField;
  snippet: string;
  mark?: string;
}

export interface ScoredSearchDocument {
  document: SearchDocument;
  score: number;
  matches: MatchedSearchField[];
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'on', 'in', 'at', 'with', 'and', 'or', 'by', 'is', 'are', 'was', 'were',
  'how', 'do', 'does', 'did', 'i', 'we', 'you', 'my', 'our', 'me', 'can', 'could', 'would', 'should', 'please',
  'where', 'what', 'which', 'who', 'find', 'open', 'go', 'show', 'want', 'need', 'get', 'make', 'take', 'there', 'it', 'this', 'that',
  'el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'y', 'o', 'que', 'como', 'cómo', 'donde', 'dónde', 'mi', 'mis',
  '\u05e9\u05dc', '\u05d0\u05ea', '\u05e2\u05dd', '\u05e2\u05dc', '\u05d0\u05d9\u05da', '\u05d0\u05d9\u05e4\u05d4', '\u05de\u05d4', '\u05de\u05d9', '\u05d0\u05e0\u05d9', '\u05e9\u05dc\u05d9', '\u05d3\u05d5', '\u05e0\u05d0', '\u05d1\u05d1\u05e7\u05e9\u05d4',
]);

const UNPAID_WORDS = [
  'unpaid', 'open', 'overdue', 'outstanding', 'due', 'not paid', 'not yet paid', 'impagada', 'impagado', 'impago', 'impagas', 'impagos',
  'pendiente', 'pendientes', 'vencida', 'vencido', 'vencidas', 'vencidos', '\u05dc\u05d0 \u05e9\u05d5\u05dc\u05dd', '\u05dc\u05d0 \u05e9\u05d5\u05dc\u05de\u05d4', '\u05e4\u05ea\u05d5\u05d7', '\u05e4\u05ea\u05d5\u05d7\u05d4', '\u05d1\u05d0\u05d9\u05d7\u05d5\u05e8',
];

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, enero: 1, \u05d9\u05e0\u05d5\u05d0\u05e8: 1,
  february: 2, feb: 2, febrero: 2, \u05e4\u05d1\u05e8\u05d5\u05d0\u05e8: 2,
  march: 3, mar: 3, marzo: 3, \u05de\u05e8\u05e5: 3, \u05de\u05e8\u05e1: 3,
  april: 4, apr: 4, abril: 4, \u05d0\u05e4\u05e8\u05d9\u05dc: 4,
  may: 5, mayo: 5, \u05de\u05d0\u05d9: 5,
  june: 6, jun: 6, junio: 6, \u05d9\u05d5\u05e0\u05d9: 6,
  july: 7, jul: 7, julio: 7, \u05d9\u05d5\u05dc\u05d9: 7,
  august: 8, aug: 8, agosto: 8, \u05d0\u05d5\u05d2\u05d5\u05e1\u05d8: 8,
  september: 9, sep: 9, sept: 9, septiembre: 9, \u05e1\u05e4\u05d8\u05de\u05d1\u05e8: 9,
  october: 10, oct: 10, octubre: 10, \u05d0\u05d5\u05e7\u05d8\u05d5\u05d1\u05e8: 10,
  november: 11, nov: 11, noviembre: 11, \u05e0\u05d5\u05d1\u05de\u05d1\u05e8: 11,
  december: 12, dec: 12, diciembre: 12, \u05d3\u05e6\u05de\u05d1\u05e8: 12,
};

/** Lowercase, remove Hebrew points and Spanish accents, turn punctuation into spaces. */
export function foldSearchText(text: string): string {
  return normalizeSearchText(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Folds text for matching while mapping every folded character back to the original string. */
export function foldSearchTextWithOffsets(text: string): { folded: string; startMap: number[]; endMap: number[] } {
  let folded = '';
  const startMap: number[] = [];
  const endMap: number[] = [];
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const rawPiece = text.slice(i, i + step);
    const piece = normalizeSearchText(rawPiece)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ');
    for (const ch of piece) {
      if (/\s/.test(ch)) {
        if (folded.length > 0) {
          if (pendingSpaceStart < 0) pendingSpaceStart = i;
          pendingSpaceEnd = i + step;
        }
      } else {
        if (pendingSpaceStart >= 0) {
          folded += ' ';
          startMap.push(pendingSpaceStart);
          endMap.push(pendingSpaceEnd);
          pendingSpaceStart = -1;
          pendingSpaceEnd = -1;
        }
        folded += ch;
        startMap.push(i);
        endMap.push(i + step);
      }
    }
    i += step;
  }
  return { folded, startMap, endMap };
}

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function foldSearchWord(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019']/g, '');
}

export function searchTokens(text: string): string[] {
  return foldSearchText(text).split(' ').filter(Boolean);
}

export function levenshtein(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length];
}

function typoBudget(word: string): number {
  if (word.length < 4) return 0;
  if (word.length <= 6) return 1;
  return 2;
}

const formCache = new Map<string, readonly string[]>();
export function wordForms(word: string): readonly string[] {
  const cached = formCache.get(word);
  if (cached) return cached;
  const forms = new Set<string>([word]);
  if (word.length > 3 && word.endsWith('ies')) forms.add(`${word.slice(0, -3)}y`);
  if (word.length > 3 && word.endsWith('es')) forms.add(word.slice(0, -2));
  if (word.length > 2 && word.endsWith('s') && !word.endsWith('ss')) forms.add(word.slice(0, -1));
  const list = [...forms];
  formCache.set(word, list);
  return list;
}

export function sameSearchWord(a: string, b: string): boolean {
  if (a === b) return true;
  const left = wordForms(a);
  const right = wordForms(b);
  return left.some(form => right.includes(form));
}

/** How a query word meets one word of the text: exact/plural, prefix or small typo. */
export function matchSearchWord(queryWord: string, word: string, allowTypo = true): 'exact' | 'prefix' | 'typo' | null {
  if (sameSearchWord(queryWord, word)) return 'exact';
  if (queryWord.length >= 3 && (word.startsWith(queryWord) || queryWord.startsWith(word)) && Math.min(word.length, queryWord.length) >= 3) return 'prefix';
  if (queryWord.length < 3 && word.includes(queryWord)) return 'prefix';
  const budget = allowTypo ? typoBudget(queryWord) : 0;
  if (budget > 0 && wordForms(word).some(form => wordForms(queryWord).some(query => levenshtein(query, form, budget) <= budget))) return 'typo';
  return null;
}

/** Shortest edit distance word in the text for a query word, used to mark a misspelt match. */
function closestWord(queryWord: string, words: string[]): { word: string; kind: 'exact' | 'prefix' | 'typo' } | null {
  let best: { word: string; kind: 'exact' | 'prefix' | 'typo'; rank: number } | null = null;
  for (const word of words) {
    const hit = matchSearchWord(queryWord, word);
    if (!hit) continue;
    const rank = hit === 'exact' ? 0 : hit === 'prefix' ? 1 : 2;
    if (!best || rank < best.rank) best = { word, kind: hit, rank };
  }
  return best ? { word: best.word, kind: best.kind } : null;
}

function pad(n: number): string { return String(n).padStart(2, '0'); }
function lastDay(y: number, m: number): number {
  return m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
}
function monthPeriod(year: number, month: number): SearchPeriod {
  return { year, month, startDate: `${year}-${pad(month)}-01`, endDate: `${year}-${pad(month)}-${pad(lastDay(year, month))}` };
}

function periodOf(raw: string, folded: string, today: string): { period?: SearchPeriod; month?: number; year?: number; consumed: string[] } {
  const todayMatch = /^(\d{4})-(\d{2})/.exec(today);
  const y = todayMatch ? Number(todayMatch[1]) : 0;
  const m = todayMatch ? Number(todayMatch[2]) : 0;
  const consumed: string[] = [];
  let period: SearchPeriod | undefined;
  const relative = [
    [/\blast month\b|\bprevious month\b|\bmes pasado\b|\bel mes pasado\b|\b\u05d4\u05d7\u05d5\u05d3\u05e9 \u05e9\u05e2\u05d1\u05e8\b/, () => { const pm = m === 1 ? 12 : m - 1; const py = m === 1 ? y - 1 : y; return monthPeriod(py, pm); }],
    [/\bthis month\b|\bcurrent month\b|\beste mes\b|\bdel mes\b|\b\u05d4\u05d7\u05d5\u05d3\u05e9 \u05d4\u05d6\u05d4\b|\b\u05d4\u05d7\u05d5\u05d3\u05e9\b/, () => monthPeriod(y, m)],
    [/\blast year\b|\bprevious year\b|\baño pasado\b|\bel año pasado\b|\b\u05d4\u05e9\u05e0\u05d4 \u05e9\u05e2\u05d1\u05e8\u05d4\b/, () => ({ year: y - 1, startDate: `${y - 1}-01-01`, endDate: `${y - 1}-12-31` })],
    [/\bthis year\b|\bcurrent year\b|\beste año\b|\b\u05d4\u05e9\u05e0\u05d4 \u05d4\u05d6\u05d0\u05ea\b|\b\u05d4\u05e9\u05e0\u05d4\b/, () => ({ year: y, startDate: `${y}-01-01`, endDate: `${y}-12-31` })],
  ] as const;
  for (const [pattern, make] of relative) {
    const hit = pattern.exec(folded);
    if (hit) {
      if (y && m) period = make();
      consumed.push(...hit[0].split(/\s+/).filter(Boolean));
      break;
    }
  }
  let month: number | undefined;
  let year: number | undefined;
  for (const token of folded.split(' ')) {
    if (MONTHS[token]) { month = MONTHS[token]; consumed.push(token); }
    if (/^(?:19|20|21)\d{2}$/.test(token)) { year = Number(token); consumed.push(token); }
  }
  if (!period && month) {
    const py = year ?? y;
    if (py) period = monthPeriod(py, month);
  }
  if (period && month && period.month === undefined) period = { ...period, month, ...(year ? { year } : {}) };
  // A bare year is a period for a figure question, not a content word on a record.
  if (!period && year) period = { year, startDate: `${year}-01-01`, endDate: `${year}-12-31` };
  if (period && month && !period.startDate.includes('-')) period = { ...period, month };
  return { ...(period ? { period } : {}), ...(month ? { month } : {}), ...(year ? { year } : {}), consumed };
}

function detectUnpaid(folded: string): { unpaid: boolean; consumed: string[] } {
  const consumed: string[] = [];
  let unpaid = false;
  let left = ` ${folded} `;
  for (const phrase of [...UNPAID_WORDS].sort((a, b) => b.length - a.length)) {
    const p = foldSearchText(phrase);
    if (!p) continue;
    if (` ${folded} `.includes(` ${p} `)) {
      unpaid = true;
      consumed.push(...p.split(' '));
      left = left.split(` ${p} `).join(' ');
    }
  }
  return { unpaid, consumed };
}

function detectFigure(folded: string, period: SearchPeriod | undefined, raw: string): SearchFigureQuestion | undefined {
  const pnl = /\b(profit|net income|net profit|earnings|revenue|income|loss|margin|sales)\b|\u05e8\u05d5\u05d5\u05d7|\u05d4\u05db\u05e0\u05e1\u05d5\u05ea|\u05de\u05db\u05d9\u05e8\u05d5\u05ea|\u05d4\u05e4\u05e1\u05d3|ganancia|ingreso|utilidad|ventas|perdida/.test(folded);
  const cash = /\b(cash flow|cash position|runway)\b|\u05ea\u05d6\u05e8\u05d9\u05dd|flujo de caja/.test(folded);
  const balance = /\b(balance sheet|net worth|what we own|what we owe)\b|\u05de\u05d0\u05d6\u05df|balance general/.test(folded);
  const owes = /\b(who owes me|receivables|unpaid invoices)\b|\u05de\u05d9 \u05d7\u05d9\u05d9\u05d1 \u05dc\u05d9|por cobrar/.test(folded);
  if (!pnl && !cash && !balance && !owes) return undefined;
  if (!period) return undefined;
  if (!/\b(how much|what|show|whats|what's)\b|\u05db\u05de\u05d4|\u05de\u05d4|cuanto|cuánto|cual|cuál/.test(folded) && !/\blast month\b|\bthis month\b|\blast year\b|\bthis year\b|\u05d4\u05d7\u05d5\u05d3\u05e9|\u05d4\u05e9\u05e0\u05d4|mes pasado|este mes|año pasado|este año/.test(folded) && !/\b(profit|net income|net profit|loss|margin)\b|\u05e8\u05d5\u05d5\u05d7|ganancia|utilidad/.test(folded)) return undefined;
  void raw;
  const report = cash ? 'cash-flow' : balance ? 'balance-sheet' : owes ? 'ar-aging' : 'pnl';
  return { report, startDate: period.startDate, endDate: period.endDate, period };
}

/** Reads a typed number as an amount, accepting 1,250.00, 1.250,00, 45,00 and plain digits. */
function parseSearchNumber(bare: string): ParsedSearchNumber | null {
  const token = bare.replace(/^[$€£₪]\s*/, '');
  if (!/^\d[\d.,]*$/.test(token) || /[.,]$/.test(token) || /[.,]{2}/.test(token)) return null;
  const hasComma = token.includes(',');
  const hasDot = token.includes('.');
  let normalized: string;
  let decimal = false;
  if (hasComma && hasDot) {
    const separator = token.lastIndexOf(',') > token.lastIndexOf('.') ? ',' : '.';
    const parts = token.split(separator);
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    normalized = `${parts[0].replace(/[.,]/g, '')}.${parts[1]}`;
    decimal = true;
  } else if (hasComma) {
    if (/^\d{1,3}(,\d{3})+$/.test(token)) normalized = token.replace(/,/g, '');
    else if (/^\d+,\d+$/.test(token)) { normalized = token.replace(',', '.'); decimal = true; }
    else return null;
  } else if (hasDot) {
    if (!/^\d+\.\d+$/.test(token)) return null;
    normalized = token;
    decimal = true;
  } else normalized = token;
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return { value, digits: token.replace(/[^\d]/g, ''), raw: token, decimal };
}

/** Read anything a person can type: words, amounts, months, "unpaid", and figure questions. */
export function parseSearchQuery(raw: string, today = localToday()): ParsedSearchQuery {
  const trimmed = raw.trim();
  const folded = foldSearchText(trimmed);
  const tokens = trimmed.match(/"([^"]*)"|'([^']*)'|(\S+)/g) ?? [];
  const numbers: ParsedSearchQuery['numbers'] = [];
  const wordsBefore: string[] = [];
  for (const token of tokens) {
    const clean = token.replace(/^["']|["']$/g, '');
    let bareEnd = clean.length;
    while (bareEnd > 0 && '.,;:!?'.includes(clean[bareEnd - 1])) bareEnd -= 1;
    const bare = clean.slice(0, bareEnd);
    const parsedNumber = parseSearchNumber(bare);
    const isYear = Boolean(parsedNumber && !parsedNumber.decimal && /^(?:19|20|21)\d{2}$/.test(parsedNumber.digits));
    if (parsedNumber && !isYear) {
      numbers.push(parsedNumber);
      continue;
    }
    wordsBefore.push(clean);
  }
  const amount = numbers[0];
  const withoutAmounts = wordsBefore.join(' ');
  const foldForParts = foldSearchText(withoutAmounts);
  const { period, month, year, consumed: periodWords } = periodOf(withoutAmounts, foldForParts, today);
  const effectiveMonth = month ?? period?.month;
  const effectiveYear = year ?? period?.year;
  const { unpaid, consumed: statusWords } = detectUnpaid(foldForParts);
  const consumed = new Set([...periodWords, ...statusWords]);
  const textTerms = foldForParts.split(' ').filter(word => word && !consumed.has(word) && !STOP_WORDS.has(word));
  const figure = detectFigure(foldSearchText(trimmed), period, trimmed);
  return {
    raw: trimmed,
    folded,
    textTerms,
    numbers,
    ...(amount ? { amount } : {}),
    ...(effectiveMonth ? { month: effectiveMonth } : {}),
    ...(effectiveYear ? { year: effectiveYear } : {}),
    ...(period ? { period } : {}),
    unpaid,
    ...(figure ? { figure } : {}),
  };
}

/** True when a record's status can fairly be called "unpaid" / "open" / "overdue". */
function isUnpaid(doc: SearchDocument): boolean {
  const statuses = doc.statuses.map(s => foldSearchText(s).replace(/\s+/g, '_'));
  if (!statuses.length) return false;
  const paidDone = new Set(['paid', 'void', 'voided', 'draft', 'cancelled', 'canceled', 'closed', 'accepted', 'rejected', 'converted', 'fulfilled', 'completed', 'done', 'shipped']);
  const open = new Set(['unpaid', 'open', 'overdue', 'sent', 'partially_paid', 'partial', 'pending', 'due', 'authorized', 'approved', 'issued']);
  return statuses.some(s => open.has(s) && !paidDone.has(s));
}

function documentMatchesFilters(doc: SearchDocument, query: ParsedSearchQuery): boolean {
  if (query.month || query.year) {
    const month = query.month;
    const year = query.year;
    if (!doc.dates.some(date => {
      const [y, m] = date.split('-').map(Number);
      if (!y || !m) return false;
      if (year && y !== year) return false;
      if (month && m !== month) return false;
      return true;
    })) return false;
  }
  if (query.unpaid && !isUnpaid(doc)) return false;
  return true;
}

function snippetAround(text: string, start: number, end: number): string {
  const from = Math.max(0, start - 48);
  const to = Math.min(text.length, end + 72);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}

function markInText(text: string, queryTerms: string[], fieldWords: string[]): { snippet: string; mark?: string; exact: boolean } {
  const { folded, startMap, endMap } = foldSearchTextWithOffsets(text);
  const mapRange = (at: number, length: number) => ({
    start: startMap[at] ?? 0,
    end: endMap[at + length - 1] ?? text.length,
  });
  for (const term of queryTerms) {
    const at = folded.indexOf(term);
    if (at >= 0) {
      const range = mapRange(at, term.length);
      return { snippet: snippetAround(text, range.start, range.end), mark: term, exact: true };
    }
    const closest = closestWord(term, fieldWords);
    if (closest) {
      const wordAt = folded.indexOf(closest.word);
      if (wordAt >= 0) {
        const range = mapRange(wordAt, closest.word.length);
        return { snippet: snippetAround(text, range.start, range.end), mark: closest.word, exact: closest.kind !== 'typo' };
      }
    }
  }
  return { snippet: text.slice(0, 120).trim(), exact: false };
}

/**
 * Score one already-allowed document. A result that matches a hidden field was never built by
 * the caller, so it cannot appear in the score, snippet or count. All query words must match.
 */
export function scoreSearchDocument(query: ParsedSearchQuery, doc: SearchDocument): ScoredSearchDocument | null {
  if (!query.textTerms.length && !query.numbers.length && !query.month && !query.year && !query.unpaid) return null;
  if (!documentMatchesFilters(doc, query)) return null;
  const fieldTexts = doc.fields.map(field => {
    const foldedValue = foldSearchText(field.value);
    return { field, foldedValue, words: foldedValue.split(' ').filter(Boolean) };
  });
  let score = 0;
  const hits: Array<{ field: SearchField; term: string; kind: string; weight: number }> = [];
  for (const term of query.textTerms) {
    let best: { field: SearchField; kind: string; weight: number; word: string } | null = null;
    for (const item of fieldTexts) {
      const closest = closestWord(term, item.words);
      if (!closest) continue;
      const weight = item.field.weight ?? 2;
      const rank = closest.kind === 'exact' ? 12 : closest.kind === 'prefix' ? 8 : 5;
      const value = rank + (weight === 1 ? 4 : weight === 2 ? 0 : -2);
      if (!best || value > best.weight) best = { field: item.field, kind: closest.kind, weight: value, word: closest.word };
    }
    if (!best) return null;
    score += best.weight;
    hits.push({ field: best.field, term, kind: best.kind, weight: best.weight });
    if (best.kind === 'exact') score += 1;
  }
  // Phrase bonus when all query words appear next to each other in one field.
  if (query.textTerms.length > 1) {
    const phrase = query.textTerms.join(' ');
    if (fieldTexts.some(item => item.foldedValue.includes(phrase))) score += 15;
  }
  for (const number of query.numbers) {
    const amountField = fieldTexts.find(item => item.field.key === 'amount')?.field ?? { key: 'amount', value: number.raw };
    // Money has at most three decimals (KWD), so half of its smallest unit is the equality tolerance.
    const amountMatch = doc.amounts.some(n => Math.abs(n - number.value) < 0.0005);
    if (amountMatch) {
      score += 10;
      hits.push({ field: amountField, term: number.digits, kind: 'amount', weight: 10 });
      continue;
    }
    if (number.decimal) return null;
    const textMatch = fieldTexts.find(item => item.field.key !== 'amount' && item.foldedValue.replace(/\s+/g, '').includes(number.digits));
    if (!textMatch) return null;
    score += 7;
    hits.push({ field: textMatch.field, term: number.digits, kind: 'number', weight: 7 });
  }
  if (query.unpaid) score += 4;
  if (query.month || query.year) score += 3;
  const primary = fieldTexts.find(item => (item.field.weight ?? 2) === 1);
  if (primary && query.textTerms.some(term => primary.words.some(word => sameSearchWord(term, word)))) score += 12;
  score += Math.max(0, 4 - (doc.fields.length > 8 ? 2 : 0));
  const queryWords = query.textTerms;
  const used = new Set<string>();
  const matches: MatchedSearchField[] = [];
  for (const hit of hits) {
    const key = `${hit.field.key}:${hit.field.line ?? ''}`;
    if (used.has(key)) continue;
    used.add(key);
    const foldedValue = foldSearchText(hit.field.value);
    const words = foldedValue.split(' ').filter(Boolean);
    const found = markInText(hit.field.value, queryWords.length ? queryWords : [hit.term], words);
    matches.push({ field: hit.field, snippet: found.snippet, ...(found.mark ? { mark: found.mark } : {}) });
    if (matches.length >= 3) break;
  }
  if (!matches.length && doc.fields.length) {
    const first = doc.fields[0];
    matches.push({ field: first, snippet: first.value.slice(0, 120).trim() });
  }
  return { document: doc, score, matches };
}

/** Ranks results best first, deterministically. */
export function rankSearchDocuments(query: ParsedSearchQuery, docs: SearchDocument[], limit = 40): ScoredSearchDocument[] {
  return docs
    .map(doc => scoreSearchDocument(query, doc))
    .filter((hit): hit is ScoredSearchDocument => Boolean(hit))
    .sort((a, b) => b.score - a.score || a.document.title.localeCompare(b.document.title, 'en') || a.document.id.localeCompare(b.document.id))
    .slice(0, limit);
}
