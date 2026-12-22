
export const CLEANER_VERSION = 'flo-cleaner-1';

export interface BookRecords {
  customers?: readonly string[];
  vendors?: readonly string[];
  employees?: readonly string[];
  accounts?: readonly string[];
  projects?: readonly string[];
  documentNumbers?: readonly string[];
  taxIds?: readonly string[];
}

export interface RawMessage {
  role: 'person' | 'flo';
  text: string;
}

export interface RawTraceText {
  question?: string;
  answer?: string;
  feedbackNote?: string;
  previousMessages?: readonly RawMessage[];
  selectedAccounting?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface CleanerInput {
  text: RawTraceText;
  books?: BookRecords;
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

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(/\[[A-Z_]+_\d+\]/g)].map(match => match[0]);
}

export class CleanerFailure extends Error {
  constructor(public readonly reason: string) {
    super(`Flo cleaner failed: ${reason}`);
    this.name = 'CleanerFailure';
  }
}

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

const bounded = (value: string) => new RegExp(
  `(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`, 'giu',
);

function replaceKnown(text: string, values: readonly string[] | undefined, type: string, book: PlaceholderBook,
  _counters: { credentials: number }): string {
  if (!values?.length) return text;
  const unique = [...new Set(values.map(v => v.trim()).filter(v => v.length >= 2))]
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of unique) {
    out = out.replace(bounded(value), () => book.take(type, value));
  }
  return out;
}

const CREDENTIAL_FIELD = /(pass(word|wd|code)?|secret|token|api[-_]?key|apikey|authorization|auth[-_]?header|cookie|session|credential|private[-_]?key|otp|mfa|recovery[-_]?code|client[-_]?secret|refresh[-_]?token|access[-_]?token|bearer)/i;

export function isSensitiveField(key: string): boolean {
  return CREDENTIAL_FIELD.test(key) || /^(card|cardNumber|pan|cvv|cvc)$/i.test(key);
}

