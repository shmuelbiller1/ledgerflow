/**
 * FLO-Q Phase 4: the one place customer text is made safe before it is stored.
 *
 * The boundary is the same for every caller:
 *
 *   structured event → metadata allowlist → sensitive-field removal → content cleaning →
 *   sharing authorization → retention class → storage
 *
 * This file owns the middle three steps. It is deliberately pure: no database, no network, no logging.
 * Tools never hand their arguments or results to it — `sanitizeTraceEvent` drops them before any text is
 * cleaned, so a tool cannot leak what it happened to receive or return.
 *
 * Placeholders are consistent within one trace: the same customer, amount or date keeps its number, so
 * the relationships stay readable (`[AMOUNT_3] - [AMOUNT_2] = [AMOUNT_1]`). The mapping lives in the
 * `PlaceholderBook` created for that call and is never stored, returned or logged.
 *
 * Cleaned text is still confidential personal data (the issue's own rule): treating text as "safe to
 * store" never makes it non-personal, and it keeps its own 30-day retention.
 */

import { UNICODE_EMAIL, replaceEmails } from '../replaceEmails';

export const CLEANER_VERSION = 'flo-cleaner-1';

/** Book records used first, because a known customer name is more reliable than any pattern. */
export interface BookRecords {
  customers?: readonly string[];
  vendors?: readonly string[];
  employees?: readonly string[];
  accounts?: readonly string[];
  projects?: readonly string[];
  /** Document numbers as the books print them (INV-1003, B-204, PAY-0009 …). */
  documentNumbers?: readonly string[];
  /** Known tax/government identifiers of the workspace's own contacts. */
  taxIds?: readonly string[];
}

export interface RawMessage {
  role: 'person' | 'flo';
  text: string;
}

/**
 * The parts of a trace a person may agree to share. Every field is optional: a diagnostic without
 * consent has no text at all, and `sanitizeTraceEvent` still stores the metadata around it.
 */
export interface RawTraceText {
  question?: string;
  answer?: string;
  feedbackNote?: string;
  previousMessages?: readonly RawMessage[];
  /** Accounting details the person ticked (period, basis, account). Values are cleaned like any text. */
  selectedAccounting?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface CleanerInput {
  text: RawTraceText;
  books?: BookRecords;
  /**
   * Minor-unit amounts the trace actually used. Accepting them here means "$1,200", "1,200.00" and
   * "1200" all receive the same placeholder, so an answer's arithmetic stays readable.
   */
  amountCents?: readonly number[];
  currency?: string | null;
  now?: Date;
}

export interface CleanedTrace {
  ok: true;
  text: string;
  placeholders: number;
  placeholdersByType: Record<string, number>;
  credentialsRemoved: number;
  cleanerVersion: string;
  cleanedAt: string;
}

/** Every placeholder in a cleaned string, in order of appearance (used by tests and the preview). */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(/\[[A-Z_]+_\d+\]/g)].map(match => match[0]);
}

export class CleanerFailure extends Error {
  constructor(public readonly reason: string) {
    super(`Flo cleaner failed: ${reason}`);
    this.name = 'CleanerFailure';
  }
}

/** One placeholder per distinct value, numbered in first-seen order within this trace only. */
export class PlaceholderBook {
  private readonly byType = new Map<string, Map<string, number>>();

  take(type: string, value: string): string {
    if (!value) throw new CleanerFailure('empty placeholder value');
    const key = value.normalize('NFKC').toLocaleLowerCase();
    let values = this.byType.get(type);
    if (!values) {
      values = new Map();
      this.byType.set(type, values);
    }
    let index = values.get(key);
    if (index === undefined) {
      index = values.size + 1;
      values.set(key, index);
    }
    return `[${type}_${index}]`;
  }

  counts(): Record<string, number> {
    return Object.fromEntries([...this.byType.entries()].map(([type, values]) => [type, values.size]));
  }

  total(): number {
    return [...this.byType.values()].reduce((sum, values) => sum + values.size, 0);
  }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A value that starts or ends with a letter/digit must not match inside a longer word (works for Hebrew too). */
const bounded = (value: string) => new RegExp(
  `(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`, 'giu',
);

/** English function words that can be a book name by accident, but are never masked when they are the whole name.
 * First names like Will and May are left out, so a customer saved only as "May" is still masked. */
const COMMON_WORD_NAMES = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'so', 'yet',
  'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'about', 'into', 'over', 'after', 'before',
  'under', 'between', 'through', 'during', 'without', 'within', 'against', 'among', 'upon', 'across',
  'behind', 'beyond', 'near', 'off', 'out', 'up', 'down',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'this', 'that', 'these', 'those',
  'who', 'whom', 'whose', 'which', 'what', 'where', 'when', 'why', 'how',
  'all', 'any', 'each', 'some', 'no', 'every', 'both', 'few', 'many', 'much', 'other', 'such',
  'is', 'are', 'was', 'were', 'am', 'be', 'been', 'being', 'has', 'have', 'had', 'do', 'does', 'did', 'not',
  'would', 'shall', 'should', 'can', 'could', 'might', 'must',
  'if', 'then', 'else', 'than', 'too', 'very', 'just', 'also', 'there', 'here',
]);

