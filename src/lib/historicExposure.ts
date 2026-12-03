/**
 * Historic exposure (audit #1002 follow-up): records written before the fixes that may carry a defect the fixes
 * now prevent, for a person to review. It only reads records and never changes one. Each finding is a lead to
 * check against the source document, not proof of an error.
 *
 *  - `duplicate-posting` (ID-01): a headerless client retry used to post the same journal entry or payment twice.
 *    The scan flags non-void, unreversed records with the same content (date, currency, amount, lines or
 *    allocations, description) created within `windowSeconds` of each other. When the records carry no creation
 *    time, the group is listed for review only.
 *  - `fx-rate-one` (CL-01): a missing line rate used to default to 1, so a foreign entry was settled 1:1. The scan
 *    flags foreign entries with no rate, or with a header rate of exactly 1, and foreign entries with a line rate
 *    of exactly 1 under a different header rate, plus foreign payments with no rate or a rate of 1.
 *  - `minor-units` (MU-01 / IM-01): money typed or imported in a currency without two decimals (yen, dinars) used
 *    to be scaled by 100, so yen was stored 100× too large and three-decimal dinars 10× too small. Nothing in the
 *    stored number proves it was scaled, so every such record is listed. A yen amount that is a multiple of 100
 *    (consistent with ×100) is marked as the stronger signal.
 */
import { currencyDigits } from './currencyMinorUnits';

export type ExposureCheck = 'duplicate-posting' | 'fx-rate-one' | 'minor-units';
export type ExposureSeverity = 'likely' | 'review';

export interface ExposureFinding {
  check: ExposureCheck;
  severity: ExposureSeverity;
  collection: string;
  /** the record, or every record of a duplicate group (the earliest first) */
  ids: string[];
  date: string;
  createdAt: string;
  currency: string;
  amountCents: number;
  detail: string;
}

/** The fields the scan reads; stored records carry more, and every field may be missing on old data. */
export interface ExposureRecord {
  id: string;
  date?: string;
  issueDate?: string;
  createdAt?: string | { toDate?: () => Date };
  status?: string;
  type?: string;
  currency?: string;
  exchangeRate?: number;
  totalAmountCents?: number;
  amountCents?: number;
  description?: string;
  payee?: string;
  reference?: string;
  reversalEventId?: string | null;
  importIdentity?: string;
  bankTransactionId?: string;
  recurrenceOccurrenceKey?: string;
  direction?: string;
  contactId?: string;
  method?: string;
  lines?: Array<{ accountId?: string; amountCents?: number; exchangeRate?: number; baseAmountCents?: number }>;
  allocations?: Array<{ documentId?: string; amountCents?: number }>;
}

export interface ExposureInput {
  baseCurrency: string;
  transactions?: readonly ExposureRecord[];
  payments?: readonly ExposureRecord[];
  invoices?: readonly ExposureRecord[];
  bills?: readonly ExposureRecord[];
  bankLines?: readonly ExposureRecord[];
  /** records created on or after this day are left out (the day the fixes were deployed); all when absent */
  before?: string;
  /** two identical records created this close together are a likely retry; default 120 seconds */
  windowSeconds?: number;
}

const DEFAULT_WINDOW_SECONDS = 120;