export function scrubCredentials(text: string): { text: string; removed: number } {
  let removed = 0;
  let out = text;

  const cut = (pattern: RegExp) => {
    out = out.replace(pattern, () => { removed += 1; return ''; });
  };

  cut(/-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----[\s\S]{0,10_000}?-----END [A-Z ]{0,32}PRIVATE KEY-----/g);
  cut(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g);
  cut(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi);
  cut(/["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|session|cookie|otp)\b["']?\s*[:=]\s*(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s,;]{4,})/gi);
  cut(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g);
  cut(/\b[A-Fa-f0-9]{32,}\b/g);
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

const CURRENCY = String.raw`[$€£₪¥₩₹₽]|(?:USD|EUR|GBP|ILS|JPY|KWD|CAD|AUD|CHF|CNY|INR)`;
const AMOUNT = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?:${CURRENCY})\s*-?(?:\d{1,3}(?:[,\s]\d{3})+|\d+)(?:\.\d{1,3})?|-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,3})?|-?\d+\.\d{2}(?!\d))`,
  'gu',
);
const DATE = /(?<![\p{L}\p{N}])(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{2,4})(?![\p{L}\p{N}])/gu;
const EMAIL = /[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const PHONE = /(?<![\p{L}\p{N}])(?:\+\d{1,3}[\s-]?)?\(?\d{2,4}\)?(?:[\s.-]\(?\d{2,4}\)?){2,4}(?![\p{L}\p{N}])/gu;
const ISRAELI_ID = /(?<![\p{L}\p{N}])\d{9}(?![\p{L}\p{N}])/gu;
const US_SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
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

const CURRENCY_MARK = /[.,$€£₪¥]|\b(?:USD|EUR|GBP|ILS|JPY|KWD|CAD|AUD|CHF|CNY|INR)\b/;

function amountKey(raw: string): string {
  const cleaned = raw.replace(/[^\d.,-]/g, '').replace(/,/g, '');
  return cleaned || raw;
}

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

  out = replaceKnown(out, input.books?.taxIds, 'TAX_ID', book, counters);
  out = replaceKnown(out, input.books?.customers, 'CUSTOMER', book, counters);
  out = replaceKnown(out, input.books?.vendors, 'VENDOR', book, counters);
  out = replaceKnown(out, input.books?.employees, 'EMPLOYEE', book, counters);
  out = replaceKnown(out, input.books?.accounts, 'ACCOUNT', book, counters);
  out = replaceKnown(out, input.books?.projects, 'PROJECT', book, counters);

  const knownDocuments = [...new Set((input.books?.documentNumbers ?? []).map(v => v.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const value of knownDocuments) {
    out = out.replace(bounded(value), () => book.take(documentType(value), value));
  }
  for (const { pattern, type } of DOC_NUMBER) {
    out = out.replace(pattern, match => book.take(type, match));
  }

  out = out.replace(EMAIL, match => book.take('EMAIL', match));
  out = out.replace(IBAN, match => book.take('IBAN', match));
  out = out.replace(US_SSN, match => book.take('GOV_ID', match));
  out = out.replace(TAX_ID_CONTEXT, (match, id: string) => match.replace(id, () => book.take('TAX_ID', id)));
  out = out.replace(PAYMENT_REF, (match, ref: string) => match.replace(ref, () => book.take('PAYMENT_REF', ref)));
  out = out.replace(FILE_NAME, match => book.take('FILE', match));
  out = out.replace(ADDRESS, match => book.take('ADDRESS', match));
  out = out.replace(PHONE, match => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(match) || /^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/.test(match)) return match;
    const digits = match.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return match;
    if (digits.length === 9 && !/[+()-]/.test(match)) return match;
    return book.take('PHONE', match);
  });
  out = out.replace(ISRAELI_ID, match => book.take('GOV_ID', match));

  out = out.replace(DATE, match => book.take('DATE', match));
  out = out.replace(AMOUNT, match => {
    const key = amountKey(match);
    if (!key) return match;
    const numeric = Number(key.replace(/,/g, ''));
    if (!Number.isFinite(numeric)) return match;
    if (/^\d{1,4}$/.test(key) && !CURRENCY_MARK.test(match)) return match;
    return book.take('AMOUNT', String(numeric));
  });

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

export const TRACE_METADATA_KEYS = [
  'executionId', 'turnId', 'workspaceId', 'uid', 'scope', 'path', 'model', 'requestedModel',
  'modelTier', 'modelReason', 'modelCalls', 'inputTokens', 'outputTokens', 'cachedInputTokens',
  'answerMs', 'totalMs', 'costCents', 'providerCostCents', 'ok', 'completed', 'toolsCalled',
  'retryReasons', 'fallbackReasons', 'plan', 'createdAt', 'appVersion', 'gitCommit', 'promptVersion',
  'promptTemplateHash', 'toolSchemaVersion', 'routingVersion', 'verifierVersion', 'policyVersion',
  'figuresChecked', 'figuresUntraced', 'drafted', 'acceptedUnchanged', 'edited', 'rejected',
  'expired', 'blockedAttempts', 'highRiskAttempts', 'duplicatePrevented', 'feedbackRating',
] as const;

export type TraceMetadataKey = (typeof TRACE_METADATA_KEYS)[number];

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

export function cleanForStorage(input: CleanerInput): { mode: 'cleaned'; cleaned: CleanedTrace } | { mode: 'metadata-only'; errorCode: 'CLEANING_FAILED' } {
  try {
    const cleaned = cleanTrace(input);
    if (!cleaned.text) return { mode: 'metadata-only', errorCode: 'CLEANING_FAILED' };
    return { mode: 'cleaned', cleaned };
  } catch {
    return { mode: 'metadata-only', errorCode: 'CLEANING_FAILED' };
  }
}