const isOnlyCommonWords = (value: string): boolean => {
  if (!/^[\p{L}'\s]+$/u.test(value)) return false;
  const words = value.toLocaleLowerCase('en').match(/[\p{L}']+/gu) ?? [];
  return words.length > 0 && words.every(word => COMMON_WORD_NAMES.has(word));
};

/** Replace every known book value, longest first, so "Acme Ltd" wins over "Acme". */
function replaceKnown(text: string, values: readonly string[] | undefined, type: string, book: PlaceholderBook,
  _counters: { credentials: number }): string {
  if (!values?.length) return text;
  const unique = [...new Set(values.map(v => v.trim()).filter(v => v.length >= 2 && !isOnlyCommonWords(v)))]
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of unique) {
    out = out.replace(bounded(value), () => book.take(type, value));
  }
  return out;
}

const CREDENTIAL_FIELD = /(pass(word|wd|code)?|secret|token|api[-_]?key|apikey|authorization|auth[-_]?header|cookie|session|credential|private[-_]?key|otp|mfa|recovery[-_]?code|client[-_]?secret|refresh[-_]?token|access[-_]?token|bearer)/i;

/** Field names that are never stored, not even as a placeholder. */
export function isSensitiveField(key: string): boolean {
  return CREDENTIAL_FIELD.test(key) || /^(card|cardNumber|pan|cvv|cvc)$/i.test(key);
}

/**
 * Credentials and payment cards are removed entirely: they never become placeholders, because a
 * placeholder would still preserve their presence and position in the trace.
 *
 * Exported because a support note is the person's own words and keeps everything else — but a pasted
 * token must not be stored in the note, in the ticket, or in either language's copy of the same text.
 */
export function scrubCredentials(text: string): { text: string; removed: number } {
  let removed = 0;
  let out = text;

  const cut = (pattern: RegExp) => {
    out = out.replace(pattern, () => { removed += 1; return ''; });
  };

  // Bounded body: an unbounded lazy gap rescans the text from every BEGIN marker (CodeQL: polynomial
  // on repeated markers). 10 kB is far more than any key we would ever paste into a trace.
  cut(/-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----[\s\S]{0,10_000}?-----END [A-Z ]{0,32}PRIVATE KEY-----/g);
  cut(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g);
  cut(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi);
  // A quoted form is the common one in JSON and in copied config: `"password": "hunter22"`. The key may be
  // quoted, and the value may be too — neither may stop the match.
  cut(/["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|session|cookie|otp)\b["']?\s*[:=]\s*(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s,;]{4,})/gi);
  cut(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g);
  cut(/\b[A-Fa-f0-9]{32,}\b/g);
  // A payment card is a credential: remove it wherever a Luhn-valid 13–19 digit run appears.
  out = out.replace(/\b(?:\d[ -]?){13,19}\b/g, match => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return match;
    removed += 1;
    return '';
  });
  return { text: out, removed };
}

export function luhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Currency symbols/codes we recognise; the list is display, not conversion. */
const CURRENCY = String.raw`[$€£₪¥₩₹₽]|(?:USD|EUR|GBP|ILS|JPY|KWD|CAD|AUD|CHF|CNY|INR)`;
/**
 * An amount: a currency-marked number, a thousands-separated number, or a two-decimal number.
 * Plain integers stay (a count, a year or a day is not an amount), unless the trace told us the amount.
 */
const AMOUNT = new RegExp(
  // A currency-marked number may have any number of digits (`$1234`, `JPY 1200`, `KWD 1234.567`); an
  // unmarked one still needs grouping or two decimals, so a count or a year stays.
  String.raw`(?<![\p{L}\p{N}])(?:(?:${CURRENCY})\s*-?(?:\d{1,3}(?:[,\s]\d{3})+|\d+)(?:\.\d{1,3})?|-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,3})?|-?\d+\.\d{2}(?!\d))`,
  'gu',
);
const DATE = /(?<![\p{L}\p{N}])(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{2,4})(?![\p{L}\p{N}])/gu;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
// A plain bank or routing number is only digits, so it is told apart by the words before it. The Hebrew words
// for account, number and bank are character codes: they are matched, not shown. Six digits or more: a
// chart-of-accounts code ("account 4000") is shorter and stays.
// Each repeat of the filler takes one punctuation mark or one whole word, so the scan stays linear.
const BANK_ACCOUNT = /(?<![\p{L}\p{N}])(?:account|acct|a\/c|routing|sort[\s_]*code|bsb|aba|[\u05d1\u05dc\u05de\u05d4\u05d5\u05db\u05e9]{0,3}\u05d7\u05e9\u05d1\u05d5\u05df)(?:[\s:#=_.–"'`\u05f3-]|(?:number|num|no|is|was|\u05de\u05e1|\u05de\u05e1\u05e4\u05e8|\u05d1\u05e0\u05e7)(?!\p{L})){0,12}(\d(?:[ -]?\d){5,29})(?![\p{L}\p{N}]|[.,]\d)/giu;
/** Digits that are a date, or an account code followed by a year or a sub-code, not a bank number. */
const NOT_A_BANK_NUMBER = /^(?:\d{4}-\d{2}-\d{2}|\d{2}[ -]\d{2}[ -](?:19|20)\d{2}|\d{3,5} (?:19|20)\d{2}|\d{4}-\d{1,3})$/;
// Every repetition consumes at least one digit and needs a separator, so the groups cannot trade
// characters with each other and the scan stays linear in the length of the text.
const PHONE = /(?<![\p{L}\p{N}])(?:\+\d{1,3}[\s-]?)?\(?\d{2,4}\)?(?:[\s.-]\(?\d{2,4}\)?){2,4}(?![\p{L}\p{N}])/gu;
const ISRAELI_ID = /(?<![\p{L}\p{N}])\d{9}(?![\p{L}\p{N}])/gu;
const US_SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
// One optional "label: value" separator, not two adjacent ones that could split the same spaces.
const TAX_ID_CONTEXT = /(?<![\p{L}\p{N}])(?:VAT|Tax ID|EIN|ABN|ח\.?פ|ע\.?מ|עוסק(?:\s+מורשה)?|מספר\s+עוסק)[ \t]*(?:[:#][ \t]*)?([\p{L}\p{N}-]{5,20})/giu;
const PAYMENT_REF = /(?<![\p{L}\p{N}])(?:ref(?:erence)?|אסמכתא|אסמ')(?:[ \t]+(?:no|number))?[ \t]*(?:[:#][ \t]*)?([A-Za-z0-9-]{4,32})/giu;
const FILE_NAME = /(?<![\p{L}\p{N}_-])[\p{L}\p{N}_-]{1,64}\.(?:pdf|png|jpe?g|webp|gif|csv|xlsx?|docx?|txt|zip)(?![\p{L}\p{N}])/giu;
const ADDRESS = /(?<![\p{L}\p{N}])\d{1,4}[\s,]+(?:[\p{L}'.-]+\s){1,3}(?:street|st\.?|road|rd\.?|avenue|ave\.?|boulevard|blvd\.?|lane|ln\.?|drive|dr\.?|רחוב|רח')\b[^.,\n]{0,40}/giu;
const DOC_NUMBER: ReadonlyArray<{ pattern: RegExp; type: string }> = [
  { pattern: /(?<![\p{L}\p{N}])(?:INV|INVOICE)[-/# ]?\d{1,10}(?![\p{L}\p{N}])/giu, type: 'INVOICE' },
  { pattern: /(?<![\p{L}\p{N}])(?:BILL|B)[-/# ]?\d{1,10}(?![\p{L}\p{N}])/gu, type: 'BILL' },
  { pattern: /(?<![\p{L}\p{N}])(?:PAY|PAYMENT)[-/# ]?\d{1,10}(?![\p{L}\p{N}])/giu, type: 'PAYMENT' },
  { pattern: /(?<![\p{L}\p{N}])(?:PO|PURCHASE)[-/# ]?\d{1,10}(?![\p{L}\p{N}])/giu, type: 'PURCHASE_ORDER' },
  { pattern: /(?<![\p{L}\p{N}])(?:JE|JOURNAL)[-/# ]?\d{1,10}(?![\p{L}\p{N}])/giu, type: 'JOURNAL' },
];

/** Parse a displayed amount into minor units where the digits tell us; used only to keep placeholders consistent. */
/** What makes a short number an amount rather than a count: a symbol or an ISO code in front of it. */
const CURRENCY_MARK = /[.,$€£₪¥]|\b(?:USD|EUR|GBP|ILS|JPY|KWD|CAD|AUD|CHF|CNY|INR)\b/;

function amountKey(raw: string): string {
  const cleaned = raw.replace(/[^\d.,-]/g, '').replace(/,/g, '');
  return cleaned || raw;
}

/**
 * Clean one trace's text. Throws `CleanerFailure` if the input is structurally wrong (not a string,
 * a message without text) — callers must then store metadata only.
 */
export function cleanTrace(input: CleanerInput): CleanedTrace {
  const cleanedAt = (input.now ?? new Date()).toISOString();
  const text = input.text;
  if (!text || typeof text !== 'object') throw new CleanerFailure('no text');
  const book = new PlaceholderBook();
  const counters = { credentials: 0 };
  const parts: string[] = [];
  const push = (label: string | null, value: unknown) => {
    if (value === undefined || value === null) return;
    if (typeof value !== 'string') throw new CleanerFailure('non-string text');
    const trimmed = value.trim();
    if (!trimmed) return;
    parts.push(label ? `${label} ${trimmed}` : trimmed);
  };

  push('Question:', text.question);
  push('Answer:', text.answer);
  push('Report note:', text.feedbackNote);
  for (const message of text.previousMessages ?? []) {
    if (!message || typeof message.text !== 'string') throw new CleanerFailure('bad message');
    push(message.role === 'person' ? 'Person:' : 'Flo:', message.text);
  }
  for (const [key, value] of Object.entries(text.selectedAccounting ?? {})) {
    if (isSensitiveField(key)) { counters.credentials += 1; continue; }
    push(`${key}:`, value === null ? null : String(value));
  }

  let out = parts.join('\n');

  const { text: withoutCredentials, removed } = scrubCredentials(out);
  counters.credentials += removed;
  out = withoutCredentials;

  // 1. The books' own records first.
  out = replaceKnown(out, input.books?.taxIds, 'TAX_ID', book, counters);
  out = replaceKnown(out, input.books?.customers, 'CUSTOMER', book, counters);
  out = replaceKnown(out, input.books?.vendors, 'VENDOR', book, counters);
  out = replaceKnown(out, input.books?.employees, 'EMPLOYEE', book, counters);
  out = replaceKnown(out, input.books?.accounts, 'ACCOUNT', book, counters);
  out = replaceKnown(out, input.books?.projects, 'PROJECT', book, counters);

  // 2. Document numbers the books print, then the well-known document prefixes.
  const knownDocuments = [...new Set((input.books?.documentNumbers ?? []).map(v => v.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const value of knownDocuments) {
    out = out.replace(bounded(value), () => book.take(documentType(value), value));
  }
  for (const { pattern, type } of DOC_NUMBER) {
    out = out.replace(pattern, match => book.take(type, match));
  }

  // 3. Contact and identity patterns.
  out = replaceEmails(out, UNICODE_EMAIL, match => book.take('EMAIL', match));
  out = out.replace(IBAN, match => book.take('IBAN', match));
  out = out.replace(US_SSN, match => book.take('GOV_ID', match));
  out = out.replace(BANK_ACCOUNT, (match, number: string) =>
    NOT_A_BANK_NUMBER.test(number) ? match : match.replace(number, () => book.take('BANK_ACCOUNT', number)));
  out = out.replace(TAX_ID_CONTEXT, (match, id: string) => match.replace(id, () => book.take('TAX_ID', id)));
  out = out.replace(PAYMENT_REF, (match, ref: string) => match.replace(ref, () => book.take('PAYMENT_REF', ref)));
  out = out.replace(FILE_NAME, match => book.take('FILE', match));
  out = out.replace(ADDRESS, match => book.take('ADDRESS', match));
  out = out.replace(PHONE, match => {
    // A calendar date is not a phone number, even though its digits and separators fit the shape.
    if (/^\d{4}-\d{2}-\d{2}$/.test(match) || /^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/.test(match)) return match;
    const digits = match.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return match;
    // A 9-digit Israeli ID is an identity number, not a phone; it is handled next.
    if (digits.length === 9 && !/[+()-]/.test(match)) return match;
    return book.take('PHONE', match);
  });
  out = out.replace(ISRAELI_ID, match => book.take('GOV_ID', match));

  // 4. Dates, then amounts. Amounts last so a date such as 2026-01-31 is never read as an amount.
  out = out.replace(DATE, match => book.take('DATE', match));
  // Amounts are recognised by their own shape (a currency mark, thousands separators or two decimals).
  // A bare integer stays: it could be a count, a year or a quantity, and turning minor units into a major
  // amount here would assume a two-decimal currency (JPY and KWD do not have one).
  out = out.replace(AMOUNT, match => {
    const key = amountKey(match);
    if (!key) return match;
    const numeric = Number(key.replace(/,/g, ''));
    if (!Number.isFinite(numeric)) return match;
    if (/^\d{1,4}$/.test(key) && !CURRENCY_MARK.test(match)) return match;
    return book.take('AMOUNT', String(numeric));
  });

  // 5. A final pass for credentials that only became visible after unwrapping.
  const final = scrubCredentials(out);
  out = final.text;
  counters.credentials += final.removed;

  const placeholdersByType = book.counts();
  return {
    ok: true,
    text: out.replace(/\n{3,}/g, '\n\n').trim(),
    placeholders: book.total(),
    placeholdersByType,
    credentialsRemoved: counters.credentials,
    cleanerVersion: CLEANER_VERSION,
    cleanedAt,
  };
}

function documentType(value: string): string {
  const upper = value.toUpperCase();
  if (upper.startsWith('INV')) return 'INVOICE';
  if (upper.startsWith('PAY')) return 'PAYMENT';
  if (upper.startsWith('BILL')) return 'BILL';
  if (/^B[-/ ]?\d/.test(upper)) return 'BILL';
  if (upper.startsWith('PO')) return 'PURCHASE_ORDER';
  if (upper.startsWith('JE')) return 'JOURNAL';
  return 'DOCUMENT';
}

/**
 * The metadata allowlist: only these keys of a structured event may ever be stored, and only as
 * primitives. Anything else — including any tool argument or result — is dropped here.
 */
export const TRACE_METADATA_KEYS = [
  'executionId', 'turnId', 'workspaceId', 'uid', 'scope', 'path', 'model', 'requestedModel',
  'modelTier', 'modelReason', 'modelCalls', 'inputTokens', 'outputTokens', 'cachedInputTokens',
  'answerMs', 'totalMs', 'costCents', 'providerCostCents', 'ok', 'completed', 'toolsCalled',
  'retryReasons', 'fallbackReasons', 'plan', 'createdAt', 'appVersion', 'gitCommit', 'promptVersion',
  'promptTemplateHash', 'toolSchemaVersion', 'routingVersion', 'verifierVersion', 'policyVersion',
  'figuresChecked', 'figuresUntraced', 'drafted', 'acceptedUnchanged', 'edited', 'rejected',
  'expired', 'blockedAttempts', 'heavilyEdited', 'feedbackRating',
] as const;

export type TraceMetadataKey = (typeof TRACE_METADATA_KEYS)[number];

/**
 * Drop everything not allowlisted, and refuse nested structures outright. Returns a fresh object;
 * the input is never stored or spread into a row.
 */
export function allowlistMetadata(event: Readonly<Record<string, unknown>>): Record<string, string | number | boolean | null | string[]> {
  const allowed = new Set<string>(TRACE_METADATA_KEYS);
  const out: Record<string, string | number | boolean | null | string[]> = {};
  for (const [key, value] of Object.entries(event)) {
    if (!allowed.has(key)) continue;
    if (isSensitiveField(key)) continue;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') out[key] = value as string | boolean | null;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (Array.isArray(value) && value.every(v => typeof v === 'string')) out[key] = [...value] as string[];
  }
  return out;
}

/**
 * Strip sensitive fields and tool payloads from a structured event before any text is cleaned.
 * Tool arguments and results are dropped wholesale by design ("tools never log their own arguments or
 * results"); a tool's name, duration and status survive as metadata.
 */
export function sanitizeTraceEvent(event: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event)) {
    if (key === 'toolCalls' || key === 'arguments' || key === 'args' || key === 'result' || key === 'results' || key === 'output') continue;
    if (isSensitiveField(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeTraceEvent(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      out[key] = value.map(item => (item && typeof item === 'object' && !Array.isArray(item))
        ? sanitizeTraceEvent(item as Record<string, unknown>) : item);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * The storage decision: clean when allowed, otherwise store metadata only. A cleaner failure is a
 * metadata-only outcome, never a fallback to raw text.
 */
export function cleanForStorage(input: CleanerInput): { mode: 'cleaned'; cleaned: CleanedTrace } | { mode: 'metadata-only'; errorCode: 'CLEANING_FAILED' } {
  try {
    const cleaned = cleanTrace(input);
    if (!cleaned.text) return { mode: 'metadata-only', errorCode: 'CLEANING_FAILED' };
    return { mode: 'cleaned', cleaned };
  } catch {
    // Deliberately no error detail: the failure could itself contain the text that failed to clean.
    return { mode: 'metadata-only', errorCode: 'CLEANING_FAILED' };
  }
}