function createdIso(r: ExposureRecord): string {
  const c = r.createdAt;
  if (typeof c === 'string') return c;
  if (c && typeof c.toDate === 'function') {
    const d = c.toDate();
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  return '';
}

const day = (r: ExposureRecord) => String(r.date || r.issueDate || '').slice(0, 10);
const cur = (r: ExposureRecord, base: string) => String(r.currency || base).toUpperCase();
/** a journal entry's size is its total; a payment, document or bank line carries its own amount */
const amountOf = (r: ExposureRecord, collection: string) => Number(collection === 'transactions' ? r.totalAmountCents : r.amountCents) || 0;
const live = (r: ExposureRecord) => r.status !== 'void' && r.status !== 'draft' && !r.reversalEventId && r.type !== 'reversal';
const beforeCutoff = (r: ExposureRecord, before?: string) => !before || !createdIso(r) || createdIso(r).slice(0, 10) < before;

function transactionFingerprint(t: ExposureRecord, base: string): string {
  const lines = (t.lines || []).map(l => `${l.accountId || ''}:${Number(l.amountCents) || 0}`).sort((a, b) => a.localeCompare(b));
  return [day(t), cur(t, base), amountOf(t, 'transactions'), String(t.description || '').trim().toLowerCase(), String(t.payee || '').trim().toLowerCase(), String(t.reference || ''), lines.join('|')].join('¦');
}

function paymentFingerprint(p: ExposureRecord, base: string): string {
  const allocations = (p.allocations || []).map(a => `${a.documentId || ''}:${Number(a.amountCents) || 0}`).sort((a, b) => a.localeCompare(b));
  return [day(p), cur(p, base), amountOf(p, 'payments'), p.direction || '', p.contactId || '', p.method || '', String(p.reference || ''), allocations.join('|')].join('¦');
}

/** Records keyed by an outside identity (a bank row, an import, a recurring occurrence) are distinct by design. */
const externallyKeyed = (r: ExposureRecord) => Boolean(r.importIdentity || r.bankTransactionId || r.recurrenceOccurrenceKey);

function duplicateFindings(collection: string, records: readonly ExposureRecord[], fingerprint: (r: ExposureRecord) => string, base: string, windowMs: number, before?: string): ExposureFinding[] {
  const groups = new Map<string, ExposureRecord[]>();
  for (const r of records) {
    if (!live(r) || externallyKeyed(r) || !beforeCutoff(r, before)) continue;
    const key = fingerprint(r);
    const list = groups.get(key);
    if (list) list.push(r); else groups.set(key, [r]);
  }
  const out: ExposureFinding[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const timed = list.filter(r => createdIso(r)).sort((a, b) => createdIso(a).localeCompare(createdIso(b)));
    // a run of records each created within the window of the previous one is one likely retry burst
    let burst: ExposureRecord[] = [];
    const flush = () => {
      if (burst.length >= 2) out.push(finding('duplicate-posting', 'likely', collection, burst, base, `${burst.length} identical records created within ${Math.round(windowMs / 1000)} seconds of each other: a retried request may have posted it more than once`));
      burst = [];
    };
    for (const r of timed) {
      const prev = burst[burst.length - 1];
      if (prev && Date.parse(createdIso(r)) - Date.parse(createdIso(prev)) > windowMs) flush();
      burst.push(r);
    }
    flush();
    // review on #1070: a record with no creation time cannot be placed against the others, so a group holding one
    // (alongside another untimed or a timed copy) is listed for review; timed copies alone follow the window
    const untimed = list.filter(r => !createdIso(r));
    if (untimed.length >= 2 && timed.length === 0) {
      out.push(finding('duplicate-posting', 'review', collection, untimed, base, `${untimed.length} identical records with no creation time: check whether they are separate events or one posted twice`));
    } else if (untimed.length >= 1) {
      out.push(finding('duplicate-posting', 'review', collection, [...untimed, ...timed], base, `${list.length} identical records, ${untimed.length} with no creation time: check whether they are separate events or one posted twice`));
    }
  }
  return out;
}

function finding(check: ExposureCheck, severity: ExposureSeverity, collection: string, records: ExposureRecord[], base: string, detail: string): ExposureFinding {
  const first = records[0];
  return { check, severity, collection, ids: records.map(r => r.id), date: day(first), createdAt: createdIso(first), currency: cur(first, base), amountCents: amountOf(first, collection), detail };
}

const validRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0;

function fxFindings(input: ExposureInput, base: string): ExposureFinding[] {
  const out: ExposureFinding[] = [];
  for (const t of input.transactions || []) {
    if (!live(t) || !beforeCutoff(t, input.before) || cur(t, base) === base) continue;
    if (!validRate(t.exchangeRate)) {
      out.push(finding('fx-rate-one', 'likely', 'transactions', [t], base, `a ${cur(t, base)} entry with no exchange rate: it was read 1:1 into ${base}`));
      continue;
    }
    if (t.exchangeRate === 1) {
      out.push(finding('fx-rate-one', 'review', 'transactions', [t], base, `a ${cur(t, base)} entry settled at exactly 1 ${base} per ${cur(t, base)}: check the rate on its date`));
      continue;
    }
    const oneToOne = (t.lines || []).filter(l => l.exchangeRate === 1 && l.baseAmountCents === undefined && Number(l.amountCents));
    if (oneToOne.length) {
      out.push(finding('fx-rate-one', 'likely', 'transactions', [t], base, `${oneToOne.length} line(s) at rate 1 under the entry's rate ${t.exchangeRate}: the old default converted them 1:1 into ${base}`));
    }
  }
  for (const p of input.payments || []) {
    if (!live(p) || !beforeCutoff(p, input.before) || cur(p, base) === base) continue;
    if (!validRate(p.exchangeRate)) out.push(finding('fx-rate-one', 'likely', 'payments', [p], base, `a ${cur(p, base)} payment with no exchange rate: it was settled 1:1 into ${base}`));
    else if (p.exchangeRate === 1) out.push(finding('fx-rate-one', 'review', 'payments', [p], base, `a ${cur(p, base)} payment at exactly 1 ${base} per ${cur(p, base)}: check the rate on its date`));
  }
  return out;
}

function minorUnitFindings(input: ExposureInput, base: string): ExposureFinding[] {
  const out: ExposureFinding[] = [];
  const sources: Array<[string, readonly ExposureRecord[] | undefined]> = [
    ['transactions', input.transactions], ['invoices', input.invoices], ['bills', input.bills], ['payments', input.payments], ['bankLines', input.bankLines],
  ];
  for (const [collection, records] of sources) {
    for (const r of records || []) {
      if (r.status === 'void' || !beforeCutoff(r, input.before)) continue;
      const currency = cur(r, base);
      const digits = currencyDigits(currency);
      if (digits === 2) continue;
      const amount = Math.abs(amountOf(r, collection));
      if (!amount) continue;
      if (digits === 0) {
        const multiple = amount % 100 === 0;
        out.push(finding('minor-units', multiple ? 'likely' : 'review', collection, [r], base, multiple
          ? `${currency} has no minor unit; this amount is a multiple of 100, consistent with being stored 100× too large`
          : `${currency} has no minor unit; check this amount against its source document`));
      } else {
        out.push(finding('minor-units', 'review', collection, [r], base, `${currency} has ${digits} decimals; an amount typed or imported before the fix may be stored ${10 ** (digits - 2)}× too small: check it against its source document`));
      }
    }
  }
  return out;
}

/** Every lead, likely ones first, then by check and date. Read-only: it never changes a record. */
export function scanHistoricExposure(input: ExposureInput): ExposureFinding[] {
  const base = String(input.baseCurrency || 'USD').toUpperCase();
  const windowMs = Math.max(1, input.windowSeconds ?? DEFAULT_WINDOW_SECONDS) * 1000;
  const findings = [
    ...duplicateFindings('transactions', input.transactions || [], t => transactionFingerprint(t, base), base, windowMs, input.before),
    ...duplicateFindings('payments', input.payments || [], p => paymentFingerprint(p, base), base, windowMs, input.before),
    ...fxFindings(input, base),
    ...minorUnitFindings(input, base),
  ];
  const rank = (s: ExposureSeverity) => (s === 'likely' ? 0 : 1);
  return findings.sort((a, b) => rank(a.severity) - rank(b.severity) || a.check.localeCompare(b.check) || a.date.localeCompare(b.date) || a.ids[0].localeCompare(b.ids[0]));
}

export const EXPOSURE_CSV_HEADERS = ['Check', 'Severity', 'Collection', 'Record ids', 'Date', 'Created', 'Currency', 'Amount (minor units)', 'Detail'] as const;

export function exposureCsvRows(findings: readonly ExposureFinding[]): string[][] {
  return findings.map(f => [f.check, f.severity, f.collection, f.ids.join(' '), f.date, f.createdAt, f.currency, String(f.amountCents), f.detail]);
}
