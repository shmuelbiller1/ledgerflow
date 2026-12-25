/**
 * The schedule of an invoice set to repeat. The daily job (src/server/services/recurringService.ts) makes a draft from it on each
 * next date. An invoice starts one schedule, when it is first saved as repeating: saving it again (a corrected line, a draft
 * that is now sent) changes that schedule's interval at most. Every save used to start another, and the customer was billed twice.
 */
import type { Invoice, RecurringTransaction } from '../types';
import { freshCopy } from './freshCopy';
import { calculateNextOccurrence } from './recurringEngine';
import { getLocalDateISO } from './utils';

const DAY_MS = 86_400_000;
export type InvoiceSchedule = RecurringTransaction & { sourceInvoiceId?: string };

const descriptionOf = (inv: Partial<Invoice>) => `Recurring Invoice: ${inv.customerName || 'Customer'} - ${inv.number || 'Standard'}`;

export function recurringInvoiceSchedule(inv: Partial<Invoice>) {
  const start = (inv.date || getLocalDateISO()).slice(0, 10), frequency = inv.recurringInterval || 'monthly';
  const anchorDay = Number(start.split('-')[2]) || 1;
  const dueDays = inv.dueDate ? Math.max(0, Math.round((Date.parse(`${String(inv.dueDate).slice(0, 10)}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS)) : 30;
  const { type: _type, recurringInterval: _interval, ...copied } = freshCopy(inv);
  return {
    description: descriptionOf(inv),
    amountCents: inv.amountCents || 0,
    frequency,
    nextOccurrence: calculateNextOccurrence(start, frequency, anchorDay),
    anchorDay,
    ...(inv.id ? { sourceInvoiceId: inv.id } : {}),
    isActive: true,
    status: 'active',
    type: 'invoice',
    payee: inv.customerName || '',
    // the rate values the schedule in the list of schedules; each draft gets the rate of its own day
    invoiceTemplate: { ...copied, ...(inv.exchangeRate ? { exchangeRate: inv.exchangeRate } : {}), dueDays },
    template: {
      description: `Invoice: ${inv.customerName || 'Customer'}`,
      amountCents: inv.amountCents || 0,
      customerId: inv.customerId,
      tags: ['recurring', 'invoice', ...(inv.tags || [])],
    },
  };
}

/** What saving a repeating invoice does to the schedules. `before` is the invoice as it was opened; none for a new one. */
export function scheduleAfterSave(inv: Partial<Invoice>, before: Partial<Invoice> | undefined, schedules: InvoiceSchedule[]):
  { create: ReturnType<typeof recurringInvoiceSchedule> } | { id: string; frequency: RecurringTransaction['frequency'] } | null {
  if (inv.type !== 'recurring') return null;
  if (!before) return { create: recurringInvoiceSchedule(inv) };
  // schedules made before they named their invoice are known by the name they were given
  const own = schedules.find(s => s.sourceInvoiceId === inv.id) || schedules.find(s => s.type === 'invoice' && !s.sourceInvoiceId && s.description === descriptionOf(before));
  if (!own) return before.type === 'recurring' ? null : { create: recurringInvoiceSchedule(inv) };
  const frequency = inv.recurringInterval || 'monthly';
  return frequency === (before.recurringInterval || 'monthly') || frequency === own.frequency ? null : { id: own.id, frequency };
}
