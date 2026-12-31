import type { Bill, Invoice, Transaction } from '../types';
import { appHelpWords } from '../locales/areas/app-help';

/**
 * "What changed since I last looked" (I-20): counts of what happened in the books after the
 * person's previous visit. Timestamps are ISO strings; records without one are not counted.
 */
export interface ChangesSince {
  newTransactions: number;
  invoicesPaid: number;
  newInvoices: number;
  newBills: number;
}

const after = (iso: string | undefined, since: string) => Boolean(iso && iso > since);

export function changesSince(
  since: string,
  data: { transactions?: Transaction[]; invoices?: Invoice[]; bills?: Bill[] },
): ChangesSince {
  const tx = data.transactions || [];
  const inv = data.invoices || [];
  return {
    newTransactions: tx.filter(t => t.status !== 'void' && t.status !== 'failed' && !t.deletedAt && after(t.createdAt, since)).length,
    invoicesPaid: inv.filter(i => i.status === 'paid' && after(i.updatedAt, since)).length,
    newInvoices: inv.filter(i => i.status !== 'draft' && after(i.createdAt, since)).length,
    newBills: (data.bills || []).filter(b => after(b.createdAt, since)).length,
  };
}

/** "3 new transactions · 1 invoice paid", or '' when nothing changed. */
export function describeChanges(c: ChangesSince): string {
  return [
    !c.newTransactions ? '' : c.newTransactions === 1 ? appHelpWords.t('sinceLastVisit.1NewTransaction') : appHelpWords.t('sinceLastVisit.newTransactions', { newTransactions: c.newTransactions }),
    !c.newInvoices ? '' : c.newInvoices === 1 ? appHelpWords.t('sinceLastVisit.1NewInvoice') : appHelpWords.t('sinceLastVisit.newInvoices', { newInvoices: c.newInvoices }),
    !c.invoicesPaid ? '' : c.invoicesPaid === 1 ? appHelpWords.t('sinceLastVisit.1InvoicePaid') : appHelpWords.t('sinceLastVisit.invoicesPaid', { invoicesPaid: c.invoicesPaid }),
    !c.newBills ? '' : c.newBills === 1 ? appHelpWords.t('sinceLastVisit.1NewBill') : appHelpWords.t('sinceLastVisit.newBills', { newBills: c.newBills }),
  ].filter(Boolean).join(' · ');
}

const thisVisit = new Map<string, string | null>();

/**
 * The previous visit's time for this person on this device, and records now as the latest visit.
 * Taken once per page load: going to another page and back is the same visit, so the card keeps
 * showing the same changes, and a first visit never has one before it.
 */
export function takeLastVisit(key: string, now: string, visit: Map<string, string | null> = thisVisit): string | null {
  const taken = visit.get(key);
  if (taken !== undefined) return taken;
  try {
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, now);
    visit.set(key, previous);
    return previous;
  } catch {
    return null;
  }
}
