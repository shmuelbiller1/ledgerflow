/**
 * EU-I3: the free invoice maker at the door (`/make-invoice`). Pure: totals, the hand-off draft,
 * and the one browser slot the draft travels in. Nothing here posts or saves to a server; "Save
 * this and track who paid" opens the sample company with the draft in the invoice form.
 */
import type { Invoice } from '../types';
import { civilDateParts } from './calendarDate';
import { currencyDigits, WORLD_CURRENCIES } from './currencyMinorUnits';
import { lineAmountCents } from './invoiceLines';
import { documentTotals, percentRateCode, taxPercentStored, type TaxRounding } from '../areas/tax/domain/taxCodes';
import { isEmailShape } from './textShape';
import { tradeShared } from '../locales/areas/trade-shared';

export interface FreeInvoiceLine { description: string; quantity: number; rateCents: number }
export interface FreeInvoice {
  from: string;
  to: string;
  number: string;
  date: string;
  dueDate: string;
  currency: string;
  /** Percent, 0–100. */
  taxRate: number;
  lines: FreeInvoiceLine[];
  /** Optional customer email for the server email path. Never a sender or an address book entry. */
  customerEmail?: string;
}

/** The same currency list the main invoice form offers (one list, no second copy). */
export const FREE_INVOICE_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', ...WORLD_CURRENCIES.filter(c => !['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD'].includes(c))] as const;
export const FREE_INVOICE_STORAGE_KEY = 'ledgerflow_free_invoice_draft';
const SAMPLE_FREE_INVOICE_SESSION: Readonly<{ sample: boolean }> = Object.freeze({ sample: true });

/** The tax percent the maker works with: 0–100. */
export const cappedRate = (rate: number) => Math.min(100, Math.max(0, Number(rate) || 0));

/** The capped percent in the one form the invoice form cannot misread (see toInvoiceDraft). */
export const handOverRate = (rate: number) => taxPercentStored(cappedRate(rate));

/** One line's amount in minor units: the main invoice line rule (quantity × rate, whole cents). */
export function lineAmount(line: FreeInvoiceLine): number {
  return lineAmountCents(Number(line.quantity) || 0, Number(line.rateCents) || 0);
}

/** `rounding`: the receiving books' tax rounding, so the printed tax is the one the invoice form works out. */
export function freeInvoiceTotals(inv: Pick<FreeInvoice, 'lines' | 'taxRate'>, rounding: TaxRounding = 'half_up') {
  const subtotal = inv.lines.reduce((s, l) => s + lineAmount(l), 0);
  // One tax path (taxCodes.ts documentTotals): the same engine the main invoice form saves with.
  const totals = documentTotals(subtotal, 0, percentRateCode(cappedRate(inv.taxRate)), false, rounding);
  return { subtotal: totals.subtotalCents, tax: totals.taxCents, total: totals.amountCents };
}

/** Typed text as minor units of `currency`; null when it is not an amount or exceeds safe integer bounds. */
export function parseRate(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const t = text.trim().replace(/[\s,](?=\d{3}(\D|$))/g, '');
  if (!t) return 0;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m || (m[2] || '').length > digits) return null;
  const major = Number(m[1]);
  const minor = Number((m[2] || '').padEnd(digits, '0') || 0);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  const cents = major * 10 ** digits + minor;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Typed tax percent (0–100); null when malformed (e.g. comma decimal or non-numeric text). */
export function parseTaxPercent(text: string): number | null {
  const t = text.trim();
  if (!t) return 0;
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Typed line quantity; null when malformed. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!t) return 0;
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Why the invoice is not ready to save or print, or null. */
export function freeInvoiceProblem(inv: FreeInvoice): string | null {
  if (!inv.to.trim()) return tradeShared.t('freeInvoice.addWhoInvoice');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.date) || !civilDateParts(inv.date)) return tradeShared.t('freeInvoice.chooseInvoiceDate');
  if (inv.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(inv.dueDate) || !civilDateParts(inv.dueDate))) return tradeShared.t('freeInvoice.chooseRealDueDate');
  if (!Number.isFinite(inv.taxRate) || inv.taxRate < 0 || inv.taxRate > 100) return tradeShared.t('freeInvoice.enterTaxBetween0100');
  // the invoice form takes the tax % to 3 decimals: refuse more rather than hand over a rate it can't save
  if (Math.abs(inv.taxRate * 1000 - Math.round(inv.taxRate * 1000)) > 1e-6) return tradeShared.t('freeInvoice.taxCanHaveMost3');
  if (inv.dueDate && inv.dueDate < inv.date) return tradeShared.t('freeInvoice.dueDateBeforeInvoiceDate');
  const used = inv.lines.filter(l => l.description.trim() || l.rateCents);
  if (!used.length) return tradeShared.t('freeInvoice.addLeastOneLine');
  if (used.some(l => !l.description.trim())) return tradeShared.t('freeInvoice.everyLineNeedsDescription');
  if (used.some(l => !(l.quantity > 0))) return tradeShared.t('freeInvoice.everyLineNeedsQuantityAbove');
  // the invoice form takes quantities to 2 decimals: refuse more here rather than round a printed one
  if (used.some(l => Math.abs(l.quantity * 100 - Math.round(l.quantity * 100)) > 1e-6)) return tradeShared.t('freeInvoice.quantitiesCanHaveMost2');
  if (used.some(l => !Number.isSafeInteger(lineAmount(l)))) return tradeShared.t('freeInvoice.lineAmountTooLarge');
  const email = (inv.customerEmail || '').trim();
  if (email && (email.length > 254 || !isEmailShape(email))) return tradeShared.t('freeInvoice.enterCustomersEmailAddressAs');
  return null;
}

