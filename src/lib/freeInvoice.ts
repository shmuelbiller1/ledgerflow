import type { Invoice } from '../types';
import { civilDateParts } from './calendarDate';
import { currencyDigits, WORLD_CURRENCIES } from './currencyMinorUnits';
import { lineAmountCents } from './invoiceLines';
import { documentTotals, percentRateCode, taxPercentStored, type TaxRounding } from './taxCodes';
import { isEmailShape } from './textShape';

export interface FreeInvoiceLine { description: string; quantity: number; rateCents: number }
export interface FreeInvoice {
  from: string;
  to: string;
  number: string;
  date: string;
  dueDate: string;
  currency: string;
  taxRate: number;
  lines: FreeInvoiceLine[];
  customerEmail?: string;
}

export const FREE_INVOICE_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', ...WORLD_CURRENCIES.filter(c => !['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD'].includes(c))] as const;
export const FREE_INVOICE_STORAGE_KEY = 'ledgerflow_free_invoice_draft';
const SAMPLE_FREE_INVOICE_SESSION: Readonly<{ sample: boolean }> = Object.freeze({ sample: true });

export const cappedRate = (rate: number) => Math.min(100, Math.max(0, Number(rate) || 0));

export const handOverRate = (rate: number) => taxPercentStored(cappedRate(rate));

export function lineAmount(line: FreeInvoiceLine): number {
  return lineAmountCents(Number(line.quantity) || 0, Number(line.rateCents) || 0);
}

export function freeInvoiceTotals(inv: Pick<FreeInvoice, 'lines' | 'taxRate'>, rounding: TaxRounding = 'half_up') {
  const subtotal = inv.lines.reduce((s, l) => s + lineAmount(l), 0);
  const totals = documentTotals(subtotal, 0, percentRateCode(cappedRate(inv.taxRate)), false, rounding);
  return { subtotal: totals.subtotalCents, tax: totals.taxCents, total: totals.amountCents };
}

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

export function parseTaxPercent(text: string): number | null {
  const t = text.trim();
  if (!t) return 0;
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!t) return 0;
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function freeInvoiceProblem(inv: FreeInvoice): string | null {
  if (!inv.to.trim()) return 'Add who the invoice is for.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.date) || !civilDateParts(inv.date)) return 'Choose the invoice date.';
  if (inv.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(inv.dueDate) || !civilDateParts(inv.dueDate))) return 'Choose a real due date.';
  if (!Number.isFinite(inv.taxRate) || inv.taxRate < 0 || inv.taxRate > 100) return 'Enter a tax % between 0 and 100.';
  if (Math.abs(inv.taxRate * 1000 - Math.round(inv.taxRate * 1000)) > 1e-6) return 'The tax % can have at most 3 decimals.';
  if (inv.dueDate && inv.dueDate < inv.date) return 'The due date is before the invoice date.';
  const used = inv.lines.filter(l => l.description.trim() || l.rateCents);
  if (!used.length) return 'Add at least one line.';
  if (used.some(l => !l.description.trim())) return 'Every line needs a description.';
  if (used.some(l => !(l.quantity > 0))) return 'Every line needs a quantity above zero.';
  if (used.some(l => Math.abs(l.quantity * 100 - Math.round(l.quantity * 100)) > 1e-6)) return 'Quantities can have at most 2 decimals.';
  if (used.some(l => !Number.isSafeInteger(lineAmount(l)))) return 'Line amount is too large.';
  const email = (inv.customerEmail || '').trim();
  if (email && (email.length > 254 || !isEmailShape(email))) return 'Enter the customer\'s email address as name@example.com.';
  return null;
}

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
    taxRate: handOverRate(inv.taxRate),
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

export function stashFreeInvoice(storage: Pick<Storage, 'setItem'>, inv: FreeInvoice, forUid?: string, forWorkspace?: string, rounding: TaxRounding = 'half_up'): boolean {
  try {
    const draft = toInvoiceDraft(inv, rounding);
    if (forUid) draft.metadata = { ...draft.metadata, forUid, ...(forWorkspace ? { forWorkspace } : {}) };
    storage.setItem(FREE_INVOICE_STORAGE_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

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
    return null;
  }
}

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

export function clearFreeInvoice(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(FREE_INVOICE_STORAGE_KEY);
  } catch {
    // ignore: blocked storage has nothing to clear (best-effort)
  }
}
