/**
 * Correcting a home currency that was picked wrong (#1319 ANY-8 a). The numbers stay as they are and only the currency they
 * are named in changes, so this is right only when the books never held anything else: no other currency, no rate, the same
 * number of decimals, no closed month, and nothing outside (a bank, an online payment) that says the old one was right.
 * A business that moves to another currency needs new books from a day, not this. Pure; used by the server command.
 */
import { byCodeUnit } from './codeUnitOrder';
import { currencyDigits } from './currencyMinorUnits';

export type CorrectionBlocker = 'decimals' | 'closed' | 'taxReturn' | 'payroll' | 'otherCurrency' | 'rate' | 'bank' | 'online' | 'linkedBooks' | 'drafts' | 'tooMany' | 'moved';

/** Contacts and label values may start new documents in any currency: that is a default, not an amount. */
const HOLDS_A_DEFAULT = new Set(['customers', 'vendors', 'dimensionNodes']);
const CURRENCY_KEY = /^(?:currency|[a-z]+Currency)(?:Code)?$/;
const RATE_KEY = /^(?:exchangeRate|[a-z]+ExchangeRate|fxRate|rateUsed)$/;

const codeOf = (key: string, value: unknown) =>
  (CURRENCY_KEY.test(key) && typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : '');

interface Found { currencies: Set<string>; rate: boolean }
function look(value: unknown, found: Found): void {
  if (Array.isArray(value)) { for (const item of value) look(item, found); return; }
  if (!value || typeof value !== 'object') return;
  const { amountCents, baseAmountCents } = value as Record<string, unknown>;
  // a line that says its own amount in the books' currency, and it is another number: it was converted
  if (typeof baseAmountCents === 'number' && typeof amountCents === 'number' && baseAmountCents !== amountCents) found.rate = true;
  for (const [key, inner] of Object.entries(value)) {
    const code = codeOf(key, inner);
    if (code) found.currencies.add(code);
    else if (RATE_KEY.test(key)) { if (inner !== null && inner !== undefined && inner !== '' && Number(inner) !== 1) found.rate = true; }
    else look(inner, found);
  }
}

/** The same value with every `from` currency named `to`; the very same object when nothing in it names `from`. */
export function renameCurrency<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) {
    const next = value.map(item => renameCurrency(item, from, to));
    return next.some((item, i) => item !== value[i]) ? next as T : value;
  }
  // only plain records: a stored date or timestamp is left alone
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    next[key] = codeOf(key, inner) === from ? to : renameCurrency(inner, from, to);
    changed ||= next[key] !== inner;
  }
  return changed ? next as T : value;
}

export interface CorrectionRow { collection: string; id: string; data: Record<string, unknown> }
export interface CorrectionBooks {
  workspace: Record<string, unknown>;
  rows: CorrectionRow[];
  /** prepared work still waiting for someone: it names the old currency */
  openDrafts?: number;
}
export interface CorrectionPlan {
  blockers: CorrectionBlocker[];
  /** the currencies found besides the old and the new one */
  others: string[];
  /** the rows that name the old currency, with only the fields that change */
  changes: Array<{ collection: string; id: string; fields: Record<string, unknown> }>;
  /** invoices a customer has already been sent in the old currency */
  sentInvoices: number;
  /** rows that already name the new currency: with them, turning it back would not give the same books */
  already: number;
}

const filled = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isClosed = (workspace: Record<string, unknown>) => {
  const worlds = Object.values((workspace.worldPeriodLocks as Record<string, Record<string, unknown>> | null | undefined) ?? {});
  return [workspace, ...worlds].some(locks => filled(locks?.lockDate) || filled(locks?.softLockDate));
};

export function planCurrencyCorrection({ workspace, rows, openDrafts }: CorrectionBooks, from: string, to: string): CorrectionPlan {
  const blockers = new Set<CorrectionBlocker>();
  const others = new Set<string>();
  const changes: CorrectionPlan['changes'] = [];
  let sentInvoices = 0;
  let already = 0;
  if (currencyDigits(from) !== currencyDigits(to)) blockers.add('decimals');
  if (isClosed(workspace)) blockers.add('closed');
  if (workspace.movedTo) blockers.add('moved');
  if (openDrafts) blockers.add('drafts');
  for (const { collection, id, data } of rows) {
    if (collection === 'periodClosings') blockers.add('closed');
    if (collection === 'taxReturns') blockers.add('taxReturn');
    if (collection === 'payRuns') blockers.add('payroll');
    if (collection === 'banks') blockers.add('bank');
    if (collection === 'integrationConnections' && data.provider === 'stripe' && data.status !== 'disconnected') blockers.add('online');
    // the bank names the currency of its own lines: if it says the old one, or nothing, the pick was not wrong
    if (collection === 'bankLines' && data.source === 'plaid' && codeOf('currency', data.currency) !== to) blockers.add('bank');
    const metadata = data.metadata as Record<string, unknown> | undefined;
    if (collection === 'payments' && (metadata?.stripeSessionId || data.payoutTransfer)) blockers.add('online');
    if (metadata?.isIntercompany) blockers.add('linkedBooks');
    if (collection === 'invoices' && !['draft', 'void', 'voided'].includes(String(data.status || 'draft').toLowerCase())) sentInvoices += 1;
    const found: Found = { currencies: new Set(), rate: false };
    look(data, found);
    if (found.currencies.has(to)) already += 1;
    if (!HOLDS_A_DEFAULT.has(collection)) {
      if (found.rate) blockers.add('rate');
      // something already in the new currency, at no rate, is what a wrong pick looks like: its numbers are right as they are
      for (const code of found.currencies) if (code !== from && code !== to) others.add(code);
    }
    const renamed = renameCurrency(data, from, to);
    if (renamed !== data) changes.push({ collection, id, fields: Object.fromEntries(Object.entries(renamed).filter(([key, value]) => value !== data[key])) });
  }
  if (others.size) blockers.add('otherCurrency');
  return { blockers: [...blockers], others: [...others].sort(byCodeUnit), changes, sentInvoices, already };
}