/** The invoice form's starting values in the sample company: a draft, never posted by itself. */
export function toInvoiceDraft(inv: FreeInvoice, rounding: TaxRounding = 'half_up'): Partial<Invoice> {
  const used = inv.lines.filter(l => l.description.trim());
  const lineSum = used.reduce((s, l) => s + lineAmount(l), 0);
  const code = percentRateCode(cappedRate(inv.taxRate));
  const totals = documentTotals(lineSum, 0, code, false, rounding);
  return {
    customerName: inv.to.trim(),
    ...(inv.number.trim() ? { number: inv.number.trim() } : {}),
    date: inv.date,
    dueDate: inv.dueDate || inv.date,
    currency: inv.currency,
    status: 'draft',
    // the invoice form reads above 1 as a percent and 0–1 as a fraction: 17% goes over as 17 (so
    // the form's percent field shows 17), and 1% or less as its fraction (1% → 0.01)
    taxRate: handOverRate(inv.taxRate),
    // the same v2 document fields the main invoice form saves (taxCodes.ts documentTotals)
    amountCents: totals.amountCents,
    lineSumCents: totals.subtotalCents,
    discountCents: 0,
    taxAmountCents: totals.taxCents,
    taxInclusive: true,
    taxVersion: 2,
    pricesIncludeTax: false,
    taxTreatment: code?.treatment,
    taxBreakdown: totals.components,
    items: used.map((l, i) => ({
      id: `free-${i + 1}`,
      description: l.description.trim(),
      quantity: l.quantity,
      rateCents: l.rateCents,
      amountCents: lineAmount(l),
      accountId: '',
    })),
    metadata: { source: 'free-invoice-maker', ...(inv.from.trim() ? { from: inv.from.trim() } : {}) },
  };
}

/** Put the draft where the sample company's Sales screen will pick it up once. */
export function stashFreeInvoice(storage: Pick<Storage, 'setItem'>, inv: FreeInvoice, forUid?: string, forWorkspace?: string, rounding: TaxRounding = 'half_up'): boolean {
  try {
    const draft = toInvoiceDraft(inv, rounding);
    // signed in: the draft is for that person's own books, and only theirs
    // signed in: for that person's books, in the workspace they were in, and only there
    if (forUid) draft.metadata = { ...draft.metadata, forUid, ...(forWorkspace ? { forWorkspace } : {}) };
    storage.setItem(FREE_INVOICE_STORAGE_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false; // private mode / blocked storage: the caller says the draft could not be carried
  }
}

/** A waiting draft for this session, or null. A sample-company session takes only an unclaimed
 *  draft; a signed-in person only one made while signed in as them. Reading does not clear it. */
export function readFreeInvoice(storage: Pick<Storage, 'getItem'>, session: { sample: boolean; uid?: string; workspaceId?: string } = SAMPLE_FREE_INVOICE_SESSION): Partial<Invoice> | null {
  try {
    const raw = storage.getItem(FREE_INVOICE_STORAGE_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as Partial<Invoice>;
    if (!draft || typeof draft !== 'object' || draft.metadata?.source !== 'free-invoice-maker') return null;
    const forUid = typeof draft.metadata.forUid === 'string' ? draft.metadata.forUid : undefined;
    const forWorkspace = typeof draft.metadata.forWorkspace === 'string' ? draft.metadata.forWorkspace : undefined;
    if (session.sample) return forUid ? null : draft;
    return session.uid && forUid === session.uid && forWorkspace && forWorkspace === session.workspaceId ? draft : null;
  } catch {
    return null; // unreadable or blocked storage: there is simply no draft to open
  }
}

/** A guest draft that no real workspace has claimed yet, or null. */
export function pendingFreeInvoice(storage: Pick<Storage, 'getItem'>): Partial<Invoice> | null {
  try {
    const raw = storage.getItem(FREE_INVOICE_STORAGE_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as Partial<Invoice>;
    if (!draft || typeof draft !== 'object' || draft.metadata?.source !== 'free-invoice-maker') return null;
    return draft.metadata.forUid || draft.metadata.forWorkspace ? null : draft;
  } catch {
    return null;
  }
}

/** Move an unclaimed guest draft into the signed-in person's workspace (explicit action, never automatic). */
export function claimFreeInvoice(storage: Pick<Storage, 'getItem' | 'setItem'>, forUid: string, forWorkspace: string): boolean {
  if (!forUid || !forWorkspace) return false;
  const draft = pendingFreeInvoice(storage);
  if (!draft) return false;
  try {
    storage.setItem(FREE_INVOICE_STORAGE_KEY, JSON.stringify({ ...draft, metadata: { ...draft.metadata, forUid, forWorkspace } }));
    return true;
  } catch {
    return false;
  }
}

/** The draft is opened once: clear it after the form has taken it. */
export function clearFreeInvoice(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(FREE_INVOICE_STORAGE_KEY);
  } catch {
    // ignore: blocked storage has nothing to clear (best-effort)
  }
}
