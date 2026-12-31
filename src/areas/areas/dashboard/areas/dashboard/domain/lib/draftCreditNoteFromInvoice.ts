import { creditTaxFrom } from '../areas/tax/domain/taxCodes';
import type { CreditNote, Invoice } from '../types';
import { tradeWords } from '../locales/areas/trade-words';

const NON_CREDITABLE_INVOICE_STATUSES = new Set(['draft', 'void', 'cancelled', 'rejected']);

/**
 * Whether an invoice can have a draft credit note created from it in one click (A-185).
 * Only issued, positive-amount invoices qualify — drafts, voided, cancelled, or rejected invoices do not.
 */
export function canDraftCreditNoteFromInvoice(invoice: Partial<Invoice> | null | undefined): boolean {
  if (!invoice) return false;
  const status = String(invoice.status || '').toLowerCase();
  if (!status || NON_CREDITABLE_INVOICE_STATUSES.has(status)) return false;
  return Number.isFinite(invoice.amountCents) && (invoice.amountCents || 0) > 0;
}

/**
 * Remaining uncredited minor-unit balance on `invoice` after subtracting non-void credit notes
 * already linked to `invoice.id` (including existing drafts so double-clicks don't exceed the invoice).
 */
export function remainingCreditableInvoiceCents(
  invoice: Partial<Invoice>,
  creditNotes: ReadonlyArray<Partial<CreditNote>>,
): number {
  const total = Math.max(0, Math.round(Number(invoice.amountCents) || 0));
  if (!invoice.id || total <= 0) return 0;
  let credited = 0;
  for (const cn of creditNotes) {
    if (cn.invoiceId !== invoice.id) continue;
    if (cn.status === 'void') continue;
    credited += Math.max(0, Math.round(Number(cn.amountCents) || 0));
  }
  return Math.max(0, total - credited);
}

export interface BuildDraftCreditNoteInput {
  invoice: Invoice;
  creditNotes: ReadonlyArray<Partial<CreditNote>>;
  number: string;
  date: string;
  workspaceCurrency: string;
  customerNameFallback?: string;
}

export type BuildDraftCreditNoteResult =
  | { ok: true; creditNote: Partial<CreditNote> }
  | { ok: false; reason: string };

/**
 * Pure builder for a one-click draft credit note from an issued invoice (A-185).
 * Preserves the invoice's currency, minor-unit precision (USD 2, JPY 0, KWD 3), exchangeRate,
 * and proportional tax breakdown via `creditTaxFrom`, with `status: 'draft'` so saving posts nothing
 * until the user reviews and clicks Issue.
 */
export function buildDraftCreditNoteFromInvoice(input: BuildDraftCreditNoteInput): BuildDraftCreditNoteResult {
  const { invoice, creditNotes, number, date, workspaceCurrency, customerNameFallback } = input;
  if (!canDraftCreditNoteFromInvoice(invoice)) {
    return { ok: false, reason: tradeWords.t('draftCreditNoteFromInvoice.onlyIssuedNonVoidInvoices') };
  }
  if (!invoice.customerId) {
    return { ok: false, reason: tradeWords.t('draftCreditNoteFromInvoice.assignCustomerInvoiceBeforeDrafting') };
  }
  const creditableCents = remainingCreditableInvoiceCents(invoice, creditNotes);
  if (creditableCents <= 0) {
    return {
      ok: false,
      reason: tradeWords.t('draftCreditNoteFromInvoice.invoiceAlreadyHasCreditNotes', { number: invoice.number || invoice.id }),
    };
  }
  const currency = invoice.currency || workspaceCurrency;
  if (!currency) {
    return { ok: false, reason: tradeWords.t('draftCreditNoteFromInvoice.workspaceInvoiceCurrencyRequiredDraft') };
  }
  const refLabel = invoice.number || invoice.id;
  const creditNote: Partial<CreditNote> = {
    customerId: invoice.customerId,
    customerName: invoice.customerName || customerNameFallback || 'Customer',
    number,
    invoiceId: invoice.id,
    amountCents: creditableCents,
    remainingCents: creditableCents,
    date,
    reason: `Credit against Invoice ${refLabel}`,
    status: 'draft',
    currency,
    ...(invoice.exchangeRate ? { exchangeRate: invoice.exchangeRate } : {}),
    ...creditTaxFrom(creditableCents, invoice),
  };
  return { ok: true, creditNote };
}
